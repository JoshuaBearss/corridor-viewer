"""Local development server for Corridor Viewer.

Serves the app folder on http://127.0.0.1:<port>/ with correct MIME types and HTTP Range
support (needed for seeking in videos). Optionally exposes a folder of sample data under
/samples/ so the app can be tested with ?model=/samples/... URLs.

Usage:  python dev/serve.py [--port 5173] [--samples "C:\\path\\to\\samples"]
"""
import argparse
import http.server
import os
import re
import sys
import urllib.parse

APP_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

MIME = {
    '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.html': 'text/html',
    '.json': 'application/json', '.wasm': 'application/wasm', '.mp4': 'video/mp4', '.webm': 'video/webm',
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml',
    '.xml': 'application/xml', '.obj': 'text/plain', '.mtl': 'text/plain', '.fbx': 'application/octet-stream',
    '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.cdproj': 'application/zip', '.zip': 'application/zip',
}


class Handler(http.server.SimpleHTTPRequestHandler):
    samples_dir = None

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=APP_ROOT, **kwargs)

    def guess_type(self, path):
        ext = os.path.splitext(path)[1].lower()
        return MIME.get(ext) or super().guess_type(path)

    def translate_path(self, path):
        p = urllib.parse.unquote(urllib.parse.urlparse(path).path)
        if p.startswith('/samples/') and self.samples_dir:
            base = os.path.normpath(self.samples_dir)
            full = os.path.normpath(os.path.join(base, p[len('/samples/'):]))
            if full != base and not full.startswith(base + os.sep):
                return os.path.join(APP_ROOT, '__forbidden__')
            return full
        return super().translate_path(path)

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Accept-Ranges', 'bytes')
        super().end_headers()

    def do_GET(self):
        rng = self.headers.get('Range')
        path = self.translate_path(self.path)
        if not rng or not os.path.isfile(path):
            return super().do_GET()
        m = re.match(r'bytes=(\d*)-(\d*)', rng)
        size = os.path.getsize(path)
        if not m:
            return super().do_GET()
        start = int(m.group(1)) if m.group(1) else None
        end = int(m.group(2)) if m.group(2) else None
        if start is None:
            start = max(0, size - (end or 0)); end = size - 1
        elif end is None or end >= size:
            end = size - 1
        if start >= size:
            self.send_response(416); self.send_header('Content-Range', f'bytes */{size}'); self.end_headers(); return
        length = end - start + 1
        self.send_response(206)
        self.send_header('Content-Type', self.guess_type(path))
        self.send_header('Content-Range', f'bytes {start}-{end}/{size}')
        self.send_header('Content-Length', str(length))
        self.end_headers()
        with open(path, 'rb') as f:
            f.seek(start)
            remaining = length
            try:
                while remaining > 0:
                    chunk = f.read(min(1 << 20, remaining))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)
            except (ConnectionResetError, BrokenPipeError):
                pass

    def do_PUT(self):
        """Dev/test only: save a generated file into <app>/out/<name> (e.g. an exported project)."""
        p = urllib.parse.unquote(urllib.parse.urlparse(self.path).path)
        name = os.path.basename(p)
        if not p.startswith('/__out/') or not re.fullmatch(r'[\w.\- ]{1,120}', name or ''):
            self.send_response(403); self.end_headers(); return
        length = int(self.headers.get('Content-Length') or 0)
        if length <= 0 or length > 1 << 30:
            self.send_response(400); self.end_headers(); return
        out_dir = os.path.join(APP_ROOT, 'out')
        os.makedirs(out_dir, exist_ok=True)
        with open(os.path.join(out_dir, name), 'wb') as f:
            remaining = length
            while remaining > 0:
                chunk = self.rfile.read(min(1 << 20, remaining))
                if not chunk:
                    break
                f.write(chunk)
                remaining -= len(chunk)
        self.send_response(201); self.end_headers()

    def log_message(self, fmt, *args):
        sys.stderr.write('%s %s\n' % (self.address_string(), fmt % args))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--port', type=int, default=5173)
    ap.add_argument('--samples', default=None)
    a = ap.parse_args()
    Handler.samples_dir = a.samples
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', a.port), Handler)
    print(f'Corridor Viewer dev server: http://127.0.0.1:{a.port}/  (samples: {a.samples or "none"})', flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == '__main__':
    main()
