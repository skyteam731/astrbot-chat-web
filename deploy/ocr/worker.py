"""Single-use systemd socket worker. Receives bytes only, never filenames or credentials."""
import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path


def run(*args):
    return subprocess.run(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, check=True, timeout=15).stdout


def recognize(path):
    text = run('/usr/bin/tesseract', str(path), 'stdout', '-l', 'chi_sim+eng',
               '--psm', '3', '--dpi', '220').decode().strip()
    return text.replace('\f', '\n')


def extract(raw, root):
    if not raw or len(raw) > 10 * 1024 * 1024:
        raise ValueError('文件为空或超过 10 MiB。')
    source = root / 'source'
    source.write_bytes(raw)
    if not raw.startswith(b'%PDF-'):
        return recognize(source)
    info = run('/usr/bin/pdfinfo', str(source))
    pages = int(re.search(rb'(?m)^Pages:\s+(\d+)', info)[1])
    if not 1 <= pages <= 5:
        raise ValueError('一次最多识别 5 页，请先拆分 PDF。')
    results = []
    for i in range(1, pages + 1):
        page = str(i)
        prefix = root / 'scan'
        run('/usr/bin/pdftoppm', '-f', page, '-l', page, '-singlefile', '-scale-to', '2000',
            '-gray', str(source), str(prefix))
        result = recognize(prefix.with_suffix('.pgm'))
        results.append(result)
    if not any(results):
        return ''
    return '\n\n'.join(f'第 {i} 页\n{t or "（未识别到文字）"}' for i,t in enumerate(results, 1))


if __name__ == '__main__':
    try:
        with tempfile.TemporaryDirectory() as folder:
            text = extract(sys.stdin.buffer.read(10 * 1024 * 1024 + 1), Path(folder))
        if not text:
            raise ValueError('未识别到文字，请换用更清晰的图片。')
        if len(text.encode()) > 256 * 1024:
            raise ValueError('识别文字过多，请拆分文件。')
        reply = {'text': text}
    except ValueError as error:
        reply = {'error': str(error)}
    except Exception:
        reply = {'error': '识别失败，请检查文件是否损坏、加密或尺寸过大。'}
    print(json.dumps(reply, ensure_ascii=False))
