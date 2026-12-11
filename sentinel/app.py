"""Flask application factory. Runs on Vercel (api/index.py) and locally (sentinel/dev.py).

Protect your own routes with the `auth_required` decorator (see README) and register them on the
app returned by create_app().
"""
from __future__ import annotations

from flask import Flask, abort, jsonify, request, send_from_directory
from werkzeug.exceptions import HTTPException

from . import config
from .routes_auth import bp as auth_bp
from .security import apply_headers, err, same_origin_request

# The built-in page is plain files served from our own origin. No inline scripts or styles are allowed.
PAGE_CSP = (
    "default-src 'none'; "
    "script-src 'self'; "
    "style-src 'self'; "
    "font-src 'self'; "
    "connect-src 'self'; "
    "img-src 'self' data:; "
    "media-src 'self'; "
    "base-uri 'none'; "
    "form-action 'self'; "
    "frame-ancestors 'none'"
)


def create_app() -> Flask:
    app = Flask(__name__, static_folder=None)
    app.config["MAX_CONTENT_LENGTH"] = config.MAX_BODY

    @app.before_request
    def gate():
        # The page itself stays reachable when settings are missing, so it can explain what to fix.
        if config.PROBLEMS and request.path.startswith("/api/") and request.path != "/api/health":
            return err("Sentinel is not configured yet.", 503)
        if request.method not in ("GET", "HEAD", "OPTIONS") and not same_origin_request():
            return err("Request refused.", 403)
        if (request.method in ("POST", "PUT", "PATCH") and request.path.startswith("/api/")
                and not request.files and request.content_type
                and not request.content_type.startswith(("application/json", "multipart/form-data"))):
            return err("Unsupported content type.", 415)
        return None

    @app.after_request
    def headers(resp):
        return apply_headers(resp)

    @app.errorhandler(Exception)
    def on_error(e):
        if isinstance(e, HTTPException):
            code = e.code or 500
            msg = {404: "Not found.", 413: "That request is too large.", 405: "Method not allowed."}.get(
                code, "Request refused.")
            return err(msg, code)
        app.logger.exception("unhandled error")
        return err("Something went wrong. Try again shortly.", 500)

    @app.get("/api/health")
    def health():
        body = {"status": "ok", "configured": not config.PROBLEMS}
        if config.DEV and config.PROBLEMS:
            body["problems"] = config.PROBLEMS  # detail is for local development only
        return jsonify(body)

    @app.get("/")
    def home():
        if not config.UI:
            abort(404)
        resp = send_from_directory(config.WEB_DIR, "index.html", max_age=0)
        resp.headers["Content-Security-Policy"] = PAGE_CSP
        return resp

    @app.get("/assets/<path:name>")
    def assets(name):
        if not config.UI:
            abort(404)

        return send_from_directory(
            config.WEB_DIR / "assets",
            name,
            max_age=0
        )

    app.register_blueprint(auth_bp)
    return app


app = create_app()
