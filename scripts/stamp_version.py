#!/usr/bin/env python3
"""Write assets/version.json (shown in the footer). Run during deploy."""
import datetime, json, pathlib, subprocess

root = pathlib.Path(__file__).resolve().parent.parent
commit = subprocess.check_output(["git", "rev-parse", "--short", "HEAD"], cwd=root, text=True).strip()
built = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d")
(root / "assets" / "version.json").write_text(json.dumps({"commit": commit, "built": built}))
print(commit, built)
