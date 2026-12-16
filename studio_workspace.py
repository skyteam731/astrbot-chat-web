"""Chat integration with the scoped Studio workspace API."""

import hashlib
import re

import requests
from flask import Blueprint, g, jsonify, request, session


MAX_REFERENCES = 4
MAX_CONTEXT_BYTES = 64 * 1024


class WorkspaceError(Exception):
    def __init__(self, message, status):
        super().__init__(message)
        self.status = status


def create_studio_workspace(base_url, token, db, login_required):
    bp = Blueprint('studio_workspace', __name__)

    def call(method, path, *, payload=None, params=None, key=None):
        subject = session.get('studio_subject')
        if not subject:
            raise WorkspaceError('请先通过工作室登录。', 403)
        headers = {'Authorization': 'Bearer ' + token, 'X-Workspace-Subject': subject}
        if key:
            headers['Idempotency-Key'] = key
        try:
            with requests.request(method, base_url + '/internal/workspace/v1/' + path,
                                  json=payload, params=params, headers=headers, timeout=(3, 8),
                                  allow_redirects=False) as response:
                status = response.status_code
                if status in (403, 404, 409, 413, 415, 429):
                    detail = response.json()
                    raise WorkspaceError(detail.get('error', '工作室未能完成操作。') if isinstance(detail, dict)
                                         else '工作室未能完成操作。', status)
                if status not in (200, 201):
                    raise WorkspaceError('工作室文件服务暂不可用，请稍后重试。', 503)
                result = response.json()
                if not isinstance(result, dict):
                    raise ValueError
                return result
        except (ValueError, requests.RequestException) as error:
            raise WorkspaceError('工作室文件服务暂不可用，请稍后重试。', 503) from error

    @bp.errorhandler(WorkspaceError)
    def failure(error):
        return jsonify(error=str(error)), error.status

    @bp.get('/api/workspace/files')
    @login_required
    def files():
        before = request.args.get('before', type=int)
        scope = 'published' if request.args.get('source') == 'published' else 'mine'
        return jsonify(call('GET', 'files', params={'before': before, 'source': scope}))

    @bp.get('/api/workspace/recent-chat')
    @login_required
    def recent_chat():
        if not session.get('studio_subject'):
            return jsonify(error='请使用工作室账号。'), 403
        row = db().execute(
            'SELECT c.id,c.title,c.updated_at FROM chats c '
            'JOIN messages m ON m.id=(SELECT id FROM messages WHERE chat_id=c.id ORDER BY id DESC LIMIT 1) '
            'WHERE c.user_id=? AND c.archived=0 ORDER BY m.id DESC LIMIT 1',
            (g.user['id'],)
        ).fetchone()
        return jsonify(chat=dict(row) if row else None)

    @bp.get('/api/workspace/search')
    @login_required
    def search():
        if not session.get('studio_subject'):
            return jsonify(error='请使用工作室账号。'), 403
        term = request.args.get('q', '').strip()[:100]
        if not term:
            return jsonify(chats=[])
        rows = db().execute(
            'SELECT id,title FROM chats WHERE user_id=? AND instr(lower(title),lower(?))>0 '
            'ORDER BY updated_at DESC,id DESC LIMIT 20', (g.user['id'], term)
        ).fetchall()
        return jsonify(chats=[dict(row) for row in rows])

    @bp.post('/api/workspace/exports/<int:message_id>')
    @login_required
    def export(message_id):
        row = db().execute(
            "SELECT m.content FROM messages m JOIN chats c ON c.id=m.chat_id "
            "WHERE m.id=? AND m.role='assistant' AND c.user_id=?", (message_id, g.user['id'])
        ).fetchone()
        if not row or not row['content']:
            return jsonify(error='没有找到可保存的回答。'), 404
        key = hashlib.sha256(f'chat-markdown-v1:{g.user["id"]}:{message_id}'.encode()).hexdigest()
        saved = call('POST', 'exports', key=key,
                     payload={'filename': f'回答-{message_id}.md', 'content': row['content']})
        file_id = saved.get('id')
        if type(file_id) is not int or file_id < 1:
            raise WorkspaceError('无法确认文件已保存，请重试。', 503)
        return jsonify(id=file_id, filename=saved.get('filename'))

    def resolve(references):
        if not isinstance(references, list) or len(references) > MAX_REFERENCES:
            raise WorkspaceError('一次最多引用 4 个工作室文本文件。', 400)
        names = []
        blocks = []
        total = 0
        seen = set()
        for reference in references:
            if not isinstance(reference, str) or not 1 <= len(reference) <= 512 or reference in seen:
                raise WorkspaceError('文件引用无效，请重新选择。', 400)
            seen.add(reference)
            obj = call('POST', 'read', payload={'ref': reference})
            name, text = obj.get('name'), obj.get('content')
            if not isinstance(name, str) or not isinstance(text, str):
                raise WorkspaceError('无法读取工作室文件。', 503)
            name = re.sub(r'\s+', ' ', name)[:255]
            total += len(text.encode())
            if total > MAX_CONTEXT_BYTES:
                raise WorkspaceError('引用文件合计不能超过 64 KiB。', 413)
            names.append(name)
            blocks.append(f'【附加资料：{name}】\n{text}')
        return names, blocks, total

    return bp, resolve
