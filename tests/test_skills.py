"""swiftmap's agent skills: shipped in the wheel, valid, and installable.

The skills are free and official (MIT, like the package); these tests keep them
actually reaching users -- present in a real built wheel, well-formed for every
agent that reads SKILL.md folders, and installed/updated/removed safely by
``python -m swiftmap.skills``.
"""

import re
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

import pytest

from swiftmap import skills
from swiftmap.skills.__main__ import main

REPO = Path(__file__).resolve().parent.parent
FRONTMATTER = re.compile(r"\A---\r?\n(.*?)\r?\n---\r?\n", re.S)


def _frontmatter(text):
    m = FRONTMATTER.match(text)
    assert m, "SKILL.md must open with YAML frontmatter between --- lines"
    fields = {}
    for line in m.group(1).splitlines():
        key, sep, value = line.partition(":")
        if sep and not line.startswith((" ", "\t")):
            fields[key.strip()] = value.strip()
    return fields


def test_skills_are_shipped():
    assert skills.available(), "no swiftmap/skills/*/SKILL.md found"


@pytest.mark.parametrize("name", skills.available())
def test_skill_is_well_formed(name):
    # The Agent Skills format: name matches its folder (lowercase, digits, hyphens,
    # at most 64 chars) and a description agents use to decide when to load it.
    text = (skills.skills_root() / name / "SKILL.md").read_text(encoding="utf-8")
    fields = _frontmatter(text)
    assert fields.get("name") == name
    assert re.fullmatch(r"[a-z0-9]+(-[a-z0-9]+)*", name) and len(name) <= 64
    assert fields.get("description"), "description is required"
    assert len(fields["description"]) <= 1024


def test_agent_table_is_complete():
    table = skills.agents()
    assert "claude" in table
    for key, spec in table.items():
        assert {"label", "project", "user"} <= spec.keys(), key
        assert not Path(spec["project"]).is_absolute()
        assert not Path(spec["user"]).is_absolute()


def _installed(root):
    return sorted(p.name for p in root.iterdir() if (p / "SKILL.md").is_file())


def test_install_user_dir_and_reinstall(tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("USERPROFILE", str(tmp_path))  # Path.home() on Windows
    monkeypatch.delenv("CLAUDE_CONFIG_DIR", raising=False)
    result = skills.install()
    target = tmp_path / ".claude" / "skills"
    assert set(result.values()) == {"installed"}
    assert _installed(target) == skills.available()
    for name in skills.available():
        assert (target / name / skills.MARKER).is_file()
        src = skills.skills_root() / name / "SKILL.md"
        assert (target / name / "SKILL.md").read_bytes() == src.read_bytes()
    # A stale file from an older version disappears on update.
    first = skills.available()[0]
    (target / first / "stale.md").write_text("old")
    assert set(skills.install().values()) == {"updated"}
    assert not (target / first / "stale.md").exists()


def test_claude_config_dir_is_honoured(tmp_path, monkeypatch):
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path / "cfg"))
    assert skills.target_dir("claude") == tmp_path / "cfg" / "skills"


def test_project_and_agent_dirs(tmp_path):
    skills.install(agent="claude", project=tmp_path)
    skills.install(agent="codex", project=tmp_path)
    assert _installed(tmp_path / ".claude" / "skills") == skills.available()
    assert _installed(tmp_path / ".agents" / "skills") == skills.available()
    with pytest.raises(ValueError):
        skills.target_dir("no-such-agent")


def test_users_own_skill_is_never_clobbered(tmp_path):
    name = skills.available()[0]
    mine = tmp_path / name
    mine.mkdir()
    (mine / "SKILL.md").write_text("my own")
    assert skills.install(dest=tmp_path)[name] == "skipped"
    assert skills.uninstall(dest=tmp_path)[name].startswith("kept")
    assert (mine / "SKILL.md").read_text() == "my own"
    assert skills.install(dest=tmp_path, force=True)[name] == "updated"
    assert (mine / skills.MARKER).is_file()


def test_subset_and_uninstall(tmp_path):
    name = skills.available()[0]
    assert list(skills.install(dest=tmp_path, names=[name])) == [name]
    with pytest.raises(ValueError):
        skills.install(dest=tmp_path, names=["not-a-skill"])
    assert skills.uninstall(dest=tmp_path, names=[name]) == {name: "removed"}
    assert not (tmp_path / name).exists()


def test_cli(tmp_path, capsys):
    assert main(["install", "--dir", str(tmp_path)]) == 0
    assert _installed(tmp_path) == skills.available()
    assert main(["install", "--project", str(tmp_path / "p"), "--agent", "cursor"]) == 0
    assert _installed(tmp_path / "p" / ".agents" / "skills") == skills.available()
    assert main(["list"]) == 0
    assert main(["install", "--dir", str(tmp_path), "nope"]) == 2
    out = capsys.readouterr().out
    for name in skills.available():
        assert name in out


def test_module_entry_point(tmp_path):
    r = subprocess.run([sys.executable, "-m", "swiftmap.skills", "install", "--dir", str(tmp_path)],
                       capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    assert _installed(tmp_path) == skills.available()


def test_built_wheel_contains_skills(tmp_path):
    # The real build, with build isolation, so it uses pyproject's own setuptools
    # pin and package-data rules exactly as `npm run wheel` does. It builds from a
    # clean copy: setuptools reuses a stale build/ dir, which would hide a broken rule.
    src = tmp_path / "src"
    shutil.copytree(REPO, src, ignore=shutil.ignore_patterns(
        ".git", "node_modules", "docs", "build", "dist", "pydist", "npmpkg", "*.egg-info",
        "__pycache__", "*.pyc", "test", "examples"))
    out = tmp_path / "out"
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
    names = set(zipfile.ZipFile(wheel).namelist())
    assert "swiftmap/skills/__init__.py" in names
    assert "swiftmap/skills/__main__.py" in names
    assert "swiftmap/skills/agents.json" in names
    for skill_dir in sorted(skills.skills_root().iterdir()):
        if not (skill_dir / "SKILL.md").is_file():
            continue
        for f in skill_dir.rglob("*"):
            if f.is_file() and "__pycache__" not in f.parts:
                rel = f.relative_to(skills.skills_root().parent.parent).as_posix()
                assert rel in names, f"{rel} missing from the wheel"
    assert not [n for n in names if n.startswith("swiftmap/skills/") and n.endswith(".pyc")]
