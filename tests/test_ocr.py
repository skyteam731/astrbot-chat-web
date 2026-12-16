"""Flask integration regressions for attachment OCR."""
import sqlite3
import unittest
from unittest.mock import Mock, patch

import test_workspace as workspace

appmod = workspace.appmod


class AttachmentOcrTests(unittest.TestCase):
    def setUp(self):
        workspace.WorkspaceApiTests.setUp(self)

    def tearDown(self):
        workspace.WorkspaceApiTests.tearDown(self)

    def client(self, user_id):
        return workspace.WorkspaceApiTests.client(self, user_id)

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

    def ocr(self, client, attachment_id, csrf=True):
        headers = self.alice_csrf if csrf else {}
        return client.post(f"/api/attachments/{attachment_id}/ocr", headers=headers)

    def assert_rejected(self, response):
        self.assertGreaterEqual(response.status_code, 400, response.get_data(as_text=True))
        self.assertLess(response.status_code, 500, response.get_data(as_text=True))

    def test_accepts_png_jpeg_and_pdf_and_returns_recognized_text(self):
        samples = [
            ("scan-png", "scan.png", "image/png", b"\x89PNG\r\n\x1a\nimage"),
            ("scan-jpeg", "scan.jpg", "image/jpeg", b"\xff\xd8\xffimage"),
            ("scan-pdf", "scan.pdf", "application/pdf", b"%PDF-1.7\nscan"),
        ]
        for attachment_id, filename, mimetype, data in samples:
            with self.subTest(mimetype=mimetype):
                self.add_attachment(attachment_id, filename, mimetype, size=len(data))
                fetched = self.upstream_file(data)
                with patch.object(appmod.attachment_text, "fetch_file", return_value=fetched) as fetch, \
                     patch.object(appmod.ocr_client, "recognize", return_value="recognized words") as recognize:
                    response = self.ocr(self.alice, attachment_id)
                self.assertEqual(response.status_code, 200, response.get_data(as_text=True))
                self.assertEqual(response.get_json()["text"], "recognized words")
                fetch.assert_called_once_with(appmod.ASTRBOT_URL, appmod.ASTRBOT_API_KEY, attachment_id, (3, 8))
                recognize.assert_called_once_with(data)
                self.assertTrue(fetched.close.called)

    def test_rejects_another_users_attachment_before_fetching_or_recognizing(self):
        self.add_attachment("private-scan", "private.png", "image/png", owner=2, size=8)
        with patch.object(appmod.attachment_text, "fetch_file") as fetch, \
             patch.object(appmod.ocr_client, "recognize") as recognize:
            response = self.ocr(self.alice, "private-scan")
        self.assert_rejected(response)
        fetch.assert_not_called()
        recognize.assert_not_called()

    def test_requires_csrf_token(self):
        self.add_attachment("csrf-scan", "scan.png", "image/png", size=8)
        with patch.object(appmod.attachment_text, "fetch_file") as fetch, \
             patch.object(appmod.ocr_client, "recognize") as recognize:
            response = self.ocr(self.alice, "csrf-scan", csrf=False)
        self.assert_rejected(response)
        fetch.assert_not_called()
        recognize.assert_not_called()

    def test_rejects_unsupported_type_and_oversize_without_fetching(self):
        self.add_attachment("text-file", "notes.txt", "text/plain", size=8)
        self.add_attachment("large-scan", "large.png", "image/png", size=10 * 1024 * 1024 + 1)
        with patch.object(appmod.attachment_text, "fetch_file") as fetch, \
             patch.object(appmod.ocr_client, "recognize") as recognize:
            for attachment_id in ("text-file", "large-scan"):
                with self.subTest(attachment=attachment_id):
                    self.assert_rejected(self.ocr(self.alice, attachment_id))
        fetch.assert_not_called()
        recognize.assert_not_called()

    def test_rejects_missing_attachment(self):
        with patch.object(appmod.attachment_text, "fetch_file") as fetch, \
             patch.object(appmod.ocr_client, "recognize") as recognize:
            response = self.ocr(self.alice, "no-such-attachment")
        self.assert_rejected(response)
        fetch.assert_not_called()
        recognize.assert_not_called()

    def test_rejects_upstream_missing_file_without_recognition(self):
        self.add_attachment("gone-scan", "gone.png", "image/png", size=8)
        with patch.object(appmod.attachment_text, "fetch_file", return_value=self.upstream_file(b"", status=404)), \
             patch.object(appmod.ocr_client, "recognize") as recognize:
            response = self.ocr(self.alice, "gone-scan")
        self.assert_rejected(response)
        recognize.assert_not_called()


if __name__ == "__main__":
    unittest.main(verbosity=2)
