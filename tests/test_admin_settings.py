"""Admin defaults and audit log API integration regressions."""
import unittest
from unittest.mock import Mock, patch

import test_workspace as workspace

appmod = workspace.appmod


class AdminSettingsTests(unittest.TestCase):
    client = workspace.WorkspaceApiTests.client
    seed_chat = workspace.WorkspaceApiTests.seed_chat
    def setUp(self):
        workspace.WorkspaceApiTests.setUp(self)

    def tearDown(self):
        workspace.WorkspaceApiTests.tearDown(self)

    def test_default_model_get_put_reset_and_model_list(self):
        providers = [
            {"id": "provider-a", "model": "model-a"},
            {"id": "provider-b", "model": "model-b"},
        ]
        with patch.object(appmod, "active_chat_providers", return_value=providers):
            initial = self.admin.get("/api/admin/default-model")
            self.assertEqual(initial.status_code, 200, initial.get_data(as_text=True))
            self.assertEqual(initial.json["provider_id"], "")
            self.assertEqual(initial.json["model"], "")

            saved = self.admin.put("/api/admin/default-model", json={
                "provider_id": "provider-a", "model": "model-a",
            }, headers=self.admin_csrf)
            self.assertEqual(saved.status_code, 200, saved.get_data(as_text=True))
            self.assertEqual(saved.json["provider_id"], "provider-a")
            self.assertEqual(saved.json["model"], "model-a")
            self.assertEqual(self.admin.get("/api/admin/default-model").json,
                             {"provider_id": "provider-a", "model": "model-a"})

            reset = self.admin.put("/api/admin/default-model", json={
                "provider_id": "", "model": "",
            }, headers=self.admin_csrf)
            self.assertEqual(reset.status_code, 200, reset.get_data(as_text=True))
            self.assertEqual(reset.json["provider_id"], "")
            self.assertEqual(reset.json["model"], "")
            self.assertEqual(self.admin.get("/api/admin/default-model").json,
                             {"provider_id": "", "model": ""})

    def test_default_model_and_audit_routes_require_admin_and_csrf(self):
        for path in ("/api/admin/default-model", "/api/admin/changes"):
            with self.subTest(path=path):
                self.assertEqual(self.alice.get(path).status_code, 403)
        self.assertEqual(self.alice.put("/api/admin/default-model", json={
            "provider_id": "", "model": "",
        }, headers=self.alice_csrf).status_code, 403)
        self.assertEqual(self.admin.put("/api/admin/default-model", json={
            "provider_id": "", "model": "",
        }).status_code, 400)

    def test_default_model_change_and_public_template_creation_are_audited(self):
        with patch.object(appmod, "active_chat_providers", return_value=[
            {"id": "provider-a", "model": "model-a"},
        ]):
            saved = self.admin.put("/api/admin/default-model", json={
                "provider_id": "provider-a", "model": "model-a",
            }, headers=self.admin_csrf)
        self.assertEqual(saved.status_code, 200, saved.get_data(as_text=True))
        created = self.admin.post("/api/admin/public-templates", json={
            "name": "Shared helper", "content": "Use a short answer",
        }, headers=self.admin_csrf)
        self.assertIn(created.status_code, (200, 201), created.get_data(as_text=True))

        response = self.admin.get("/api/admin/changes")
        self.assertEqual(response.status_code, 200, response.get_data(as_text=True))
        payload = response.json
        self.assertIsInstance(payload, dict)
        self.assertIn("items", payload)
        self.assertIsInstance(payload["items"], list)
        rows = payload["items"]
        self.assertTrue(rows)
        for row in rows:
            self.assertIn("actor", row)
            self.assertIn("content", row)
        joined = " ".join(str(row["content"]) for row in rows)
        self.assertIn("model-a", joined)
        self.assertIn("Shared helper", joined)
        self.assertTrue(any("admin" in str(row["actor"]) for row in rows))

    def test_explicit_model_selection_takes_precedence_over_default(self):
        chat = self.seed_chat("explicit-model")
        with patch.object(appmod, "active_chat_providers", return_value=[
            {"id": "default-provider", "model": "default-model"},
            {"id": "chosen-provider", "model": "chosen-model"},
        ]):
            saved = self.admin.put("/api/admin/default-model", json={
                "provider_id": "default-provider", "model": "default-model",
            }, headers=self.admin_csrf)
            self.assertEqual(saved.status_code, 200, saved.get_data(as_text=True))
            updated = self.alice.patch(f"/api/chats/{chat}", json={
                "selected_provider": "chosen-provider", "selected_model": "chosen-model",
            }, headers=self.alice_csrf)
        self.assertEqual(updated.status_code, 200, updated.get_data(as_text=True))
        detail = self.alice.get(f"/api/chats/{chat}")
        self.assertEqual(detail.status_code, 200, detail.get_data(as_text=True))
        self.assertEqual(detail.json["selected_provider"], "chosen-provider")
        self.assertEqual(detail.json["selected_model"], "chosen-model")
        upstream = Mock(status_code=200, headers={"Content-Type": "text/event-stream"})
        upstream.__enter__ = Mock(return_value=upstream)
        upstream.__exit__ = Mock(return_value=False)
        upstream.iter_lines.return_value = ['data: {"type":"complete","data":"ok"}']
        with patch.object(appmod.requests, "post", return_value=upstream) as post:
            sent = self.alice.post(f"/api/chats/{chat}/send", json={"message": "Use selected model"},
                                   headers={**self.alice_csrf, "Idempotency-Key": "explicit-default-key-0001"},
                                   buffered=True)
        self.assertEqual(sent.status_code, 200, sent.get_data(as_text=True))
        payload = post.call_args.kwargs["json"]
        self.assertEqual(payload["selected_provider"], "chosen-provider")
        self.assertEqual(payload["selected_model"], "chosen-model")
        implicit = self.seed_chat("default-route")
        with patch.object(appmod.requests, "post", return_value=upstream) as post:
            result = self.alice.post(f"/api/chats/{implicit}/send", json={"message": "test"},
                                     headers=self.alice_csrf, buffered=True)
        self.assertEqual(result.status_code, 200)
        self.assertEqual(post.call_args.kwargs["json"]["selected_model"], "default-model")
        self.assertEqual(post.call_args.kwargs["json"]["selected_provider"], "default-provider")
        self.assertEqual(self.alice.get(f"/api/chats/{implicit}").json["selected_model"], "")

    def test_member_audit_redacts_password(self):
        secret = "test-only-password-1234"
        result = self.admin.post("/admin/users/1/password", data={"password":secret, "confirm_password":secret}, headers=self.admin_csrf)
        self.assertEqual(result.status_code, 302)
        self.admin.post("/admin/users/1/update", data={"username":"alice","is_active":"1","is_admin":"1"}, headers=self.admin_csrf)
        rows = self.admin.get("/api/admin/changes").json["items"]
        self.assertEqual(len(rows), 2)
        self.assertNotIn(secret, str(rows))
        self.assertIn("管理员", rows[0]["content"])

    def test_template_permission_is_not_platform_admin(self):
        with patch.object(appmod, "studio_session", return_value=True), patch.object(
                appmod, "studio_settings", {}, create=True), patch.object(
                appmod, "check_studio_session", return_value={"templates":1,"name":"test"}):
            self.assertEqual(self.alice.get("/api/admin/changes").status_code,403)
            self.assertEqual(self.alice.get("/api/admin/default-model").status_code,403)



if __name__ == "__main__":
    unittest.main(verbosity=2)
