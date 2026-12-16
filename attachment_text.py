"""Bounded, owner-authorized text reads for Chat attachments."""
import hashlib
import re
from contextlib import closing
from time import monotonic

import requests

from studio_workspace import MAX_CONTEXT_BYTES, WorkspaceError

MAX_SOURCE = 1024 * 1024
MAX_TEXT = 32 * 1024
TEXT_FILE = re.compile(r"\.(?:md|txt|csv|json)\Z", re.I)


def fetch_file(base, key, attachment_id, timeout=(5, 30)):
    return requests.get(
        f"{base}/api/v1/file", params={"attachment_id": attachment_id},
        headers={"Authorization": f"Bearer {key}"}, timeout=timeout,
        stream=True, allow_redirects=False,
    )


def read_text(item, spec, base, key, deadline):
    # Caller resolves ID, name and kind from the authenticated owner's row.
    name = re.sub(r"\s+", " ", item["filename"])[:255]

    def fail(reason, status=400):
        raise WorkspaceError(f"{name}：{reason}", status)

    if item["kind"] != "file" or not TEXT_FILE.search(name):
        fail("仅支持 MD、TXT、CSV 和 JSON 文本。", 415)
    if not isinstance(spec, dict) or spec.get("mode") not in ("full", "lines"):
        fail("请重新选择阅读范围。")
    digest = spec.get("sha256")
    if not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest):
        fail("请重新上传文件。")
    fields = {"mode", "sha256"}
    if spec["mode"] == "lines":
        fields.update(("from_line", "to_line"))
        start, end = spec.get("from_line"), spec.get("to_line")
        if type(start) is not int or type(end) is not int or not 1 <= start <= end:
            fail("行号范围无效。")
    if set(spec) != fields:
        fail("阅读参数无效。")
    raw = bytearray()
    try:
        if monotonic() >= deadline:
            fail("读取超时，请重试。", 504)
        with closing(fetch_file(base, key, item["id"], (3, 6))) as response:
            if response.status_code == 404:
                fail("附件已失效，请重新上传。", 409)
            if response.status_code != 200:
                fail("暂时无法读取，请重试。", 502)
            for chunk in response.iter_content(chunk_size=65536):
                if monotonic() >= deadline:
                    fail("读取超时，请重试。", 504)
                if len(raw) + len(chunk) > MAX_SOURCE:
                    fail("文件超过 1 MiB，请先拆分。", 413)
                raw.extend(chunk)
    except requests.RequestException:
        fail("文件读取失败，请重试。", 502)
    if hashlib.sha256(raw).hexdigest() != digest:
        fail("文件已变化，请重新上传确认。", 409)
    try:
        text = raw.decode("utf-8-sig").replace("\r\n", "\n").replace("\r", "\n")
    except UnicodeDecodeError:
        fail("请另存为 UTF-8 文本。", 415)
    if re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", text):
        fail("检测到二进制内容，请换用纯文本。", 415)
    if spec["mode"] == "lines":
        lines = text.split("\n")
        if end > len(lines):
            fail("行号超出文件范围。")
        text = "\n".join(lines[start - 1:end])
        name += f" · 第 {start}–{end} 行"
    if not text.strip():
        fail("未读到有效文字。")
    size = len(text.encode())
    if size > MAX_TEXT:
        fail("正文超过 32 KiB，请选择较短的范围。", 413)
    return f"【附加资料：{name}】\n{text}", size


def resolve_texts(attachments, requests_list, base, key, total):
    blocks = []
    deadline = monotonic() + 18
    for item, requested in zip(attachments, requests_list):
        if "read" not in requested:
            continue
        spec = requested["read"]
        block, size = read_text(item, spec, base, key, deadline)
        total += size
        if total > MAX_CONTEXT_BYTES:
            raise WorkspaceError("附件和工作室引用正文合计不能超过 64 KiB，请缩小范围。", 413)
        item["read"] = spec
        blocks.append(block)
    return blocks
