"""Account-scoped history reads shared by the standalone and Studio chat entry points."""
import json

from flask import abort, g, jsonify, request


CHAT_FIELDS = """
    SELECT c.id,c.title,c.selected_provider,c.selected_model,c.pinned,c.archived,
           c.updated_at,c.project_id,p.name AS project_name
    FROM chats c LEFT JOIN projects p ON p.id=c.project_id AND p.user_id=c.user_id
    WHERE c.user_id=?
"""


def register_history(app, db, login_required):
    @app.get("/api/chats")
    @login_required
    def list_chats():
        archived = request.args.get("archived", "0")
        if archived not in ("0", "1"):
            return jsonify(error="archived 参数必须为 0 或 1。"), 400
        query = request.args.get("q", "").strip()
        sql = CHAT_FIELDS + " AND c.archived=?"
        params = [g.user["id"], int(archived)]
        project = request.args.get("project", "all")
        if project == "none":
            sql += " AND c.project_id IS NULL"
        elif project != "all":
            abort(410, description="项目空间已停用。")
        if query:
            sql += " AND (c.title LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM messages m WHERE m.chat_id=c.id AND m.content LIKE ? ESCAPE '\\'))"
            escaped_query = query.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
            pattern = f"%{escaped_query}%"
            params.extend((pattern, pattern))
        paged = "limit" in request.args
        limit = request.args.get("limit", 50, type=int)
        if paged and not 1 <= limit <= 100:
            return jsonify(error="每页最多读取 100 段对话。"), 400
        after = request.args.get("after", "")
        if paged and after:
            anchor = db().execute(
                "SELECT pinned,updated_at,id FROM chats WHERE id=? AND user_id=? AND archived=?",
                (after, g.user["id"], int(archived))
            ).fetchone()
            if not anchor:
                return jsonify(error="列表已更新，请刷新后重试。"), 409
            sql += " AND (c.pinned,c.updated_at,c.id)<(?,?,?)"
            params.extend(tuple(anchor))
        sql += " ORDER BY c.pinned DESC,c.updated_at DESC,c.id DESC"
        if paged:
            sql += " LIMIT ?"
            params.append(limit + 1)
        rows = db().execute(sql, params).fetchall()
        if paged:
            return jsonify(chats=[dict(row) for row in rows[:limit]],
                           next_cursor=rows[limit - 1]["id"] if len(rows) > limit else None)
        return jsonify([dict(row) for row in rows])

    @app.get('/api/chats/<chat_id>')
    @login_required
    def chat_metadata(chat_id):
        row = db().execute(CHAT_FIELDS + " AND c.id=?", (g.user["id"], chat_id)).fetchone()
        if row is None:
            abort(404)
        return jsonify(dict(row))

    @app.get("/api/chats/<chat_id>/draft")
    @login_required
    def get_chat_draft(chat_id):
        row = db().execute("SELECT draft FROM chats WHERE id=? AND user_id=?", (chat_id, g.user["id"])).fetchone()
        if not row:
            abort(404)
        return jsonify(draft=row["draft"] or "")

    @app.get("/api/chats/<chat_id>/messages")
    @login_required
    def list_messages(chat_id):
        owner = db().execute("SELECT id FROM chats WHERE id=? AND user_id=?", (chat_id, g.user["id"])).fetchone()
        if not owner:
            abort(404)
        sql = ("SELECT m.id,m.role,m.content,m.attachments_json,m.created_at,b.id AS bookmark_id,"
               "r.requested_provider,r.requested_model FROM messages m "
               "LEFT JOIN bookmarks b ON b.message_id=m.id AND b.user_id=? "
               "LEFT JOIN send_runs r ON r.assistant_message_id=m.id WHERE m.chat_id=?")
        params = [g.user["id"], chat_id]
        paged = "limit" in request.args
        limit = request.args.get("limit", 50, type=int)
        if paged and not 1 <= limit <= 100:
            return jsonify(error="每页最多读取 100 条消息。"), 400
        if "around" in request.args:
            target = request.args.get("around", type=int)
            if not paged or "before" in request.args or not target or not 0 < target < 2**63:
                abort(400, description="消息定位参数无效。")
            # Include the answer after a matched question, even with interleaved chat IDs.
            context = db().execute(
                "SELECT id FROM messages WHERE chat_id=? AND id>=? ORDER BY id LIMIT ?",
                (chat_id, target, min(11, limit))
            ).fetchall()
            if not context or context[0]["id"] != target:
                abort(404, description="未找到原消息。")
            sql += " AND m.id<=?"
            params.append(context[-1]["id"])
        if paged:
            before = request.args.get("before", type=int)
            if before and not 0 < before < 2**63:
                abort(400, description="消息游标无效。")
            if before:
                sql += " AND m.id<?"
                params.append(before)
            rows = db().execute(sql + " ORDER BY m.id DESC LIMIT ?", (*params, limit + 1)).fetchall()
            cursor = rows[limit - 1]["id"] if len(rows) > limit else None
            previous_id = rows[limit]["id"] if cursor else None
            rows = reversed(rows[:limit])
        else:
            rows = db().execute(sql + " ORDER BY m.id", params).fetchall()
        result = []
        for row in rows:
            item = dict(row)
            item["attachments"] = json.loads(item.pop("attachments_json") or "[]")
            result.append(item)
        return jsonify(messages=result, next_cursor=cursor, previous_id=previous_id) if paged else jsonify(result)

    @app.post("/api/messages/search")
    @login_required
    def search_messages():
        # Keep private keywords out of access logs and browser URLs.
        data = request.get_json(silent=True)
        if not isinstance(data, dict):
            abort(400, description="请提供搜索条件。")
        query = data.get("q")
        if not isinstance(query, str) or not 1 <= len(query.strip()) <= 120 or "\0" in query:
            abort(400, description="请输入 1 至 120 个字符。")
        query = query.strip()
        archived = data.get("archived", 0)
        role, chat_id = data.get("role", ""), data.get("chat_id", "")
        if type(archived) is not int or archived not in (0, 1) or role not in ("", "user", "assistant"):
            abort(400, description="搜索范围或发送者无效。")
        if not isinstance(chat_id, str) or len(chat_id) > 128:
            abort(400, description="对话编号无效。")
        try:
            query.encode("utf-8")
            chat_id.encode("utf-8")
        except UnicodeEncodeError:
            abort(400, description="搜索条件包含无效字符。")
        limit = data.get("limit", 20)
        before = data.get("before")
        if type(limit) is not int or not 1 <= limit <= 50:
            abort(400, description="每页最多读取 50 条消息。")
        if "before" in data and (type(before) is not int or not 1 <= before < 2**63):
            abort(400, description="消息游标无效。")

        # Visit only this account's conversations. Sort IDs, not message bodies.
        sql = """
            WITH hits AS (
                SELECT m.id FROM chats c CROSS JOIN messages m ON m.chat_id=c.id
                WHERE c.user_id=? AND c.archived=?
        """
        params = [g.user["id"], archived]
        if chat_id:
            sql += " AND c.id=?"
            params.append(chat_id)
        if role:
            sql += " AND m.role=?"
            params.append(role)
        if before:
            sql += " AND m.id<?"
            params.append(before)
        sql += """
                AND instr(lower(m.content),lower(?))>0
                ORDER BY m.id DESC LIMIT ?
            )
            SELECT m.id,m.chat_id,c.title,m.role,m.created_at,
                   substr(m.content,max(1,instr(lower(m.content),lower(?))-36),192) AS snippet
            FROM hits JOIN messages m ON m.id=hits.id JOIN chats c ON c.id=m.chat_id
            ORDER BY m.id DESC
        """
        rows = db().execute(sql, (*params, query, limit + 1, query)).fetchall()
        result = jsonify(items=[dict(row) for row in rows[:limit]],
                         next_cursor=rows[limit - 1]["id"] if len(rows) > limit else None)
        result.cache_control.no_store = True
        return result
