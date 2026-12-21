"""
The built bundles reach users: what the wheel carries, and where it installs them.

The widget bundle (swiftmap/static/) and the Streamlit component's frontend
(swiftmap/streamlit/frontend/) are package data, not Python, so a wheel can build
and install cleanly while leaving them behind -- and then st_swiftmap renders blank
with a "frontend is not built" warning. The tests that read the source tree can't
see that (an editable install points back at the checkout), so these build a real
wheel, install it somewhere else, and check from there.
"""
import subprocess
import sys
import zipfile
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parent.parent

# Every built asset the package loads at runtime, by directory.
BUNDLE_DIRS = ("swiftmap/static", "swiftmap/streamlit/frontend")
# The files the runtime looks up by name; a bundle dir that lost one is broken.
REQUIRED = ("swiftmap/static/widget.js", "swiftmap/static/widget.css",
            "swiftmap/streamlit/frontend/index.html", "swiftmap/streamlit/frontend/app.js",
            "swiftmap/streamlit/frontend/app.css")


def _bundle_files():
    for d in BUNDLE_DIRS:
        for f in sorted((REPO / d).rglob("*")):
            if f.is_file():
                yield f.relative_to(REPO).as_posix(), f


def test_the_source_tree_has_every_bundle():
    # The committed outputs of `npm run build`; without them nothing below means much.
    for rel in REQUIRED:
        assert (REPO / rel).is_file(), f"{rel} is missing: run `npm run build`"


@pytest.mark.parametrize("rel", REQUIRED)
def test_the_wheel_carries_each_required_bundle_file(built_wheel, rel):
    assert rel in zipfile.ZipFile(built_wheel).namelist(), f"{rel} missing from the wheel"


def test_the_wheel_carries_the_bundles_byte_for_byte(built_wheel):
    # Every file, not only the named ones, and the committed bytes: a wheel must
    # never ship a stale or partial bundle.
    whl = zipfile.ZipFile(built_wheel)
    names = set(whl.namelist())
    for rel, path in _bundle_files():
        assert rel in names, f"{rel} missing from the wheel"
        assert whl.read(rel) == path.read_bytes(), f"{rel} in the wheel differs from the checkout"


def test_the_installed_wheel_finds_its_streamlit_frontend(built_wheel, tmp_path):
    # Install outside the checkout and ask the installed module where its frontend
    # is -- the same lookup st_swiftmap makes before it warns.
    target = tmp_path / "site"
    r = subprocess.run(
        [sys.executable, "-m", "pip", "install", "--no-deps", "--no-index", "-q",
         "--target", str(target), str(built_wheel)],
        capture_output=True, text=True,
    )
    assert r.returncode == 0, r.stderr
    probe = (
        "import sys; sys.path.insert(0, sys.argv[1]);"
        "import swiftmap.streamlit as s;"
        "print(s.__file__); print(int((s._FRONTEND / 'index.html').is_file()))"
    )
    r = subprocess.run([sys.executable, "-c", probe, str(target)],
                       capture_output=True, text=True, cwd=tmp_path)
    assert r.returncode == 0, r.stderr
    module_file, found = r.stdout.split()
    assert module_file.startswith(str(target)), f"imported the checkout, not the wheel: {module_file}"
    assert found == "1", "the installed package has no Streamlit frontend"
