#!/usr/bin/env python3
"""Print a one-line summary of a deployed profile's config, for deploy verification.

Runs inside the hermes container. Exists as a file rather than an inline
`python3 -c` in deploy.ps1 because nesting Python quoting inside PowerShell
inside `sh -lc` is a reliable way to produce a bug nobody can read.

    python3 /opt/repo/hermes/show-profile-config.py /opt/data/profiles/dev/config.yaml

Prints:  model=<model>  mcp=[a,b,c]  skills=<n dirs>
Exit 1 if the file is missing or is not valid YAML.
"""

import sys
from pathlib import Path

import yaml


def main() -> int:
    if len(sys.argv) != 2:
        print(f"usage: {sys.argv[0]} <config.yaml>", file=sys.stderr)
        return 2

    path = Path(sys.argv[1])
    if not path.exists():
        print(f"MISSING {path}", file=sys.stderr)
        return 1

    try:
        cfg = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    except yaml.YAMLError as exc:
        print(f"INVALID YAML in {path}: {exc}", file=sys.stderr)
        return 1

    model = (cfg.get("model") or {}).get("default", "?")
    servers = ",".join(sorted(cfg.get("mcp_servers") or {})) or "none"
    skills = len((cfg.get("skills") or {}).get("external_dirs") or [])
    leftover = " x_mcp_servers=LEAKED" if "x_mcp_servers" in cfg else ""
    print(f"model={model}  mcp=[{servers}]  skill_dirs={skills}{leftover}")
    return 1 if leftover else 0


if __name__ == "__main__":
    sys.exit(main())
