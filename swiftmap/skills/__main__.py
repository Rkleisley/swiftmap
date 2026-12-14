"""python -m swiftmap.skills -- install swiftmap's free agent skills."""

from __future__ import annotations

import argparse
import sys

from . import agents, available, install, skills_root, target_dir, uninstall


def _parser() -> argparse.ArgumentParser:
    table = agents()
    p = argparse.ArgumentParser(
        prog="python -m swiftmap.skills",
        description="Install swiftmap's official agent skills (free, MIT) into a coding agent.",
    )
    sub = p.add_subparsers(dest="cmd")

    def where(sp):
        sp.add_argument("--agent", default="claude", choices=list(table),
                        help="which agent's skills directory (default: claude)")
        sp.add_argument("--project", nargs="?", const=".", default=None, metavar="DIR",
                        help="install into a project (default: current directory) "
                             "instead of your user-wide directory")
        sp.add_argument("--dir", dest="dest", default=None, metavar="PATH",
                        help="install into this exact skills directory")
        sp.add_argument("skills", nargs="*", metavar="SKILL",
                        help="only these skills (default: all)")

    ins = sub.add_parser("install", help="copy the skills into an agent")
    where(ins)
    ins.add_argument("--force", action="store_true",
                     help="also replace same-named skills swiftmap did not install")
    rm = sub.add_parser("uninstall", help="remove skills swiftmap installed")
    where(rm)
    sub.add_parser("list", help="list the shipped skills and the known agents")
    sub.add_parser("path", help="print where the packaged skills live")
    return p


def main(argv=None) -> int:
    args = _parser().parse_args(argv)
    if args.cmd in (None, "list"):
        print("skills shipped with swiftmap:")
        for name in available():
            print(f"  {name}")
        print("\nagents (--agent):")
        for key, spec in agents().items():
            print(f"  {key:<8} {spec['label']}: ~/{spec['user']} (user), "
                  f"./{spec['project']} (--project)")
        if args.cmd is None:
            print("\nrun `python -m swiftmap.skills install --help` to install")
        return 0
    if args.cmd == "path":
        print(skills_root())
        return 0
    try:
        target = target_dir(args.agent, args.project, args.dest)
        if args.cmd == "install":
            result = install(args.agent, args.project, args.dest, args.skills, args.force)
        else:
            result = uninstall(args.agent, args.project, args.dest, args.skills)
    except ValueError as e:
        print(f"error: {e}", file=sys.stderr)
        return 2
    print(f"{target}:")
    for name, outcome in result.items():
        print(f"  {name}: {outcome}")
    if "skipped" in result.values():
        print("skipped skills already exist and were not installed by swiftmap; "
              "rerun with --force to replace them", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
