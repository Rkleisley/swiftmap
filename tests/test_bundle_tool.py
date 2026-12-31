"""
tools/bundle.py, the no-Node builder, still flattens the current src/.

Nothing else runs it: `npm run build` accepts circular imports, imports that span lines
and duplicate top-level names, so src/ can stop flattening without any other test
noticing. These build in memory and never touch swiftmap/static/.
"""
import importlib.util
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parent.parent


@pytest.fixture
def bundler():
    spec = importlib.util.spec_from_file_location("bundle_tool", REPO / "tools" / "bundle.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def flatten(bundler, tmp_path, monkeypatch):
    """Builds a made-up src/ and returns (bundle, module names in order)."""
    def run(**files):
        for name, source in files.items():
            (tmp_path / f"{name}.js").write_text(source, encoding="utf-8")
        monkeypatch.setattr(bundler, "SRC", tmp_path)
        monkeypatch.setattr(bundler, "ENTRY", "entry.js")
        bundle, modules = bundler.build()
        return bundle, [p.stem for p in modules]
    return run


def test_the_real_source_flattens(bundler):
    bundle, modules = bundler.build()
    names = [p.name for p in modules]
    assert names[-1] == bundler.ENTRY
    assert {"core.js", "layers.js", "cluster.js", "patch.js"} <= set(names)
    # swiftmap/export.py imports these from the bundle by name.
    assert ("export { createHostStub, decodeBase64Buffers, "
            "runMapCommand, applyToHostLayers, clickedFeature };") in bundle


def test_a_circular_import_keeps_the_browser_evaluation_order(flatten):
    _, order = flatten(
        entry='import { a } from "./a.js";\nexport default a;\n',
        a='import { b } from "./b.js";\nexport function a() { return b; }\n',
        b='import { a } from "./a.js";\nexport function b() { return a; }\n')
    assert order == ["b", "a", "entry"]


def test_an_import_spanning_lines_is_followed_and_removed(flatten):
    bundle, order = flatten(
        entry='import { one,\n         two } from "./a.js";\nexport default one;\n',
        a='export const one = 1;\nexport const two = 2;\n')
    assert order == ["a", "entry"]
    assert "import" not in bundle


def test_a_module_only_re_exported_is_still_bundled(flatten):
    bundle, order = flatten(
        entry='export { a } from "./a.js";\nexport default 1;\n',
        a='export const a = 1;\n')
    assert order == ["a", "entry"]
    assert bundle.rstrip().endswith("export { a };")


def test_a_renaming_import_keeps_its_new_name(flatten):
    bundle, _ = flatten(
        entry='import { a, b as c } from "./a.js";\nexport default a + c;\n',
        a='export const a = 1;\nexport const b = 2;\n')
    assert "const c = b;" in bundle
    assert bundle.index("const b = 2;") < bundle.index("const c = b;")


@pytest.mark.parametrize("line", ['import * as a from "./a.js";', 'import a from "./a.js";',
                                  'export * from "./a.js";', 'export { a as b } from "./a.js";'])
def test_syntax_it_cannot_flatten_is_refused(flatten, line):
    with pytest.raises(SystemExit, match="cannot flatten"):
        flatten(entry=f'{line}\nexport default 1;\n', a='export const a = 1;\n')


def test_a_duplicate_top_level_name_is_refused(flatten):
    with pytest.raises(SystemExit, match="collisions"):
        flatten(entry='import { a } from "./a.js";\nconst x = 1;\nexport default a;\n',
                a='const x = 2;\nexport const a = x;\n')
