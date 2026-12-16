"""Studio OIDC login, explicit local linking, and portal session checks."""
from __future__ import annotations

import os
import secrets
import sqlite3
from datetime import datetime, timezone
from time import time
from urllib.parse import quote, urlsplit

import requests
from authlib.integrations.base_client import OAuthError
from flask import Blueprint, abort, current_app, redirect, render_template, request, session, url_for
from werkzeug.security import check_password_hash, generate_password_hash

BIND_WINDOW = 600
BIND_ATTEMPTS = 5
DUMMY_PASSWORD_HASH = generate_password_hash(secrets.token_urlsafe(32), method="scrypt")


def oidc_settings(environ=os.environ):
    portal_url = environ.get("STUDIO_PORTAL_URL", "").rstrip("/")
    service_url = (environ.get("STUDIO_INTERNAL_URL") or portal_url).rstrip("/")
    parsed = urlsplit(service_url)
    if service_url and (
        not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment
        or (parsed.scheme != "https" and (parsed.scheme != "http" or parsed.hostname not in ("localhost", "127.0.0.1", "::1")))
    ):
        raise RuntimeError("Studio internal URL must use HTTPS or loopback HTTP")
    return {
        "issuer": environ.get("STUDIO_OIDC_ISSUER", "").rstrip("/"),
        "client_id": environ.get("STUDIO_OIDC_CLIENT_ID", ""),
        "client_secret": environ.get("STUDIO_OIDC_CLIENT_SECRET", ""),
        "callback_url": environ.get("STUDIO_OIDC_CALLBACK_URL", ""),
        "portal_url": portal_url,
        "service_url": service_url,
        "service_token": environ.get("STUDIO_SERVICE_TOKEN", ""),
    }


def create_studio_links_table(conn):
    conn.execute("""CREATE TABLE IF NOT EXISTS studio_links (
        issuer TEXT NOT NULL,
        subject TEXT NOT NULL,
        local_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (issuer, subject)
    )""")
    conn.execute("""CREATE TABLE IF NOT EXISTS studio_bind_attempts (
        key TEXT PRIMARY KEY,
        attempts INTEGER NOT NULL,
        expires INTEGER NOT NULL
    )""")


def link_subject(conn, issuer, subject, local_id):
    """Prebind a verified public OIDC subject to a pre-existing local ID."""
    issuer, subject = str(issuer or "").rstrip("/"), str(subject or "")
    if not issuer or not subject or not isinstance(local_id, int) or local_id <= 0:
        raise ValueError("issuer, subject and positive local_id are required")
    conn.execute("INSERT INTO studio_links(issuer,subject,local_id) VALUES(?,?,?)",
                 (issuer, subject, local_id))


def _safe_next(value):
    """Allow only same-origin relative paths, never scheme/netloc redirects."""
    if not isinstance(value, str) or not value.startswith("/") or value.startswith("//"):
        return "/"
    parsed = urlsplit(value)
    if parsed.scheme or parsed.netloc or "\\" in value or any(ord(c) < 32 for c in value):
        return "/"
    if parsed.path in ("/studio/login", "/studio/callback", "/studio/bind", "/login"):
        return "/"
    return value


def _portal_authorization(subject, settings):
    portal_url = settings.get("service_url") or settings.get("portal_url", "")
    token = settings.get("service_token", "")
    if not portal_url or not token:
        return None
    try:
        response = requests.get(
            f"{portal_url}/internal/chat-access/{quote(subject, safe='')}",
            headers={"Authorization": f"Bearer {token}", "Accept": "application/json"},
            timeout=5,
            allow_redirects=False,
        )
        if response.status_code != 200:
            return None
        data = response.json()
        if not isinstance(data, dict) or not all(
            data.get(key) in (True, 1) for key in ("active", "chat")
        ):
            return None
        if type(data.get("session_version")) is not int or not isinstance(data.get("name"), str):
            return None
        return data
    except (requests.RequestException, ValueError):
        return None


