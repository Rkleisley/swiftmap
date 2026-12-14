"""swiftmap's official agent skills, shipped free inside the package.

Each subdirectory holding a ``SKILL.md`` is one skill in the Agent Skills format
(YAML frontmatter ``name`` + ``description``, then markdown). They teach coding
agents -- Claude Code, Codex, Cursor, Copilot, Gemini CLI and anything else that
reads SKILL.md folders -- how to use swiftmap well. They are MIT licensed like
the rest of the package; nobody needs to buy them.

Install them into an agent from the command line::

    python -m swiftmap.skills install                  # Claude Code, user-wide
    python -m swiftmap.skills install --project        # ./.claude/skills
    python -m swiftmap.skills install --agent codex    # ~/.agents/skills
    python -m swiftmap.skills install --dir some/path  # anywhere else
    python -m swiftmap.skills list

or from Python with :func:`install`. ``npx swiftmap-core skills install`` does
the same from the npm package; both read the agent table in ``agents.json``.

Installed copies carry a ``.swiftmap-skill`` marker holding the version that
wrote them, so a later install (after upgrading swiftmap) replaces them in place,
while a same-named skill the user wrote themselves is never overwritten without
``force=True``.
"""

from __future__ import annotations

import json
import os
import shutil
from pathlib import Path

__all__ = ["skills_root", "available", "agents", "target_dir", "install", "uninstall"]

MARKER = ".swiftmap-skill"


def skills_root() -> Path:
    """The directory the packaged skills live in."""
    return Path(__file__).resolve().parent


def available() -> list[str]:
    """Names of the skills shipped in this install, sorted."""
    root = skills_root()
    return sorted(p.name for p in root.iterdir() if (p / "SKILL.md").is_file())


def agents() -> dict:
    """The agent table: id -> {label, project, user[, user_env]}."""
    data = json.loads((skills_root() / "agents.json").read_text(encoding="utf-8"))
    return {k: v for k, v in data.items() if not k.startswith("_")}


def _version() -> str:
    try:
        from importlib.metadata import version

        return version("swiftmap")
    except Exception:
        return "0.0.0.dev0"


def target_dir(agent: str = "claude", project: str | os.PathLike | None = None,
               dest: str | os.PathLike | None = None) -> Path:
    """Where skills go for ``agent``.

    ``dest`` wins outright. Otherwise ``project`` (a project root) selects the
    agent's project-level directory, and with neither the user-level one.
    """
    if dest is not None:
        return Path(dest).expanduser()
    table = agents()
    if agent not in table:
        raise ValueError(f"unknown agent {agent!r}; choose one of: {', '.join(table)}")
    spec = table[agent]
    if project is not None:
        return Path(project).expanduser() / spec["project"]
    env = spec.get("user_env")
    if env and os.environ.get(env):
        return Path(os.environ[env]).expanduser() / "skills"
    return Path.home() / spec["user"]


def _resolve_names(names) -> list[str]:
    have = available()
    if not names:
        return have
    unknown = [n for n in names if n not in have]
    if unknown:
        raise ValueError(f"no such skill: {', '.join(unknown)}; shipped: {', '.join(have)}")
    return list(names)


def install(agent: str = "claude", project=None, dest=None, names=None,
            force: bool = False) -> dict[str, str]:
    """Copy the packaged skills into an agent's skills directory.

    Returns ``{skill: outcome}`` where outcome is ``"installed"``,
    ``"updated"`` or ``"skipped"`` (a same-named skill swiftmap did not write;
    pass ``force=True`` to replace it).
    """
    target = target_dir(agent, project, dest)
    target.mkdir(parents=True, exist_ok=True)
    version = _version()
    out = {}
    for name in _resolve_names(names):
        src = skills_root() / name
        dst = target / name
        if dst.exists():
            if not (dst / MARKER).is_file() and not force:
                out[name] = "skipped"
                continue
            if dst.is_dir() and not dst.is_symlink():
                shutil.rmtree(dst)
            else:
                dst.unlink()
            outcome = "updated"
        else:
            outcome = "installed"
        shutil.copytree(src, dst, ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
        (dst / MARKER).write_text(
            f"Installed by swiftmap {version} (python -m swiftmap.skills).\n"
            "Reinstalling replaces this directory; delete this file to keep local edits.\n",
            encoding="utf-8",
        )
        out[name] = outcome
    return out


def uninstall(agent: str = "claude", project=None, dest=None, names=None) -> dict[str, str]:
    """Remove skills that swiftmap installed. Directories without the marker stay."""
    target = target_dir(agent, project, dest)
    out = {}
    for name in _resolve_names(names):
        dst = target / name
        if not dst.exists():
            out[name] = "absent"
        elif (dst / MARKER).is_file():
            shutil.rmtree(dst)
            out[name] = "removed"
        else:
            out[name] = "kept (not installed by swiftmap)"
    return out
