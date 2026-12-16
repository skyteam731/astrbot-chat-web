# astrbot-chat-web

Website for chatting via AstrBot API with multiple users.

Assistant messages render Markdown and LaTeX using the pinned browser libraries under `static/vendor/`. Their license files are included beside each package.

See [CHANGELOG.md](CHANGELOG.md) for release notes.

## Workspace

Project space is currently disabled; existing data and conversations are preserved. Administrators maintain public prompt templates through `/admin/templates`; signed-in users can use them or save private copies. Personal templates remain private. Each saved assistant response offers a template picker for follow-up drafts. Bookmarks keep answer snapshots and notes even when a source conversation is deleted. All resources are scoped to the signed-in account.

Choose **查找消息** in the sidebar or press **⌘ K** or **Ctrl K** to search message text. Filter by sender and choose the current conversation, unarchived chats or archived chats. The dialog searches saved text only. It does not read attachment bodies. **再次编辑** appends the visible text of a question to the current draft without resending files or changing history.

The app uses Flask, SQLite and browser JavaScript. `chat_history.py` owns conversation metadata, list pagination, draft reads, message windows and search for both Chat entry points. `workspace.py` owns bookmarks and templates. Existing databases migrate automatically at startup. Back up the database and code before upgrading.

- `POST /api/messages/search` requires a signed-in session and CSRF header. Supply JSON with `q` (1–120 characters), optional `archived` (0 or 1), `chat_id`, `role` (`user` or `assistant`), `limit` (1–50, default 20) and `before` (exclusive message ID). Results contain plain text snippets and a `next_cursor`. Matching uses literal substrings with SQLite ASCII case folding.
- `GET /api/chats/<id>/messages?limit=50&around=<message_id>` includes the target and up to ten following messages. Paged results include `previous_id`, the ID immediately preceding the window, so adjoining windows can be joined without showing an empty gap. The original unpaged API is unchanged.

## Checks

Install `requirements.txt`, then run `python -m unittest discover -s tests -v`. Checks use temporary databases and mocked upstream responses; they do not contact production.

For deployment, include all top-level Python modules (including `chat_history.py`, `attachment_text.py` and `ocr_client.py`), `requirements.txt`, `templates/` and `static/` from the same revision. The `deploy/keycloak/build-theme.sh` helper builds the shared Insetext login theme assets for Keycloak.

Keep secrets in environment variables, and keep the production database and virtual environment outside source control. Before upgrading an existing installation, back up its database and application directory.

The optional same-origin workspace uses `INSETEXT_WORKSPACE=1` with Studio OIDC and a separate `WORKSPACE_SERVICE_TOKEN`. This mode requires the separate Studio portal and its internal file and access APIs, which are not bundled in this repository. The standalone app continues to support the original paths when the workspace is disabled.


## Optional OCR

The web app requests OCR through a local Unix socket. The example systemd units and worker in `deploy/ocr/` use `/run/insetext-ocr.sock` and `/opt/insetext-ocr/worker.py`. Match the socket owner to the web service account and keep its permissions at 0600. The worker needs Python 3, Tesseract with simplified Chinese and English data, and Poppler utilities. Enable the socket only after provisioning the worker. Missing OCR support does not prevent ordinary chats or plain text previews.

Review recognized text before sending it. The OCR worker accepts one PNG, JPEG or PDF of up to 10 MiB and limits PDFs to five pages.
