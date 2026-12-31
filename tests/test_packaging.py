"""
The built bundles reach users: what the wheel carries, and where it installs them.

The widget bundle (swiftmap/static/) and the Streamlit component's frontend
(swiftmap/streamlit/frontend/) are package data, not Python, so a wheel can build
and install cleanly while leaving them behind -- and then st_swiftmap renders blank
with a "frontend is not built" warning. The tests that read the source tree can't
see that (an editable install points back at the checkout), so these build a real
wheel, install it somewhere else, and check from there.
"""
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

import pytest

from swiftmap import verify

REPO = Path(__file__).resolve().parent.parent

# Every built asset the package loads at runtime, by directory.
BUNDLE_DIRS = ("swiftmap/static", "swiftmap/streamlit/frontend")
# The files the runtime looks up by name; a bundle dir that lost one is broken.
REQUIRED = tuple("swiftmap/" + rel for rel in verify.REQUIRED_ASSETS)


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
        "import swiftmap.verify as v;"
        "print(s.__file__); print(int((s._FRONTEND / 'index.html').is_file()));"
        "print(len(v.missing_assets()))"
    )
    r = subprocess.run([sys.executable, "-c", probe, str(target)],
                       capture_output=True, text=True, cwd=tmp_path)
    assert r.returncode == 0, r.stderr
    module_file, found, n_missing = r.stdout.split()
    # resolve() both sides: Windows temp dirs can come back in 8.3 short form.
    assert Path(module_file).resolve().is_relative_to(target.resolve()), \
        f"imported the checkout, not the wheel: {module_file}"
    assert found == "1", "the installed package has no Streamlit frontend"
    assert n_missing == "0", "python -m swiftmap.verify would fail on the installed wheel"


def test_verify_passes_on_this_tree(capsys):
    assert verify.main() == 0
    assert "all built assets present" in capsys.readouterr().out


def test_verify_names_what_a_renamed_copy_lost(tmp_path):
    # A vendored copy under another name that dropped the Streamlit frontend: the
    # check runs as that package, lists the files, and prints package-data for it.
    copy = tmp_path / "swiftmap_vendor"
    shutil.copytree(REPO / "swiftmap", copy,
                    ignore=shutil.ignore_patterns("__pycache__", "frontend"))
    r = subprocess.run([sys.executable, "-m", "swiftmap_vendor.verify"],
                       capture_output=True, text=True, cwd=tmp_path)
    assert r.returncode == 1
    assert "streamlit/frontend/index.html" in r.stderr
    assert "static/widget.js" not in r.stderr
    assert 'swiftmap_vendor = ["static/*", "streamlit/frontend/*", "streamlit/bridge/*", "skills/**/*"]' in r.stderr


def test_verify_runs_by_path_when_the_copy_cannot_import(tmp_path):
    # The worst broken copy: static/ gone, so importing the package raises. Its
    # error names verify.py by path, and verify.py runs without the package.
    copy = tmp_path / "swiftmap_vendor"
    shutil.copytree(REPO / "swiftmap", copy, ignore=shutil.ignore_patterns("__pycache__", "static"))
    r = subprocess.run([sys.executable, "-c", "import swiftmap_vendor"],
                       capture_output=True, text=True, cwd=tmp_path)
    assert r.returncode != 0
    verify_py = copy / "verify.py"
    assert str(verify_py) in r.stderr, r.stderr[-600:]
    r = subprocess.run([sys.executable, str(verify_py)], capture_output=True, text=True,
                       cwd=tmp_path)
    assert r.returncode == 1
    assert "static/widget.js" in r.stderr and "static/widget.css" in r.stderr
    assert "streamlit/frontend/index.html" not in r.stderr
    assert 'swiftmap_vendor = ["static/*", "streamlit/frontend/*", "streamlit/bridge/*", "skills/**/*"]' in r.stderr


def test_verify_snippet_matches_pyproject():
    # The block verify prints must be the one swiftmap itself ships with.
    pyproject = (REPO / "pyproject.toml").read_text(encoding="utf-8")
    assert verify.package_data_snippet("swiftmap") in pyproject


def test_every_package_data_dir_has_a_required_asset():
    # A new shipped directory (added to pyproject and PACKAGE_DATA) must also name
    # the file the runtime opens in it, or a copy that lost it would pass verify.
    for glob in verify.PACKAGE_DATA:
        d = glob.split("*")[0].rstrip("/")
        assert any(rel.startswith(d + "/") for rel in verify.REQUIRED_ASSETS), \
            f"{glob} ships but no file under {d}/ is in verify.REQUIRED_ASSETS"


def test_every_warning_carries_swiftmaps_own_category():
    """filterwarnings(category=SwiftMapWarning) is documented to catch them all."""
    import ast
    plain = []
    for path in sorted((REPO / "swiftmap").rglob("*.py")):
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if (isinstance(node, ast.Call) and ast.unparse(node.func) == "warnings.warn"
                    and len(node.args) < 2 and "category" not in [k.arg for k in node.keywords]):
                plain.append(f"{path.name}:{node.lineno}")
    assert plain == []
