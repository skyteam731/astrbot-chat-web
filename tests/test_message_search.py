"""Message search uses the same isolated accounts as the chat history tests."""
import sqlite3
import unittest

import test_workspace as workspace

appmod = workspace.appmod


class MessageSearchTests(unittest.TestCase):
    client = workspace.WorkspaceApiTests.client
    tearDown = workspace.WorkspaceApiTests.tearDown

    def setUp(self):
        workspace.WorkspaceApiTests.setUp(self)
        with sqlite3.connect(appmod.DB_PATH) as db:
            db.executemany(
                "INSERT INTO chats(id,user_id,title,archived,created_at,updated_at) VALUES(?,?,?,?,?,?)",
                [("a", 1, "Alice", 0, "2026", "2026"),
                 ("archive", 1, "Archived", 1, "2026", "2026"),
                 ("b", 2, "Bob", 0, "2026", "2026")],
            )
            db.executemany(
                "INSERT INTO messages(chat_id,role,content,created_at) VALUES(?,?,?,?)",
                [("a", "user", "Hello 100%_\\ literal", "2026"),
                 ("a", "assistant", "Hello plain", "2026"),
                 ("archive", "user", "Hello archived", "2026"),
                 ("b", "user", "Hello secret", "2026"),
                 ("a", "user", "x" * 500 + "Needle" + "y" * 500, "2026")],
            )

    def request(self, params):
        return self.alice.post("/api/messages/search", json=params, headers=self.alice_csrf)

    def test_request_protection(self):
        self.assertEqual(self.alice.post("/api/messages/search", json={"q": "hello"}).status_code, 400)
        self.assertEqual(self.alice.get("/api/messages/search?q=hello").status_code, 405)
        self.assertTrue(self.request({"q": "hello"}).cache_control.no_store)
        with self.alice.session_transaction() as session:
            session.pop("uid")
        self.assertEqual(self.request({"q": "hello"}).status_code, 401)

    def search(self, **params):
        response = self.request(params)
        self.assertEqual(response.status_code, 200, response.get_data(as_text=True))
        return response.json

    def test_scope_and_filters(self):
        self.assertEqual([r["id"] for r in self.search(q="HELLO")["items"]], [2, 1])
        self.assertEqual([r["id"] for r in self.search(q="hello", archived=1)["items"]], [3])
        self.assertEqual([r["id"] for r in self.search(q="hello", role="user", chat_id="a")["items"]], [1])
        self.assertEqual(self.search(q="hello", chat_id="b")["items"], [])

    def test_literal_wildcards(self):
        for query in ("%", "_", "\\", "100%_\\"):
            with self.subTest(query=query):
                self.assertEqual([r["id"] for r in self.search(q=query)["items"]], [1])

    def test_pagination(self):
        first = self.search(q="hello", limit=1)
        self.assertEqual([r["id"] for r in first["items"]], [2])
        self.assertIsInstance(first["next_cursor"], int)
        second = self.search(q="hello", limit=1, before=first["next_cursor"])
        self.assertEqual([r["id"] for r in second["items"]], [1])
        self.assertIsNone(second["next_cursor"])

    def test_snippet_and_fields(self):
        item = self.search(q="needle")["items"][0]
        self.assertEqual(set(item), {"id", "chat_id", "title", "role", "created_at", "snippet"})
        self.assertIn("needle", item["snippet"].lower())
        self.assertLessEqual(len(item["snippet"]), 192)

    def test_invalid_parameters(self):
        for params in ({}, {"q": ""}, {"q": " "}, {"q": "x" * 121}, {"q": "\ud800"},
                       {"q": "x", "archived": 2}, {"q": "x", "role": "system"},
                       {"q": "x", "limit": "0"}, {"q": "x", "limit": "abc"},
                       {"q": "x", "limit": 51}, {"q": "x", "before": 0},
                       {"q": "x", "before": 2**63}, {"q": "x", "limit": True}, {"q": "x", "before": "abc"}):
            with self.subTest(params=params):
                self.assertEqual(self.request(params).status_code, 400)

    def test_jump_includes_following_answer_and_checks_chat(self):
        url = "/api/chats/a/messages?limit=2&around="
        page = self.alice.get(url + "1").json
        self.assertEqual([row["id"] for row in page["messages"]], [1, 2])
        self.assertIsNone(page["previous_id"])
        self.assertEqual(self.alice.get(url + "2").json["previous_id"], 1)
        self.assertEqual(self.alice.get(url + "4").status_code, 404)
        self.assertEqual(self.bob.get(url + "1").status_code, 404)
        for value in ("0", "-1", "foo", "1&before=5", str(2**63)):
            self.assertEqual(self.alice.get(url + value).status_code, 400)

    def test_window_bounds_and_nearby_overlap(self):
        with sqlite3.connect(appmod.DB_PATH) as db:
            db.executemany("INSERT INTO messages(chat_id,role,content,created_at) VALUES('a','user','many','2026')",
                           [()] * 120)
        history = "/api/chats/a/messages?limit=50"
        latest = self.alice.get(history).json
        self.assertEqual(latest["previous_id"], 75)
        for target in (50, 65, 70):
            window = self.alice.get(history + f"&around={target}").json
            self.assertEqual(len(window["messages"]), 50)
            self.assertEqual(window["messages"][-1]["id"], target + 10)
            self.assertEqual(latest["previous_id"] > window["messages"][-1]["id"], target < 65)

    def test_limit_cap(self):
        with sqlite3.connect(appmod.DB_PATH) as db:
            db.executemany("INSERT INTO messages(chat_id,role,content,created_at) VALUES('a','user','many','2026')",
                           [()] * 55)
        self.assertEqual(len(self.search(q="many")["items"]), 20)
        self.assertEqual(len(self.search(q="many", limit=50)["items"]), 50)


if __name__ == "__main__":
    unittest.main()