def check_studio_session(conn, settings=None):
    """Return fresh portal authorization for this mapped, active session or None.

    The host may call this from its request guard. It validates local ID,
    issuer+subject mapping, active state and session_version before consulting
    the portal on every protected request.
    """
    cfg = settings or oidc_settings()
    uid, subject = session.get("uid"), session.get("studio_subject")
    issuer = session.get("studio_issuer", "").rstrip("/")
    version = session.get("session_version")
    if not uid or not subject or not issuer or issuer != cfg.get("issuer", "").rstrip("/"):
        return None
    row = conn.execute(
        "SELECT u.id,u.is_active,u.session_version FROM studio_links l "
        "JOIN users u ON u.id=l.local_id WHERE l.issuer=? AND l.subject=? AND l.local_id=?",
        (issuer, subject, uid),
    ).fetchone()
    if not row or not row["is_active"] or row["session_version"] != version:
        return None
    authorization = _portal_authorization(subject, cfg)
    if not authorization or authorization["session_version"] != session.get("studio_access_version"):
        return None
    return authorization


def create_studio_blueprint(db_getter, settings=None, *, linked_only=False):
    cfg = settings or oidc_settings()
    bp = Blueprint("studio_auth", __name__)

    def finish_login(issuer, subject, local_id, version, authorization, destination):
        session.clear()
        session.update(uid=local_id, session_version=version, studio_issuer=issuer,
                       studio_subject=subject, studio_access_version=authorization["session_version"])
        session.permanent = True
        return redirect(destination, code=303 if request.method == "POST" else 302)

    def oauth_client():
        required = ("issuer", "client_id", "client_secret", "callback_url")
        if any(not cfg.get(key) for key in required):
            abort(503)
        try:
            from authlib.integrations.flask_client import OAuth
        except ImportError:
            current_app.logger.exception("Authlib is required for Studio OIDC")
            abort(503)
        oauth = current_app.extensions.get("studio_oidc_oauth")
        if oauth is None:
            oauth = OAuth(current_app)
            oauth.register(
                name="studio",
                client_id=cfg["client_id"],
                client_secret=cfg["client_secret"],
                server_metadata_url=cfg["issuer"] + "/.well-known/openid-configuration",
                client_kwargs={"scope": "openid profile", "code_challenge_method": "S256", "timeout": 5},
            )
            current_app.extensions["studio_oidc_oauth"] = oauth
        return oauth.create_client("studio")

    def return_path(value):
        near = _safe_next(value)
        prefix = request.script_root
        if prefix and not near.startswith(prefix + "/"):
            return url_for("index")
        if prefix and urlsplit(near).path.removeprefix(prefix) in ("/login", "/studio/login", "/studio/callback", "/studio/bind"):
            return url_for("index")
        return near

    @bp.get("/studio/login")
    def studio_login():
        session.pop("studio_binding", None)
        session["studio_next"] = return_path(request.args.get("next"))
        try:
            return oauth_client().authorize_redirect(cfg["callback_url"])
        except (OAuthError, requests.RequestException):
            return render_template("studio_login.html", error="登录服务暂时不可用，请稍后重试。",
                                   next_path=session["studio_next"]), 503

    @bp.get("/studio/callback")
    def studio_callback():
        try:
            token = oauth_client().authorize_access_token()
        except (OAuthError, requests.RequestException, ValueError):
            if session.get("studio_subject"):
                return redirect(url_for("index"))
            return render_template("studio_login.html", error="登录已过期，请重新登录。",
                                   next_path=session.get("studio_next")), 400
        # Authlib validates signature, issuer, audience, nonce and time claims
        # in authorize_access_token and attaches verified ID-token claims.
        claims = token.get("userinfo")
        if not token.get("id_token") or not hasattr(claims, "get"):
            abort(401)
        issuer = str(claims.get("iss", "")).rstrip("/")
        subject = claims.get("sub")
        if issuer != cfg["issuer"].rstrip("/") or not isinstance(subject, str) or not subject:
            abort(401)
        authorization = _portal_authorization(subject, cfg)
        if not authorization:
            return render_template("studio_login.html", error="聊天访问未开通，或工作室暂时无法确认权限。"), 403

        conn = db_getter()
        try:
            with conn:
                conn.execute("BEGIN IMMEDIATE")
                row = conn.execute(
                    "SELECT u.id,u.session_version,u.is_active FROM studio_links l "
                    "JOIN users u ON u.id=l.local_id WHERE l.issuer=? AND l.subject=?",
                    (issuer, subject),
                ).fetchone()
                if row:
                    if not row["is_active"]:
                        abort(403)
                    local_id, version = row["id"], row["session_version"]
                elif not linked_only and authorization.get("provision_new") in (True, 1):
                    stamp = datetime.now(timezone.utc).isoformat()
                    local_id = conn.execute(
                        "INSERT INTO users(username,real_name,password_hash,created_at) VALUES(?,?,?,?)",
                        ("studio_" + secrets.token_hex(16), authorization["name"], "!", stamp),
                    ).lastrowid
                    link_subject(conn, issuer, subject, local_id)
                    version = 1
                elif linked_only:
                    destination = return_path(session.get("studio_next"))
                    session.clear()
                    session["studio_binding"] = {
                        "subject": subject, "next": destination,
                        "expires": int(time()) + BIND_WINDOW, "access_version": authorization["session_version"],
                    }
                    return redirect(url_for("studio_auth.studio_bind"))
                else:
                    return render_template("studio_login.html", error="原聊天账号尚待绑定，请联系工作室。"), 403
        except sqlite3.Error:
            current_app.logger.warning("Studio account mapping failed")
            abort(503)

        destination = return_path(session.get("studio_next"))
        return finish_login(issuer, subject, local_id, version, authorization, destination)

    @bp.route("/studio/bind", methods=["GET", "POST"])
    def studio_bind():
        pending = session.get("studio_binding")
        now = int(time())
        if not linked_only or not pending or pending["expires"] <= now:
            session.pop("studio_binding", None)
            return redirect(url_for("login"), code=303)
        if request.method == "GET":
            return render_template("studio_bind.html")

        subject = pending["subject"]
        issuer = cfg["issuer"]
        authorization = _portal_authorization(subject, cfg)
        if not authorization or authorization["session_version"] != pending["access_version"]:
            session.pop("studio_binding", None)
            return render_template("studio_login.html", error="聊天授权已失效，请重新登录。"), 403

        username = request.form.get("username", "").strip()
        password = request.form.get("password", "")
        if not username or len(username) > 64 or not password or len(password) > 1024:
            return render_template("studio_bind.html", error="请检查原 Chat 账号和密码。"), 400

        conn = db_getter()
        keys = ("subject:" + subject, "account:" + username.lower())
        with conn:
            conn.execute("BEGIN IMMEDIATE")
            conn.execute("DELETE FROM studio_bind_attempts WHERE expires<=?", (now,))
            if conn.execute(
                "SELECT 1 FROM studio_bind_attempts WHERE key IN (?,?) AND attempts>=?", (*keys, BIND_ATTEMPTS)
            ).fetchone():
                return render_template("studio_bind.html", error="尝试次数过多，请稍后再试。"), 429
            conn.executemany("""
                INSERT INTO studio_bind_attempts(key,attempts,expires) VALUES(?,1,?)
                ON CONFLICT(key) DO UPDATE SET attempts=attempts+1
            """, [(key, now + BIND_WINDOW) for key in keys])

        row = conn.execute(
            "SELECT id,is_active,password_hash,session_version FROM users WHERE username=? COLLATE NOCASE",
            (username,),
        ).fetchone()
        valid = check_password_hash(row["password_hash"] if row else DUMMY_PASSWORD_HASH, password)
        if not row or not valid or not row["is_active"]:
            return render_template("studio_bind.html", error="原 Chat 账号或密码有误，或账号已停用。"), 403

        try:
            with conn:
                conn.execute("BEGIN IMMEDIATE")
                current = conn.execute(
                    "SELECT 1 FROM users WHERE id=? AND is_active=1 AND password_hash=? AND session_version=?",
                    (row["id"], row["password_hash"], row["session_version"]),
                ).fetchone()
                if not current:
                    return render_template("studio_bind.html", error="账号状态已变化，请重试。"), 409
                link_subject(conn, issuer, subject, row["id"])
                conn.execute("DELETE FROM studio_bind_attempts WHERE key IN (?,?)", keys)
        except sqlite3.IntegrityError:
            return render_template("studio_bind.html", error="这个工作室或 Chat 账号已有绑定，请从登录页重新进入。"), 409

        return finish_login(issuer, subject, row["id"], row["session_version"], authorization, pending["next"])

    return bp
