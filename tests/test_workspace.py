"""Isolated API contracts. Run with python -m unittest discover -s tests."""
import importlib.util
import io
import json
import os
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

APP_PATH = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "app.py"))
APP_DIR = os.path.dirname(APP_PATH)
if APP_DIR not in sys.path:
    sys.path.insert(0, APP_DIR)
ROOT_TMP = tempfile.TemporaryDirectory(prefix="studio-workspace-tests-")
spec = importlib.util.spec_from_file_location("studio_workspace_app", APP_PATH)
appmod = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = appmod
# Import runs init_db(). Never inherit a developer's real database or service settings.
with patch.dict(os.environ, {
    "APP_DB": os.path.join(ROOT_TMP.name, "initial.sqlite3"),
    "APP_SECRET": "workspace-tests-only",
    "ASTRBOT_URL": "http://astrbot.invalid",
    "ASTRBOT_API_KEY": "test-key",
}, clear=True):
    spec.loader.exec_module(appmod)


def rows_or_wrapped(payload, key):
    if isinstance(payload, dict):
        return payload.get(key, payload.get("items", []))
    return payload


def resource_id(payload, key):
    if isinstance(payload, dict):
        nested = payload.get(key)
        if isinstance(nested, dict) and nested.get("id"):
            return nested["id"]
        return payload.get("id")
    return None


class WorkspaceApiTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="studio-workspace-case-")
        appmod.DB_PATH = os.path.join(self.tmp.name, "db.sqlite3")
        appmod.init_db()
        # Migration execution must be safe and idempotent on an initialized DB.
        appmod.init_db()
        with sqlite3.connect(appmod.DB_PATH) as conn:
            conn.executemany(
                "INSERT INTO users(id,username,password_hash,is_active,session_version,created_at) VALUES(?,?,?,?,?,?)",
                [(1, "alice", "unused", 1, 1, "2026-01-01"), (2, "bob", "unused", 1, 1, "2026-01-01"), (3, "admin", "unused", 1, 1, "2026-01-01")],
            )
            conn.execute("UPDATE users SET is_admin=1 WHERE id=3")
        self.alice, self.alice_csrf = self.client(1)
        self.bob, self.bob_csrf = self.client(2)
        self.admin, self.admin_csrf = self.client(3)

    def tearDown(self):
        self.tmp.cleanup()

    def client(self, user_id):
        client = appmod.app.test_client()
        csrf = f"csrf-{user_id}"
        with client.session_transaction() as session:
            session["uid"] = user_id
            session["session_version"] = 1
            session["_csrf"] = csrf
        return client, {"X-CSRF-Token": csrf}

    def call_json(self, client, method, path, payload=None, headers=None):
        return getattr(client, method)(path, json=payload, headers=headers or {})

    def seed_legacy_project(self):
        with sqlite3.connect(appmod.DB_PATH) as conn:
            conn.execute("INSERT INTO projects(id,user_id,name,created_at,updated_at) VALUES('old',1,'Kept','2025','2025')")
        return 'old'

    def create_template(self, client=None, headers=None, name="Explain", content="Explain step by step"):
        if client is None:
            client, headers = self.alice, self.alice_csrf
        response = self.call_json(client, "post", "/api/templates", {"name": name, "content": content}, headers)
        self.assertIn(response.status_code, (200, 201), response.get_data(as_text=True))
        template_id = resource_id(response.json, "template")
        self.assertTrue(template_id, response.json)
        return template_id

    def seed_chat(self, chat_id="chat-a", owner_id=1, title="Legacy chat", project_id=None):
        with sqlite3.connect(appmod.DB_PATH) as conn:
            columns = {row[1] for row in conn.execute("PRAGMA table_info(chats)")}
            if "project_id" in columns:
                conn.execute(
                    "INSERT INTO chats(id,user_id,title,selected_provider,selected_model,created_at,updated_at,project_id) VALUES(?,?,?,?,?,?,?,?)",
                    (chat_id, owner_id, title, "", "", "2026-01-01", "2026-01-02", project_id),
                )
            else:
                conn.execute(
                    "INSERT INTO chats(id,user_id,title,selected_provider,selected_model,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
                    (chat_id, owner_id, title, "", "", "2026-01-01", "2026-01-02"),
                )
        return chat_id

    def test_retired_project_cannot_delete_history_or_draft(self):
        project_id = self.seed_legacy_project()
        chat = self.seed_chat(project_id=project_id)
        self.assertEqual(self.alice.patch(f"/api/chats/{chat}", json={"draft": "keep me"}, headers=self.alice_csrf).status_code, 200)
        self.assertEqual(self.alice.delete(f"/api/projects/{project_id}", headers=self.alice_csrf).status_code, 410)
        self.assertEqual(self.alice.get(f"/api/chats/{chat}/draft").json["draft"], "keep me")
        self.assertEqual(self.alice.get(f"/api/chats/{chat}").json["project_name"], "Kept")
        self.assertEqual(appmod.app.test_client().get('/api/projects').status_code, 401)

    def test_legacy_schema_migrates_twice_and_keeps_existing_records_usable(self):
        legacy_tmp = tempfile.TemporaryDirectory(prefix="studio-legacy-db-")
        legacy_db = os.path.join(legacy_tmp.name, "legacy.sqlite3")
        appmod.DB_PATH = legacy_db
        with sqlite3.connect(legacy_db) as conn:
            conn.executescript("""
                PRAGMA foreign_keys=ON;
                CREATE TABLE users (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
                    password_hash TEXT NOT NULL,
                    is_admin INTEGER NOT NULL DEFAULT 0,
                    is_active INTEGER NOT NULL DEFAULT 1,
                    created_at TEXT NOT NULL
                );
                CREATE TABLE chats (
                    id TEXT PRIMARY KEY,
                    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    title TEXT NOT NULL DEFAULT '新对话',
                    selected_provider TEXT NOT NULL DEFAULT '',
                    selected_model TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE messages (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
                    role TEXT NOT NULL CHECK(role IN ('user','assistant')),
                    content TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );
                CREATE TABLE attachments (
                    attachment_id TEXT PRIMARY KEY,
                    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    filename TEXT NOT NULL,
                    mimetype TEXT NOT NULL,
                    size INTEGER NOT NULL,
                    created_at TEXT NOT NULL
                );
                INSERT INTO users(id,username,password_hash,created_at) VALUES(1,'legacy-user','unused','2025-01-01');
                INSERT INTO chats(id,user_id,title,created_at,updated_at) VALUES('legacy-chat',1,'Legacy history','2025-01-01','2025-01-02');
                INSERT INTO messages(id,chat_id,role,content,created_at) VALUES(41,'legacy-chat','assistant','Legacy answer','2025-01-02');
                INSERT INTO attachments(attachment_id,user_id,filename,mimetype,size,created_at) VALUES('legacy-file',1,'old.txt','text/plain',4,'2025-01-01');
            """)

        appmod.init_db()
        appmod.init_db()
        columns = {row[1] for row in sqlite3.connect(legacy_db).execute("PRAGMA table_info(chats)")}
        self.assertIn("project_id", columns)
        client, csrf = self.client(1)
        detail = client.get("/api/chats/legacy-chat")
        self.assertEqual(detail.status_code, 200, detail.get_data(as_text=True))
        self.assertIsNone(detail.json.get("project_id"))
        history = client.get("/api/chats/legacy-chat/messages")
        self.assertEqual(history.status_code, 200)
        self.assertEqual(history.json[0].get("id"), 41)
        self.assertEqual(history.json[0].get("content"), "Legacy answer")

        created = self.call_json(client, "post", "/api/projects", {"name": "Migrated project"}, csrf)
        self.assertEqual(created.status_code, 410)
        self.assertIsNone(client.get("/api/chats/legacy-chat").json["project_id"])

        bookmarked = self.call_json(client, "post", "/api/bookmarks", {"message_id": 41}, csrf)
        self.assertEqual(bookmarked.status_code, 200, bookmarked.get_data(as_text=True))
        messages_after_bookmark = client.get("/api/chats/legacy-chat/messages").json
        self.assertEqual(messages_after_bookmark[0].get("id"), 41)
        self.assertEqual(messages_after_bookmark[0].get("bookmark_id"), bookmarked.json.get("id"))
        with sqlite3.connect(legacy_db) as conn:
            self.assertEqual(conn.execute("SELECT filename FROM attachments WHERE attachment_id='legacy-file'").fetchone()[0], "old.txt")
        legacy_tmp.cleanup()

    def test_stale_login_form_redirects_to_fresh_uncached_form(self):
        original = appmod.app.test_client()
        fresh = appmod.app.test_client()
        original.get("/login")
        with original.session_transaction() as session:
            stale_token = session["_csrf"]

        response = fresh.post("/login", data={"_csrf": stale_token})
        self.assertEqual(response.status_code, 303)
        self.assertTrue(response.cache_control.no_store)
        self.assertEqual(response.location, "/login?retry=session")

        page = fresh.get(response.location)
        self.assertEqual(page.status_code, 200)
        self.assertTrue(page.cache_control.no_store)
        self.assertIn("登录页面已刷新".encode(), page.data)
        with fresh.session_transaction() as session:
            new_token = session["_csrf"]
        self.assertNotEqual(stale_token, new_token)
        retry = fresh.post("/login", data={"_csrf": new_token})
        self.assertEqual(retry.status_code, 200)
        self.assertIn("用户名或密码不正确".encode(), retry.data)

    def test_csrf_mutations_without_token_are_rejected(self):
        response = self.alice.post("/api/projects", json={"name": "No CSRF"})
        self.assertEqual(response.status_code, 400)
        self.assertEqual(self.alice.post("/api/templates", json={"name": "blocked"}).status_code, 400)
        self.assertEqual(self.alice.get("/api/templates").json, [])

    def test_disabled_projects_api_and_chat_assignment_return_410_without_deleting_data(self):
        project_id = self.seed_legacy_project()
        chat_id = self.seed_chat("kept-chat", 1, "Kept conversation", project_id)
        self.assertEqual(self.alice.get("/api/projects").status_code, 410)
        self.assertEqual(self.call_json(self.alice, "post", "/api/projects", {"name": "New"}, self.alice_csrf).status_code, 410)
        self.assertEqual(self.alice.get(f"/api/projects/{project_id}").status_code, 410)
        self.assertEqual(self.call_json(self.alice, "patch", f"/api/projects/{project_id}", {"name": "Changed"}, self.alice_csrf).status_code, 410)
        self.assertEqual(self.alice.delete(f"/api/projects/{project_id}", headers=self.alice_csrf).status_code, 410)
        self.assertEqual(self.call_json(self.alice, "patch", f"/api/chats/{chat_id}", {"project_id": project_id}, self.alice_csrf).status_code, 410)

        detail = self.alice.get(f"/api/chats/{chat_id}")
        self.assertEqual(detail.status_code, 200, detail.get_data(as_text=True))
        self.assertEqual(detail.json.get("project_id"), project_id)
        history = rows_or_wrapped(self.alice.get("/api/chats").json, "chats")
        self.assertTrue(any(row.get("id") == chat_id for row in history))
        with sqlite3.connect(appmod.DB_PATH) as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM projects WHERE id=? AND user_id=1", (project_id,)).fetchone()[0], 1)
            self.assertEqual(conn.execute("SELECT project_id FROM chats WHERE id=?", (chat_id,)).fetchone()[0], project_id)

    def test_public_templates_admin_crud_readonly_access_validation_and_migration(self):
        self.assertEqual(self.admin.get("/admin/templates").status_code, 200)
        self.assertEqual(self.alice.get("/admin/templates").status_code, 403)

        created = self.call_json(self.admin, "post", "/api/admin/public-templates", {"name": "Public helper", "content": "Use concise language"}, self.admin_csrf)
        self.assertEqual(created.status_code, 201, created.get_data(as_text=True))
        template_id = created.json.get("id")
        self.assertTrue(template_id, created.json)
        for client in (self.alice, self.bob):
            public_list = client.get("/api/public-templates")
            self.assertEqual(public_list.status_code, 200)
            self.assertTrue(any(item.get("id") == template_id for item in rows_or_wrapped(public_list.json, "templates")))
        self.assertTrue(any(item.get("id") == template_id for item in rows_or_wrapped(self.alice.get("/api/public-templates?q=concise%20language").json, "templates")))

        for client, csrf in ((self.alice, self.alice_csrf), (self.bob, self.bob_csrf)):
            self.assertEqual(self.call_json(client, "patch", f"/api/admin/public-templates/{template_id}", {"name": "Hijack"}, csrf).status_code, 403)
            self.assertEqual(client.delete(f"/api/admin/public-templates/{template_id}", headers=csrf).status_code, 403)
        self.assertEqual(self.call_json(self.admin, "post", "/api/admin/public-templates", {"name": "No CSRF", "content": "x"}).status_code, 400)
        self.assertEqual(self.call_json(self.admin, "post", "/api/admin/public-templates", ["not", "object"], self.admin_csrf).status_code, 400)
        for payload in (
            {"name": "  ", "content": "valid"},
            {"name": "N" * 81, "content": "valid"},
            {"name": "valid", "content": ""},
            {"name": "valid", "content": "x" * 20001},
        ):
            self.assertIn(self.call_json(self.admin, "post", "/api/admin/public-templates", payload, self.admin_csrf).status_code, (400, 422))
        self.assertIn(self.call_json(self.admin, "patch", f"/api/admin/public-templates/{template_id}", {"content": "y" * 20001}, self.admin_csrf).status_code, (400, 422))

        edited = self.call_json(self.admin, "patch", f"/api/admin/public-templates/{template_id}", {"name": "Edited public", "content": "Replacement"}, self.admin_csrf)
        self.assertEqual(edited.status_code, 200, edited.get_data(as_text=True))
        appmod.init_db()
        public_after_migration = self.alice.get("/api/public-templates")
        self.assertTrue(any(item.get("id") == template_id and item.get("content") == "Replacement" for item in rows_or_wrapped(public_after_migration.json, "templates")))

        private_id = self.create_template(self.alice, self.alice_csrf, name="Private only", content="Private body")
        alice_public_ids = {item.get("id") for item in rows_or_wrapped(self.alice.get("/api/public-templates").json, "templates")}
        self.assertNotIn(private_id, alice_public_ids)
        self.assertIn(self.admin.delete(f"/api/admin/public-templates/{template_id}", headers=self.admin_csrf).status_code, (200, 204))

    def test_chat_project_filters_and_foreign_chat_detail_and_project_assignment(self):
        project_id = self.seed_legacy_project()
        self.seed_chat("alice-chat", 1)
        self.seed_chat("bob-chat", 2)
        for client, headers in [(self.alice, self.alice_csrf), (self.bob, self.bob_csrf)]:
            self.assertEqual(client.get(f"/api/chats?project={project_id}").status_code, 410)
            self.assertEqual(client.post("/api/chats", json={"project_id": project_id}, headers=headers).status_code, 410)
        self.assertEqual(self.alice.get("/api/chats?project=none").status_code, 200)
        self.assertEqual(self.alice.get("/api/chats?project=all").status_code, 200)
        self.assertEqual(self.bob.get("/api/chats/alice-chat").status_code, 404)
        self.assertEqual(self.bob.patch("/api/chats/alice-chat", json={"project_id": project_id}, headers=self.bob_csrf).status_code, 404)

    def test_templates_private_crud_validation_and_examples(self):
        template_id = self.create_template()
        listing = self.alice.get("/api/templates")
        self.assertEqual(listing.status_code, 200)
        self.assertTrue(any(item.get("id") == template_id for item in rows_or_wrapped(listing.json, "templates")))
        examples = self.alice.get("/api/template-examples")
        self.assertEqual(examples.status_code, 200)
        self.assertTrue(rows_or_wrapped(examples.json, "examples"))
        self.assertEqual(self.bob.get(f"/api/templates/{template_id}").status_code, 404)
        self.assertEqual(self.call_json(self.bob, "patch", f"/api/templates/{template_id}", {"name": "stolen"}, self.bob_csrf).status_code, 404)
        self.assertEqual(self.bob.delete(f"/api/templates/{template_id}", headers=self.bob_csrf).status_code, 404)
        bob_templates = self.bob.get("/api/templates")
        self.assertFalse(any(item.get("id") == template_id for item in rows_or_wrapped(bob_templates.json, "templates")))
        self.assertIn(self.call_json(self.alice, "post", "/api/templates", {"name": "  ", "content": "text"}, self.alice_csrf).status_code, (400, 422))
        self.assertIn(self.call_json(self.alice, "post", "/api/templates", {"name": "Too long", "content": "x" * 20001}, self.alice_csrf).status_code, (400, 422))
        updated = self.call_json(self.alice, "patch", f"/api/templates/{template_id}", {"content": "Edited body"}, self.alice_csrf)
        self.assertEqual(updated.status_code, 200, updated.get_data(as_text=True))
        self.assertIn(self.alice.delete(f"/api/templates/{template_id}", headers=self.alice_csrf).status_code, (200, 204))

    def test_bookmark_idempotency_snapshot_note_and_foreign_message_scope(self):
        chat_id = self.seed_chat("source-chat", 1, "Source title")
        with sqlite3.connect(appmod.DB_PATH) as conn:
            cursor = conn.execute("INSERT INTO messages(chat_id,role,content,created_at) VALUES(?,?,?,?)", (chat_id, "assistant", "Saved answer", "2026-01-02"))
            assistant_message_id = cursor.lastrowid
            user_cursor = conn.execute("INSERT INTO messages(chat_id,role,content,created_at) VALUES(?,?,?,?)", (chat_id, "user", "Question", "2026-01-01"))
            user_message_id = user_cursor.lastrowid
            conn.execute("INSERT INTO chats(id,user_id,title,selected_provider,selected_model,created_at,updated_at) VALUES(?,?,?,?,?,?,?)", ("bob-source", 2, "Bob", "", "", "2026-01-01", "2026-01-02"))
            foreign_cursor = conn.execute("INSERT INTO messages(chat_id,role,content,created_at) VALUES(?,?,?,?)", ("bob-source", "assistant", "Bob secret", "2026-01-02"))
            foreign_message_id = foreign_cursor.lastrowid

        first = self.call_json(self.alice, "post", "/api/bookmarks", {"message_id": assistant_message_id}, self.alice_csrf)
        self.assertIn(first.status_code, (200, 201), first.get_data(as_text=True))
        bookmark_id = resource_id(first.json, "bookmark")
        self.assertTrue(bookmark_id, first.json)
        second = self.call_json(self.alice, "post", "/api/bookmarks", {"message_id": assistant_message_id}, self.alice_csrf)
        self.assertIn(second.status_code, (200, 201), second.get_data(as_text=True))
        self.assertEqual(resource_id(second.json, "bookmark"), bookmark_id)
        bookmarks = rows_or_wrapped(self.alice.get("/api/bookmarks").json, "bookmarks")
        self.assertEqual(sum(1 for item in bookmarks if item.get("id") == bookmark_id), 1)
        item = next(item for item in bookmarks if item.get("id") == bookmark_id)
        for field in ("content", "note", "source_chat_id", "source_title", "source_available"):
            self.assertIn(field, item)
        self.assertEqual(item["content"], "Saved answer")
        self.assertEqual(item["source_chat_id"], chat_id)
        self.assertTrue(item["source_available"])
        message_rows = self.alice.get(f"/api/chats/{chat_id}/messages").json
        source_message = next(row for row in message_rows if row.get("id") == assistant_message_id)
        self.assertEqual(source_message.get("bookmark_id"), bookmark_id)
        self.assertIn(self.call_json(self.alice, "post", "/api/bookmarks", {"message_id": user_message_id}, self.alice_csrf).status_code, (400, 404, 422))
        self.assertIn(self.call_json(self.bob, "post", "/api/bookmarks", {"message_id": assistant_message_id}, self.bob_csrf).status_code, (400, 404))
        bob_bookmarks = self.bob.get("/api/bookmarks")
        self.assertEqual(bob_bookmarks.status_code, 200)
        self.assertFalse(any(item.get("id") == bookmark_id for item in rows_or_wrapped(bob_bookmarks.json, "bookmarks")))
        self.assertEqual(self.bob.get(f"/api/bookmarks/{bookmark_id}").status_code, 404)
        self.assertEqual(self.bob.patch(f"/api/bookmarks/{bookmark_id}", json={"note": "steal"}, headers=self.bob_csrf).status_code, 404)
        self.assertEqual(self.bob.delete(f"/api/bookmarks/{bookmark_id}", headers=self.bob_csrf).status_code, 404)
        note = self.call_json(self.alice, "patch", f"/api/bookmarks/{bookmark_id}", {"note": "remember this"}, self.alice_csrf)
        self.assertEqual(note.status_code, 200, note.get_data(as_text=True))
        with patch.object(appmod.requests, "delete", return_value=Mock(status_code=404, content=b"")):
            deleted = self.alice.delete(f"/api/chats/{chat_id}", headers=self.alice_csrf)
        self.assertIn(deleted.status_code, (200, 204))
        surviving = self.alice.get("/api/bookmarks")
        saved = next(item for item in rows_or_wrapped(surviving.json, "bookmarks") if item.get("id") == bookmark_id)
        self.assertEqual(saved["content"], "Saved answer")
        self.assertEqual(saved["note"], "remember this")
        self.assertEqual(saved["source_chat_id"], chat_id)
        self.assertEqual(saved["source_title"], "Source title")
        self.assertFalse(saved["source_available"])

    def test_bookmark_list_single_query_scope_search_and_title(self):
        self.seed_chat("source", title="新标题")
        self.seed_chat("foreign", 2, "Never reveal this title")
        with sqlite3.connect(appmod.DB_PATH) as conn:
            conn.executemany("INSERT INTO bookmarks VALUES(?,?,?,?,?,?,?,?,?)", [
                ("b", 1, 1, "source", "原始%", "hello", "", "1", "1"),
                ("a", 1, 2, "missing", "已删除", "hello", "_", "1", "1"),
                ("c", 1, 3, "foreign", "快照", "hello", "", "2", "2"),
                ("d", 2, 4, "foreign", "secret", "hello", "", "3", "3"),
            ])
        queries = []
        connect = sqlite3.connect
        def traced(*args, **kwargs):
            conn = connect(*args, **kwargs)
            conn.set_trace_callback(queries.append)
            return conn
        with patch.object(sqlite3, 'connect', traced):
            rows = self.alice.get('/api/bookmarks').json
        self.assertEqual(sum('from bookmarks' in sql.lower() for sql in queries), 1)
        self.assertEqual([(r['id'], r['source_title'], r['source_available']) for r in rows],
                         [('c','快照',False), ('a','已删除',False), ('b','新标题',True)])
        for query, expected in [('%','b'), ('_', 'a'), ('原始','b')]:
            matches = self.alice.get('/api/bookmarks', query_string={'q': query}).json
            self.assertEqual([r['id'] for r in matches], [expected])
            self.assertEqual(matches[0], self.alice.get('/api/bookmarks/'+expected).json)

    def test_model_filter_and_validation(self):
        records = [dict(id='p', model='m', provider_type='chat_completion'),
                   dict(id='p', model='off', provider_type='chat_completion', enable=False),
                   dict(id='p', model='audio', provider_type='tts')]
        with patch.object(appmod, 'provider_records', return_value=records):
            self.assertEqual([x['model'] for x in self.alice.get('/api/models').json['models']], ['m'])
            chat = self.seed_chat()
            for name, status in [('m',200), ('off',400), ('audio',400)]:
                body = dict(selected_provider='p', selected_model=name)
                self.assertEqual(self.alice.post('/api/chats', json=body, headers=self.alice_csrf).status_code, status)
                self.assertEqual(self.alice.patch('/api/chats/'+chat, json=body, headers=self.alice_csrf).status_code, status)
            self.assertEqual(self.alice.get('/api/chats/'+chat).json['selected_model'], 'm')

    def test_attachment_kind(self):
        for mime, expected in [('image/png','image'), ('audio/mpeg','record'), ('video/mp4','video'),
                               ('audio','file'), ('text/plain','file')]:
            self.assertEqual(appmod.attachment_kind(mime), expected)

    def test_stream_terminal_states_and_cleanup(self):
        for mode in ('done', 'closed_on_done', 'error', 'interrupted'):
            chat = self.seed_chat(mode)
            key = 'receipt-test-key-'+mode
            upstream = Mock(status_code=200, headers={'Content-Type':'text/event-stream'})
            upstream.__enter__ = Mock(return_value=upstream)
            upstream.__exit__ = Mock(return_value=False)
            upstream.iter_lines.return_value = ['data: {"type":"plain","data":"text"}']
            if mode != 'error':
                upstream.iter_lines.return_value.append('data: [DONE]')
            with patch.object(appmod.requests,'post',return_value=upstream), patch.object(
                    appmod.send_runs,'terminate',wraps=appmod.send_runs.terminate) as terminate:
                response = self.alice.post(f'/api/chats/{chat}/send', json={'message':'hi'},
                    headers={**self.alice_csrf,'Idempotency-Key':key}, buffered=False)
                for frame in response.response:
                    if mode == 'interrupted' or (mode == 'closed_on_done' and b'"done"' in frame):
                        break
                response.close()
                expected = {'error':'failed','interrupted':'interrupted'}.get(mode,'completed')
                self.assertEqual(terminate.call_count, int(expected != 'completed'))
                self.assertEqual(self.alice.get(f'/api/chats/{chat}/runs/{key}').json['state'], expected)

    def test_stable_message_ids_and_persisted_assistant_id_in_sse_done(self):
        chat_id = self.seed_chat("message-chat", 1)
        upstream = Mock(status_code=200, headers={"Content-Type": "text/event-stream"})
        upstream.__enter__ = Mock(return_value=upstream)
        upstream.__exit__ = Mock(return_value=False)
        # requests.iter_lines(decode_unicode=True) yields decoded text strings.
        upstream.iter_lines.return_value = ['data: {"type":"complete","data":"Assistant answer"}']
        with patch.object(appmod.requests, "post", return_value=upstream):
            response = self.alice.post(f"/api/chats/{chat_id}/send", json={"message": "Question"}, headers=self.alice_csrf, buffered=True)
        self.assertEqual(response.status_code, 200, response.get_data(as_text=True))
        events = []
        for frame in response.get_data(as_text=True).split("\n\n"):
            if frame.startswith("data:"):
                events.append(json.loads(frame[5:].strip()))
        done = next(event for event in events if event.get("done"))
        assistant_id = done.get("assistant_message_id")
        self.assertIsNotNone(assistant_id, done)
        messages = self.alice.get(f"/api/chats/{chat_id}/messages")
        self.assertEqual(messages.status_code, 200)
        assistant_rows = [item for item in rows_or_wrapped(messages.json, "messages") if item.get("role") == "assistant"]
        user_rows = [item for item in rows_or_wrapped(messages.json, "messages") if item.get("role") == "user"]
        self.assertEqual(len(assistant_rows), 1)
        self.assertEqual(assistant_rows[0].get("id"), assistant_id)
        self.assertTrue(user_rows[0].get("id"))
        self.assertTrue(all(item.get("id") for item in assistant_rows + user_rows))
        self.assertEqual(self.bob.get(f"/api/chats/{chat_id}/messages").status_code, 404)

    def test_rate_limited_model_reports_a_terminal_error_without_saving_a_reply(self):
        chat_id = self.seed_chat("rate-limit-chat", 1)
        upstream = Mock(status_code=429)
        upstream.__enter__ = Mock(return_value=upstream)
        upstream.__exit__ = Mock(return_value=False)
        with patch.object(appmod.requests, "post", return_value=upstream):
            response = self.alice.post(f"/api/chats/{chat_id}/send", json={"message": "Question"}, headers=self.alice_csrf, buffered=True)
        frames = response.get_data(as_text=True)
        self.assertIn('"status": "waiting"', frames)
        self.assertIn("模型服务限流", frames)
        self.assertNotIn('"done"', frames)
        messages = self.alice.get(f"/api/chats/{chat_id}/messages").json
        self.assertEqual([message["role"] for message in messages], ["user"])

    def test_assistant_persistence_honors_foreign_keys_and_emits_terminal_error(self):
        chat_id = self.seed_chat("deleted-during-stream", 1)

        class DeleteChatDuringStream:
            def __iter__(self):
                with sqlite3.connect(appmod.DB_PATH) as conn:
                    conn.execute("PRAGMA foreign_keys=ON")
                    conn.execute("DELETE FROM chats WHERE id=?", (chat_id,))
                yield 'data: {"type":"complete","data":"Answer"}'

        upstream = Mock(status_code=200, headers={"Content-Type": "text/event-stream"})
        upstream.__enter__ = Mock(return_value=upstream)
        upstream.__exit__ = Mock(return_value=False)
        upstream.iter_lines.return_value = DeleteChatDuringStream()
        with patch.object(appmod.requests, "post", return_value=upstream):
            response = self.alice.post(f"/api/chats/{chat_id}/send", json={"message": "Question"}, headers=self.alice_csrf, buffered=True)
        frames = response.get_data(as_text=True)
        self.assertIn("回复未能保存到当前会话", frames)
        self.assertNotIn('"done"', frames)
        with sqlite3.connect(appmod.DB_PATH) as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM messages WHERE chat_id=?", (chat_id,)).fetchone()[0], 0)

    def test_upload_id_conflict_does_not_reassign_another_users_attachment(self):
        with sqlite3.connect(appmod.DB_PATH) as conn:
            conn.execute(
                "INSERT INTO attachments(attachment_id,user_id,filename,mimetype,size,created_at) VALUES(?,?,?,?,?,?)",
                ("shared-id", 1, "alice.txt", "text/plain", 4, "2026-01-01"),
            )
        upstream = Mock(status_code=200)
        upstream.json.return_value = {"status": "ok", "data": {"attachment_id": "shared-id"}}
        with patch.object(appmod.requests, "post", return_value=upstream):
            response = self.bob.post(
                "/api/upload",
                data={"file": (io.BytesIO(b"bob"), "bob.txt")},
                headers=self.bob_csrf,
                content_type="multipart/form-data",
            )
        self.assertEqual(response.status_code, 409, response.get_data(as_text=True))
        with sqlite3.connect(appmod.DB_PATH) as conn:
            row = conn.execute("SELECT user_id,filename,size FROM attachments WHERE attachment_id='shared-id'").fetchone()
        self.assertEqual(row, (1, "alice.txt", 4))

    def test_stop_distinguishes_refusal_from_upstream_acceptance(self):
        chat_id = self.seed_chat("stop-owner", 1)
        upstream = Mock()
        with patch.object(appmod.requests, "post", return_value=upstream) as post:
            url = f"/api/chats/{chat_id}/stop"
            self.assertEqual(self.bob.post(url, headers=self.bob_csrf).status_code, 404)
            post.assert_not_called()
            upstream.json.return_value = {"status": "error", "message": "Permission denied"}
            self.assertEqual(self.alice.post(url, headers=self.alice_csrf).status_code, 409)
            upstream.json.return_value = {"status": "ok", "data": {"stopped_count": 0}}
            self.assertFalse(self.alice.post(url, headers=self.alice_csrf).json["stopped"])
            upstream.json.return_value = {"status": "ok", "data": {"stopped_count": 1}}
            self.assertTrue(self.alice.post(url, headers=self.alice_csrf).json["stopped"])

    def test_installed_astrbot_owner_refusal_keeps_history_and_explains_archive(self):
        chat_id = self.seed_chat("owner-refused", 1)
        upstream = Mock(status_code=200, content=b"response")
        upstream.json.return_value = {"status": "error", "message": "Permission denied"}
        with patch.object(appmod.requests, "delete", return_value=upstream):
            response = self.alice.delete(f"/api/chats/{chat_id}", headers=self.alice_csrf)
        self.assertEqual(response.status_code, 409)
        self.assertIn("归档", response.json["error"])
        self.assertEqual(self.alice.get(f"/api/chats/{chat_id}").status_code, 200)


if __name__ == "__main__":
    unittest.main(verbosity=2)
