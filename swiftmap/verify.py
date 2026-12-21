"""
python -m swiftmap.verify -- check that this copy of swiftmap has its built assets.

swiftmap is Python plus three directories of built, non-Python files: the widget
bundle (static/), the Streamlit component (streamlit/frontend/), and the agent skills
(skills/). A wheel from PyPI or `npm run wheel` carries all of them. A copy that is
re-packaged -- vendored under another name, or rebuilt into a network's own wheel --
keeps them only if its own pyproject.toml lists them as package data. When it
doesn't, a copy without streamlit/frontend/ imports and then st_swiftmap renders
blank; a copy without static/ can't import at all, because Map loads the widget
bundle when its class is defined.

Everything here is relative to this file and uses only the standard library, so it
checks whichever copy runs it, and runs by path when the package won't import:

    python -m swiftmap.verify                          # this install
    python -m swiftmap_vendor.verify                   # a vendored copy, under its own name
    python /path/to/site-packages/swiftmap_vendor/verify.py   # one that won't import

It exits 1 and prints the package-data block the re-packaging needs when anything is
missing. Run it against the installed result, not the source tree you built from:
the tree always has the files; the question is whether the wheel kept them.
"""
from __future__ import annotations

import sys
from pathlib import Path
from typing import List

ROOT = Path(__file__).resolve().parent

# Files the runtime opens by name. Relative to the package directory.
REQUIRED_ASSETS = (
    "static/widget.js",
    "static/widget.css",
    "streamlit/frontend/index.html",
    "streamlit/frontend/app.js",
    "streamlit/frontend/app.css",
    "streamlit/bridge/index.html",
    "skills/agents.json",
)

# The package-data globs that carry them; the same as swiftmap's own pyproject.toml.
PACKAGE_DATA = ("static/*", "streamlit/frontend/*", "streamlit/bridge/*", "skills/**/*")


def missing_assets(root: Path = ROOT) -> List[str]:
    """The required built files absent (or empty) under `root`; [] when complete."""
    return [rel for rel in REQUIRED_ASSETS
            if not (root / rel).is_file() or (root / rel).stat().st_size == 0]


def package_data_snippet(package: str) -> str:
    """The pyproject.toml block that ships the assets for a package named `package`."""
    globs = ", ".join(f'"{g}"' for g in PACKAGE_DATA)
    return f"[tool.setuptools.package-data]\n{package} = [{globs}]"


def main(argv=None) -> int:
    # Run by path, there is no __package__; the directory is the package name.
    package = __package__ or ROOT.name
    missing = missing_assets()
    if not missing:
        print(f"{package}: all built assets present in {ROOT}")
        return 0
    print(f"{package}: built assets missing from {ROOT}:", file=sys.stderr)
    for rel in missing:
        print(f"  {rel}", file=sys.stderr)
    print("\nThis copy was packaged without its non-Python files. If it is re-packaged "
          "under its own pyproject.toml, add:\n", file=sys.stderr)
    print(package_data_snippet(package), file=sys.stderr)
    print("\nthen rebuild and install the wheel, and run this check again.", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
