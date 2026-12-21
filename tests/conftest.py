"""Fixtures shared across the suite."""
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parent.parent


@pytest.fixture(scope="session")
def built_wheel(tmp_path_factory):
    """
    A real wheel of this checkout, built once per session.

    The real build, with build isolation, so it uses pyproject's own setuptools pin
    and package-data rules exactly as `npm run wheel` does. It builds from a clean
    copy: setuptools reuses a stale build/ dir, which would hide a broken rule.
    """
    tmp = tmp_path_factory.mktemp("wheel")
    src = tmp / "src"
    shutil.copytree(REPO, src, ignore=shutil.ignore_patterns(
        ".git", "node_modules", "docs", "build", "dist", "pydist", "npmpkg", "*.egg-info",
        "__pycache__", "*.pyc", "test", "examples"))
    out = tmp / "out"
    r = subprocess.run(
        [sys.executable, "-m", "pip", "wheel", "--no-deps", "-q", "-w", str(out), str(src)],
        capture_output=True, text=True,
    )
    if r.returncode != 0:
        if re.search(r"Could not find a version|NewConnectionError|ProxyError|"
                     r"Network is unreachable|Temporary failure in name resolution", r.stderr):
            pytest.skip("building a wheel needs setuptools from an index: " + r.stderr[-200:])
        pytest.fail(r.stderr)
    (wheel,) = out.glob("swiftmap-*.whl")
    return wheel
