"""Local API server:  python -m sentinel.dev"""
import os

os.environ.setdefault("SENTINEL_ENV", "dev")  # must be set before the app reads its config

from sentinel.app import app  # noqa: E402

if __name__ == "__main__":
    app.run(host="127.0.0.1", port=5000, debug=True, use_reloader=False)
