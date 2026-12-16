"""Idempotent send receipts and observable terminal outcomes for Chat."""

from contextlib import closing
import hashlib
import json
import re
import sqlite3

from flask import Response, jsonify


SCHEMA = """
CREATE TABLE IF NOT EXISTS send_runs (
    chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    client_key TEXT NOT NULL,
    digest TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'running',
    user_message_id INTEGER,
    assistant_message_id INTEGER,
    requested_provider TEXT NOT NULL,
    requested_model TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY(chat_id, client_key)
);
CREATE INDEX IF NOT EXISTS idx_send_runs_assistant ON send_runs(assistant_message_id);
CREATE INDEX IF NOT EXISTS idx_send_runs_active ON send_runs(chat_id,state,created_at);
"""
KEY = re.compile(r"[A-Za-z0-9_-]{16,96}")
SSE_HEADERS = {"Cache-Control": "no-cache", "X-Accel-Buffering": "no"}


def fingerprint(message, attachments, references):
    body = json.dumps([message, attachments, references], ensure_ascii=False,
                      separators=(",", ":"), sort_keys=True)
    return hashlib.sha256(body.encode()).hexdigest()


def frame(data):
    return "data: " + json.dumps(data, ensure_ascii=False) + "\n\n"


def existing(conn, chat_id, key, digest):
    if not key:
        return None
    row = conn.execute(
        "SELECT *,created_at < datetime('now','-5 minutes') AS expired FROM send_runs WHERE chat_id=? AND client_key=?",
        (chat_id, key)
    ).fetchone()
    if row is None:
        return None
    if digest != row["digest"]:
        return jsonify(error="此重试编号与原消息不一致。", code="idempotency_conflict"), 409
    if row["state"] != "completed":
        running = row["state"] == "running" and not row["expired"]
        return jsonify(error="上一条请求仍在处理。" if running else "上一条请求未完成，请确认历史后重新发送。",
                       code="run_pending" if running else "run_ended"), 409
    answer = conn.execute("SELECT content FROM messages WHERE id=? AND chat_id=?",
                          (row["assistant_message_id"], chat_id)).fetchone()
    if row["assistant_message_id"] is not None and not answer:
        return jsonify(error="已完成的回答不再可用。", code="run_ended"), 409
    return Response(frame({"final": answer["content"] if answer else ""}) + frame({
        "done": True, "replayed": True, "user_message_id": row["user_message_id"],
        "assistant_message_id": row["assistant_message_id"],
    }), mimetype="text/event-stream", headers=SSE_HEADERS)


def complete(conn, chat_id, key, assistant_message_id):
    if key:
        conn.execute(
            "UPDATE send_runs SET state='completed',assistant_message_id=? WHERE chat_id=? AND client_key=?",
            (assistant_message_id, chat_id, key),
        )


def terminate(db_path, chat_id, key, state):
    if key:
        with closing(sqlite3.connect(db_path, timeout=5)) as conn, conn:
            conn.execute(
                "UPDATE send_runs SET state=? WHERE chat_id=? AND client_key=? AND state='running'",
                (state, chat_id, key),
            )
