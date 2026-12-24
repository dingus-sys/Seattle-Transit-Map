#!/usr/bin/env python3
"""Serves a folder for the browser tests:  python3 tools/serve.py site 8765

Python's own `http.server` lets 5 connections wait. The page asks for more at once, so on a busy computer some are
refused, app.js among them, and a test waits for a page that never starts (Dec 24: five tests failed that way)."""
import functools
import http.server
import sys


class Server(http.server.ThreadingHTTPServer):
    request_queue_size = 256


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


if __name__ == "__main__":
    folder, port = sys.argv[1], int(sys.argv[2])
    Server(("127.0.0.1", port), functools.partial(Quiet, directory=folder)).serve_forever()
