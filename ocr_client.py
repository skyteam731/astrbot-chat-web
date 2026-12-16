"""One local, resource-limited OCR job per request."""
import json
import socket

from studio_workspace import WorkspaceError

LIMIT = 10 * 1024 * 1024


def recognize(raw):
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as sock:
            sock.settimeout(52)
            sock.connect('/run/insetext-ocr.sock')
            sock.sendall(raw)
            sock.shutdown(socket.SHUT_WR)
            with sock.makefile('rb') as stream:
                result = json.loads(stream.read(512 * 1024))
    except (OSError, ValueError):
        raise WorkspaceError('识别服务繁忙或超时，请稍后重试或拆分文件。', 503)
    if not result.get('text'):
        raise WorkspaceError(result.get('error', '未识别到文字。'), 422)
    return result['text']
