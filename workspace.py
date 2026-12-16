"""Account-owned workspace resources. Legacy project data is read-only."""
import uuid
from flask import abort, g, jsonify, request
from werkzeug.exceptions import HTTPException


def register_workspace(app, db, login_required, now, log_change):
    @app.errorhandler(HTTPException)
    def api_http_error(error):
        if request.path.startswith('/api/'):
            return jsonify(error=error.description), error.code
        return error

    # Preserve the retired API contract without shipping a dormant write path.
    @app.route('/api/projects', methods=['GET', 'POST'])
    @app.route('/api/projects/<path:ident>', methods=['GET', 'PATCH', 'DELETE'])
    @login_required
    def retired_projects(ident=None):
        abort(410, description='项目空间已停用。')

    def body():
        value = request.get_json(silent=True)
        if not isinstance(value, dict):
            abort(400, description='请求内容必须是 JSON 对象。')
        return value

    def text(data, key, limit, required=False):
        value = data.get(key, '')
        if not isinstance(value, str) or len(value) > limit or (required and not value.strip()):
            abort(400, description=f'{key} 格式或长度不正确。')
        return value.strip() if key == 'name' else value

    def owned(table, ident):
        row = db().execute(f'SELECT * FROM {table} WHERE id=? AND user_id=?', (ident, g.user['id'])).fetchone()
        if row is None:
            abort(404)
        return row

    def search(sql, params, columns):
        query = request.args.get('q', '').strip()
        if query:
            pattern = '%' + query.replace('\\', '\\\\').replace('%', '\\%').replace('_', '\\_') + '%'
            sql += ' AND (' + ' OR '.join(f"{column} LIKE ? ESCAPE '\\'" for column in columns) + ')'
            params.extend([pattern] * len(columns))
        return sql, params

    @app.get('/api/template-examples')
    @login_required
    def template_examples():
        return jsonify([
            {'id':'polish','name':'文章润色','content':'请润色下面的文字，保留原意，让表达清晰自然，并说明主要修改：\n\n'},
            {'id':'summary','name':'内容总结','content':'请总结以下内容，提炼要点并列出待办事项：\n\n'},
            {'id':'explain','name':'解释题目','content':'请解释下面的题目，说明已知条件、解题步骤与容易出错的地方：\n\n'},
            {'id':'review','name':'代码检查','content':'请检查下面的代码，优先指出实际错误、边界条件和可验证的修复建议：\n\n'},
        ])

    @app.get('/api/templates')
    @login_required
    def templates_list():
        sql, params = search('SELECT * FROM prompt_templates WHERE user_id=?', [g.user['id']], ['name', 'content'])
        return jsonify([dict(row) for row in db().execute(sql + ' ORDER BY updated_at DESC,id', params)])

    @app.post('/api/templates')
    @login_required
    def templates_create():
        data = body()
        name, content = text(data, 'name', 80, True), text(data, 'content', 20000, True)
        ident, stamp = str(uuid.uuid4()), now()
        db().execute('INSERT INTO prompt_templates(id,user_id,name,content,created_at,updated_at) VALUES(?,?,?,?,?,?)', (ident, g.user['id'], name, content, stamp, stamp))
        db().commit()
        return jsonify(dict(owned('prompt_templates', ident))), 201

    @app.route('/api/templates/<ident>', methods=['GET', 'PATCH', 'DELETE'])
    @login_required
    def templates_item(ident):
        row = owned('prompt_templates', ident)
        if request.method == 'DELETE':
            db().execute('DELETE FROM prompt_templates WHERE id=? AND user_id=?', (ident, g.user['id']))
            db().commit()
            return '', 204
        if request.method == 'PATCH':
            data = body()
            name = text(data, 'name', 80, True) if 'name' in data else row['name']
            content = text(data, 'content', 20000, True) if 'content' in data else row['content']
            db().execute('UPDATE prompt_templates SET name=?,content=?,updated_at=? WHERE id=? AND user_id=?', (name, content, now(), ident, g.user['id']))
            db().commit()
            row = owned('prompt_templates', ident)
        return jsonify(dict(row))

    @app.get('/api/public-templates')
    @login_required
    def public_templates_list():
        sql, params = search('SELECT * FROM public_prompt_templates WHERE 1=1', [], ['name', 'content'])
        return jsonify([dict(row) for row in db().execute(sql + ' ORDER BY updated_at DESC,id', params)])

    @app.post('/api/admin/public-templates')
    @login_required
    def public_templates_create():
        if not g.user['is_admin']:
            abort(403)
        data = body()
        name, content = text(data, 'name', 80, True), text(data, 'content', 20000, True)
        ident, stamp = str(uuid.uuid4()), now()
        db().execute('INSERT INTO public_prompt_templates(id,name,content,created_at,updated_at) VALUES(?,?,?,?,?)', (ident, name, content, stamp, stamp))
        log_change(f"创建公共模板「{name}」")
        db().commit()
        return jsonify(dict(db().execute('SELECT * FROM public_prompt_templates WHERE id=?', (ident,)).fetchone())), 201

    @app.route('/api/admin/public-templates/<ident>', methods=['PATCH', 'DELETE'])
    @login_required
    def public_templates_item(ident):
        if not g.user['is_admin']:
            abort(403)
        row = db().execute('SELECT * FROM public_prompt_templates WHERE id=?', (ident,)).fetchone()
        if row is None:
            abort(404)
        if request.method == 'DELETE':
            db().execute('DELETE FROM public_prompt_templates WHERE id=?', (ident,))
            log_change(f"删除公共模板「{row['name']}」")
            db().commit()
            return '', 204
        data = body()
        name = text(data, 'name', 80, True) if 'name' in data else row['name']
        content = text(data, 'content', 20000, True) if 'content' in data else row['content']
        db().execute('UPDATE public_prompt_templates SET name=?,content=?,updated_at=? WHERE id=?', (name, content, now(), ident))
        if name != row['name'] or content != row['content']:
            log_change(f"编辑公共模板「{row['name']}」" + (f" → 「{name}」" if name != row['name'] else "") + (" · 更新正文" if content != row['content'] else ""))
        db().commit()
        return jsonify(dict(db().execute('SELECT * FROM public_prompt_templates WHERE id=?', (ident,)).fetchone()))

    bookmark_sql = (
        'SELECT b.*, COALESCE(c.title,b.source_title) AS current_title, c.id IS NOT NULL AS source_available '
        'FROM bookmarks b LEFT JOIN chats c ON c.id=b.source_chat_id AND c.user_id=b.user_id '
        'WHERE b.user_id=?'
    )

    def bookmark_data(row):
        result = dict(row)
        result['source_title'] = result.pop('current_title')
        result['source_available'] = bool(result['source_available'])
        return result

    def bookmark(ident):
        row = db().execute(bookmark_sql + ' AND b.id=?', (g.user['id'], ident)).fetchone()
        if row is None:
            abort(404)
        return bookmark_data(row)

    @app.get('/api/bookmarks')
    @login_required
    def bookmarks_list():
        sql, params = search(bookmark_sql, [g.user['id']], ['b.content', 'b.note', 'b.source_title'])
        rows = db().execute(sql + ' ORDER BY b.created_at DESC,b.id', params)
        return jsonify([bookmark_data(row) for row in rows])

    @app.post('/api/bookmarks')
    @login_required
    def bookmarks_create():
        data = body()
        message_id = data.get('message_id')
        if type(message_id) is not int or message_id < 1:
            abort(400)
        row = db().execute("SELECT m.content,m.chat_id,c.title FROM messages m JOIN chats c ON c.id=m.chat_id WHERE m.id=? AND m.role='assistant' AND c.user_id=?", (message_id, g.user['id'])).fetchone()
        if row is None:
            abort(404)
        ident, stamp = str(uuid.uuid4()), now()
        # Unique(user_id,message_id) makes retries and double clicks idempotent.
        db().execute('INSERT OR IGNORE INTO bookmarks(id,user_id,message_id,source_chat_id,source_title,content,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)', (ident, g.user['id'], message_id, row['chat_id'], row['title'], row['content'], stamp, stamp))
        db().commit()
        saved = db().execute('SELECT id FROM bookmarks WHERE user_id=? AND message_id=?', (g.user['id'], message_id)).fetchone()
        return jsonify(bookmark(saved['id']))

    @app.route('/api/bookmarks/<ident>', methods=['GET', 'PATCH', 'DELETE'])
    @login_required
    def bookmarks_item(ident):
        if request.method == 'GET':
            return jsonify(bookmark(ident))
        current = owned('bookmarks', ident)
        if request.method == 'DELETE':
            db().execute('DELETE FROM bookmarks WHERE id=? AND user_id=?', (ident, g.user['id']))
            db().commit()
            return '', 204
        if request.method == 'PATCH':
            data = body()
            note = text(data, 'note', 10000) if 'note' in data else current['note']
            db().execute('UPDATE bookmarks SET note=?,updated_at=? WHERE id=? AND user_id=?', (note, now(), ident, g.user['id']))
            db().commit()
        return jsonify(bookmark(ident))
