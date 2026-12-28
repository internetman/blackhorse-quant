"""Serverless entry point for the public bank swing closing series."""
import json
import sys
from http.server import BaseHTTPRequestHandler
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from bank_feed import get_data


class handler(BaseHTTPRequestHandler):
    def do_GET(self):
        try:
            body = json.dumps(get_data(), ensure_ascii=False, allow_nan=False,
                              separators=(',', ':')).encode('utf-8')
            status = 200
        except (OSError, ValueError, KeyError, IndexError, TypeError):
            body = b'{"error":"No verified bank closing data"}'
            status = 503
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)
