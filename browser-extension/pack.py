"""Builds the package for the extension stores: python browser-extension/pack.py [folder]

Only what the browser needs goes in; tests and documents stay out.
"""
import json
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PARTS = ["manifest.json", "background.js", "panel.html", "panel.js", "panel-accounts.js", "panel-cloud.js", "popup.html", "popup.js", "style.css", "_locales", "icons", "src"]


def files():
    for part in PARTS:
        path = ROOT / part
        yield from sorted(item for item in path.rglob("*") if item.is_file()) if path.is_dir() else [path]


def main() -> None:
    version = json.loads((ROOT / "manifest.json").read_text(encoding="utf-8"))["version"]
    target = Path(sys.argv[1] if len(sys.argv) > 1 else ".") / f"journal-status-extension-{version}.zip"
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as package:
        for path in files():
            package.write(path, path.relative_to(ROOT).as_posix())
    print(target.resolve())


if __name__ == "__main__":
    main()
