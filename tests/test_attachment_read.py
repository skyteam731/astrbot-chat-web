"""Flask integration regressions for verified text attachment reads."""
import hashlib
import json
import sqlite3
import unittest
from unittest.mock import Mock, patch

import test_workspace as workspace

appmod = workspace.appmod


class AttachmentReadTests(unittest.TestCase):
    def setUp(self):
        workspace.WorkspaceApiTests.setUp(self)

    def tearDown(self):
        workspace.WorkspaceApiTests.tearDown(self)

    def client(self, user_id):
        return workspace.WorkspaceApiTests.client(self, user_id)

    def seed_chat(self, *args, **kwargs):
        return workspace.WorkspaceApiTests.seed_chat(self, *args, **kwargs)

    def add_attachment(self, attachment_id, filename, mimetype, owner=1, size=0):
        with sqlite3.connect(appmod.DB_PATH) as conn:
            conn.execute(
                "INSERT INTO attachments(attachment_id,user_id,filename,mimetype,size,created_at) VALUES(?,?,?,?,?,?)",
                (attachment_id, owner, filename, mimetype, size, "2026-01-01"),
            )

    def upstream_file(self, data, status=200):
        response = Mock(status_code=status, content=data)
        response.iter_content.return_value = iter([data])
        response.close = Mock()
        return response

    def model_stream(self):
        response = Mock(status_code=200, headers={"Content-Type": "text/event-stream"})
        response.__enter__ = Mock(return_value=response)
        response.__exit__ = Mock(return_value=False)
        response.iter_lines.return_value = ['data: {"type":"complete","data":"ok"}']
        return response

    def send(self, chat, attachments, message="Inspect this", key="attachment-read-key-0001"):
        return self.alice.post(
            f"/api/chats/{chat}/send",
            json={"message": message, "attachments": attachments},
            headers={**self.alice_csrf, "Idempotency-Key": key},
            buffered=True,
        )

    def test_reads_12271_byte_markdown_once_and_sends_only_plain_text(self):
        # Markers at the beginning, middle, and end catch truncation or duplicate chunks.
        data = ("BEGIN-9f31\n" + "ordinary markdown\n" * 600 + "MIDDLE-74c2\n" +
                "more content\n" * 100 + "x" * 138 + "\nEND-a08d\n").encode("utf-8")
        self.assertEqual(len(data), 12271)
        self.add_attachment("text-1", "notes.md", "text/markdown", size=len(data))
        chat = self.seed_chat("read-full")
        fetched = self.upstream_file(data)
        model = self.model_stream()
        request = {"id": "text-1", "read": {"mode": "full", "sha256": hashlib.sha256(data).hexdigest()}}
        with patch.object(appmod.requests, "get", return_value=fetched) as get, patch.object(
                appmod.requests, "post", return_value=model) as post:
            response = self.send(chat, [request])
        self.assertEqual(response.status_code, 200, response.get_data(as_text=True))
        get.assert_called_once()
        get.assert_called_with(
            "http://astrbot.invalid/api/v1/file", params={"attachment_id": "text-1"},
            headers={"Authorization": "Bearer test-key"}, timeout=(3, 6),
            stream=True, allow_redirects=False,
        )
        payload = post.call_args.kwargs["json"]
        segments = payload["message"]
        plain = "\n".join(part.get("text", "") for part in segments if part.get("type") == "plain")
        for marker in ("BEGIN-9f31", "MIDDLE-74c2", "END-a08d"):
            self.assertEqual(plain.count(marker), 1)
        self.assertEqual(sum(part.get("type") == "plain" for part in segments), 1)
        self.assertFalse(any(part.get("attachment_id") == "text-1" for part in segments))
        self.assertTrue(fetched.close.called)
        # Stored history keeps the attachment reference and question, not a second body copy.
        history = self.alice.get(f"/api/chats/{chat}/messages").json
        user = next(row for row in history if row["role"] == "user")
        self.assertEqual(user["content"], "Inspect this")
        self.assertEqual(user["attachments"][0]["id"], "text-1")
        self.assertTrue(user["attachments"][0]["confirmed"])
        self.assertEqual(plain.count(data.decode()), 1)

    def test_mixed_text_and_image_keeps_image_channel_and_reads_text_once(self):
        text = b"the text source"
        image = b"\x89PNG\r\n\x1a\nsynthetic"
        self.add_attachment("text-mix", "source.txt", "text/plain", size=len(text))
        self.add_attachment("image-mix", "picture.png", "image/png", size=len(image))
        chat = self.seed_chat("read-mixed")
        fetched = self.upstream_file(text)
        with patch.object(appmod.requests, "get", return_value=fetched) as get, patch.object(
                appmod.requests, "post", return_value=self.model_stream()) as post:
            response = self.send(chat, [
                {"id": "text-mix", "read": {"mode": "full", "sha256": hashlib.sha256(text).hexdigest()}},
                {"id": "image-mix"},
            ])
        self.assertEqual(response.status_code, 200, response.get_data(as_text=True))
        get.assert_called_once()
        segments = post.call_args.kwargs["json"]["message"]
        self.assertIn("the text source", " ".join(s.get("text", "") for s in segments))
        self.assertTrue(any(s.get("type") == "image" and s.get("attachment_id") == "image-mix" for s in segments))
        self.assertFalse(any(s.get("attachment_id") == "text-mix" for s in segments))

    def test_lines_are_inclusive_normalized_and_bom_is_removed(self):
        data = b"\xef\xbb\xbfline one\r\nline two\rline three\nline four\n"
        self.add_attachment("lines-1", "lines.txt", "text/plain", size=len(data))
        chat = self.seed_chat("read-lines")
        with patch.object(appmod.requests, "get", return_value=self.upstream_file(data)), patch.object(
                appmod.requests, "post", return_value=self.model_stream()) as post:
            response = self.send(chat, [{"id": "lines-1", "read": {
                "mode": "lines", "from_line": 2, "to_line": 3,
                "sha256": hashlib.sha256(data).hexdigest(),
            }}])
        self.assertEqual(response.status_code, 200, response.get_data(as_text=True))
        plain = "\n".join(s.get("text", "") for s in post.call_args.kwargs["json"]["message"] if s.get("type") == "plain")
        self.assertIn("line two\nline three", plain)
        self.assertNotIn("line one", plain)
        self.assertNotIn("line four", plain)

    def test_foreign_attachment_rejected_before_upstream_or_model(self):
        self.add_attachment("bobs-text", "private.txt", "text/plain", owner=2)
        chat = self.seed_chat("foreign-read")
        with patch.object(appmod.requests, "get") as get, patch.object(appmod.requests, "post") as post:
            response = self.send(chat, [{"id": "bobs-text", "read": {
                "mode": "full", "sha256": hashlib.sha256(b"private").hexdigest(),
            }}])
        self.assertEqual(response.status_code, 400)
        get.assert_not_called()
        post.assert_not_called()

    def test_changed_source_returns_conflict_before_creating_send_or_model_request(self):
        expected, actual = b"old version", b"new version"
        self.add_attachment("changed", "changed.md", "text/markdown", size=len(expected))
        chat = self.seed_chat("changed-read")
        with patch.object(appmod.requests, "get", return_value=self.upstream_file(actual)) as get, patch.object(
                appmod.requests, "post") as post:
            response = self.send(chat, [{"id": "changed", "read": {
                "mode": "full", "sha256": hashlib.sha256(expected).hexdigest(),
            }}])
        self.assertEqual(response.status_code, 409, response.get_data(as_text=True))
        get.assert_called_once()
        post.assert_not_called()
        with sqlite3.connect(appmod.DB_PATH) as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM messages WHERE chat_id=?", (chat,)).fetchone()[0], 0)
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM send_runs WHERE chat_id=?", (chat,)).fetchone()[0], 0)

    def test_upstream_missing_file_is_a_client_error_without_send(self):
        data = b"source"
        self.add_attachment("gone", "gone.txt", "text/plain", size=len(data))
        chat = self.seed_chat("gone-read")
        with patch.object(appmod.requests, "get", return_value=self.upstream_file(b"", status=404)) as get, patch.object(
                appmod.requests, "post") as post:
            response = self.send(chat, [{"id": "gone", "read": {
                "mode": "full", "sha256": hashlib.sha256(data).hexdigest(),
            }}])
        self.assertGreaterEqual(response.status_code, 400)
        self.assertLess(response.status_code, 500)
        get.assert_called_once()
        post.assert_not_called()

    def test_text_and_selected_range_limits_are_enforced_before_send(self):
        cases = [
            ("too-large-full", "large.txt", b"x" * (32 * 1024 + 1), {"mode": "full"}),
            ("too-large-range", "long-line.txt", b"x" * (32 * 1024 + 1), {"mode": "lines", "from_line": 1, "to_line": 1}),
            ("bad-range", "lines.txt", b"a\nb\n", {"mode": "lines", "from_line": 0, "to_line": 2}),
        ]
        for attachment_id, filename, data, read in cases:
            with self.subTest(attachment=attachment_id):
                self.add_attachment(attachment_id, filename, "text/plain", size=len(data))
                chat = self.seed_chat("limit-" + attachment_id)
                with patch.object(appmod.requests, "get", return_value=self.upstream_file(data)), patch.object(
                        appmod.requests, "post") as post:
                    request = {"id": attachment_id, "read": {**read, "sha256": hashlib.sha256(data).hexdigest()}}
                    response = self.send(chat, [request], key="attachment-limit-key-" + attachment_id)
                self.assertGreaterEqual(response.status_code, 400, response.get_data(as_text=True))
                self.assertLess(response.status_code, 500, response.get_data(as_text=True))
                post.assert_not_called()
                with sqlite3.connect(appmod.DB_PATH) as conn:
                    self.assertEqual(conn.execute("SELECT COUNT(*) FROM messages WHERE chat_id=?", (chat,)).fetchone()[0], 0)

    def test_mixed_workspace_and_upload_limit(self):
        data = b"x" * 32768
        self.add_attachment("mixed", "text.csv", "text/csv", size=len(data))
        chat = self.seed_chat("combined-budget")
        item = {"id": "mixed", "read": {"mode": "full", "sha256": hashlib.sha256(data).hexdigest()}}
        with patch.object(appmod, "WORKSPACE_ENABLED", True), patch.object(
                appmod, "resolve_workspace_files", create=True, return_value=(["a", "b"], ["a", "b"], 32769)), patch.object(
                appmod.requests, "get", return_value=self.upstream_file(data)), patch.object(appmod.requests, "post") as post:
            result = self.alice.post(f"/api/chats/{chat}/send", json={
                "message": "test", "attachments": [item], "workspace_files": ["a", "b"]}, headers=self.alice_csrf)
            self.assertEqual(result.status_code, 413)
            post.assert_not_called()

    def test_bad_text_cannot_be_sent(self):
        for number, data in enumerate([b"\xff", b"a\x00b", b"   ", b"a" * 1048577]):
            identity = "invalid-" + str(number)
            self.add_attachment(identity, "data.json", "application/json", size=len(data))
            chat = self.seed_chat(identity)
            with patch.object(appmod.requests, "get", return_value=self.upstream_file(data)), patch.object(
                    appmod.requests, "post") as post:
                result = self.send(chat, [{"id": identity, "read": {"mode": "full", "sha256": hashlib.sha256(data).hexdigest()}}])
                self.assertIn(result.status_code, (400, 413, 415))
                post.assert_not_called()

    def test_idempotent_retry_does_not_reread_or_resend_completed_text(self):
        data = b"retry-safe source"
        self.add_attachment("retry-text", "retry.txt", "text/plain", size=len(data))
        chat = self.seed_chat("read-retry")
        request = [{"id": "retry-text", "read": {"mode": "full", "sha256": hashlib.sha256(data).hexdigest()}}]
        fetched, model = self.upstream_file(data), self.model_stream()
        with patch.object(appmod.requests, "get", return_value=fetched) as get, patch.object(
                appmod.requests, "post", return_value=model) as post:
            first = self.send(chat, request, key="attachment-retry-key-0001")
            second = self.send(chat, request, key="attachment-retry-key-0001")
        self.assertEqual(first.status_code, 200, first.get_data(as_text=True))
        self.assertEqual(second.status_code, 200, second.get_data(as_text=True))
        self.assertIn('"replayed": true', second.get_data(as_text=True))
        get.assert_called_once()
        post.assert_called_once()
        with sqlite3.connect(appmod.DB_PATH) as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM messages WHERE chat_id=? AND role='user'", (chat,)).fetchone()[0], 1)


if __name__ == "__main__":
    unittest.main(verbosity=2)
