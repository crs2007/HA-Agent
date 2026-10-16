#!/usr/bin/env python3
"""Merge this repo's Hermes profile config into a profile's live config.yaml.

Runs INSIDE the hermes container (it uses the venv's PyYAML). Called per profile
by hermes/deploy.ps1; see hermes/README.md for the deploy loop.

    python3 /opt/repo/hermes/build-profile-config.py <profile> <target-config.yaml>

Layering, last wins:

    1. the profile's existing config.yaml   (Hermes-generated defaults — preserved)
    2. hermes/config/base.config.yaml       (settings shared by every profile)
    3. servers named in the profile's x_mcp_servers, expanded from
       hermes/config/mcp-servers.yaml
    4. hermes/profiles/<profile>/config.yaml (per-profile overrides)

We deep-merge rather than overwrite because Hermes owns hundreds of defaults in
that file (including _config_version); replacing it wholesale would drop them.

`x_mcp_servers` is our own selector key, not a Hermes one. It is expanded into
`mcp_servers` and then stripped, so a profile only ever connects the servers it
actually needs.
"""

import copy
import sys
from pathlib import Path

import yaml

REPO = Path("/opt/repo/hermes")


def deep_merge(base: dict, overlay: dict) -> dict:
    """Recursively merge overlay into base. Overlay wins on conflict.

    Lists are replaced, not concatenated: an exclude list in a profile is a
    complete statement of what that profile may not do, not an addition to
    someone else's list.
    """
    out = copy.deepcopy(base)
    for key, value in overlay.items():
        if isinstance(value, dict) and isinstance(out.get(key), dict):
            out[key] = deep_merge(out[key], value)
        else:
            out[key] = copy.deepcopy(value)
    return out


def load(path: Path) -> dict:
    if not path.exists():
        return {}
    data = yaml.safe_load(path.read_text(encoding="utf-8"))
    return data if isinstance(data, dict) else {}


def main() -> int:
    if len(sys.argv) != 3:
        print(f"usage: {sys.argv[0]} <profile> <target-config.yaml>", file=sys.stderr)
        return 2

    profile, target = sys.argv[1], Path(sys.argv[2])
    profile_dir = REPO / "profiles" / profile
    if not profile_dir.is_dir():
        print(f"error: no profile directory at {profile_dir}", file=sys.stderr)
        return 1

    profile_cfg = load(profile_dir / "config.yaml")
    merged = deep_merge(load(target), load(REPO / "config" / "base.config.yaml"))

    # Expand the x_mcp_servers selector.
    wanted = profile_cfg.pop("x_mcp_servers", []) or []
    catalog = load(REPO / "config" / "mcp-servers.yaml").get("mcp_servers", {}) or {}
    unknown = [n for n in wanted if n not in catalog]
    if unknown:
        print(
            f"error: profile '{profile}' asks for MCP server(s) not defined in "
            f"config/mcp-servers.yaml: {', '.join(unknown)}",
            file=sys.stderr,
        )
        return 1

    # Only the selected servers, and only ours: drop any mcp_servers the previous
    # deploy left behind so removing a name from x_mcp_servers actually removes it.
    merged["mcp_servers"] = {name: copy.deepcopy(catalog[name]) for name in wanted}

    merged = deep_merge(merged, profile_cfg)

    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(
        yaml.safe_dump(merged, sort_keys=False, allow_unicode=True, width=100),
        encoding="utf-8",
    )
    servers = ",".join(wanted) if wanted else "none"
    print(f"model={merged.get('model', {}).get('default')}  mcp=[{servers}]")
    return 0


if __name__ == "__main__":
    sys.exit(main())
