#!/usr/bin/env python3
"""Split the Firefox font tree into deterministic, byte-balanced Docker layers.

The engine archive contains a ~2.1GB fonts tree. A single Docker layer at that
size times out when pushed to the Cloudflare managed container registry, and
Docker only publishes layers from the final stage. This script runs in the
`camoucat-engine` stage, moving font files into top-level staging directories
that the final stage can copy with separate `COPY --from` instructions.

Sharding is deterministic and size-balanced: files are sorted by descending
size then relative path, and each file goes to the currently smallest shard.
The Dockerfile normalizes timestamps after this script so layer digests stay
stable across rebuilds.
"""

from __future__ import annotations

import errno
import os
import sys

ENGINE_ROOT = "/opt/camoucat"
FONTS_DIR = os.path.join(ENGINE_ROOT, "fonts")
STAGE_PREFIX = "/opt/camoucat-stage"

# Font groups split into byte-balanced shards (directory name -> shard count).
# The other groups are moved whole into a stage directory of their
# own, so final stages can pick exactly the groups they ship (the
# mainline images carry the Windows set only, ADR-0048).
SHARDED_GROUPS = {"M": 2, "LMW": 2}
UNSHARDED_GROUPS = {"W": "w", "L": "l", "LM": "lm", "LW": "lw", "MW": "mw"}
EXPECTED_GROUPS = set(SHARDED_GROUPS) | set(UNSHARDED_GROUPS)


def move_entry(src_path: str, dst_path: str) -> None:
    """Move a file or symlink, falling back to copy across overlay layers."""
    try:
        os.replace(src_path, dst_path)
        return
    except OSError as exc:
        if exc.errno != errno.EXDEV:
            raise
    if os.path.islink(src_path):
        os.symlink(os.readlink(src_path), dst_path)
        os.unlink(src_path)
        return
    st = os.lstat(src_path)
    with open(src_path, "rb") as source, open(dst_path, "wb") as target:
        while chunk := source.read(1 << 20):
            target.write(chunk)
    os.chmod(dst_path, st.st_mode & 0o7777)
    os.unlink(src_path)


def remove_tree(path: str) -> None:
    """Remove a now-empty source tree without importing shutil."""
    for root, dirs, files in os.walk(path, topdown=False):
        for name in files:
            os.unlink(os.path.join(root, name))
        for name in dirs:
            candidate = os.path.join(root, name)
            if os.path.islink(candidate):
                os.unlink(candidate)
            else:
                os.rmdir(candidate)
    os.rmdir(path)


def collect_entries(src: str) -> list[tuple[str, int, str]]:
    """Collect every non-directory entry, including symlinks, with sizes."""
    entries: list[tuple[str, int, str]] = []
    for root, dirs, files in os.walk(src, followlinks=False):
        # Symlinks to directories arrive in `dirs`; move them as files so
        # the sharded tree keeps the same entries as the archive.
        for name in list(dirs):
            path = os.path.join(root, name)
            if os.path.islink(path):
                dirs.remove(name)
                files.append(name)
        rel_root = os.path.relpath(root, src)
        for name in sorted(files):
            path = os.path.join(root, name)
            rel = name if rel_root == "." else os.path.join(rel_root, name)
            size = os.lstat(path).st_size
            entries.append((rel, size, path))
    return entries


def shard_group(group: str, count: int) -> list[int]:
    src = os.path.join(FONTS_DIR, group)
    if not os.path.isdir(src):
        raise SystemExit(f"split-fonts: missing font group directory: {src}")

    entries = collect_entries(src)
    # Stable size-balanced assignment: biggest files first, then smallest
    # bucket (ties broken by bucket index).
    entries.sort(key=lambda item: (-item[1], item[0]))
    sizes = [0] * count
    outputs: list[str] = []
    for index in range(count):
        out = os.path.join(f"{STAGE_PREFIX}-{group.lower()}{index}", group)
        os.makedirs(out, exist_ok=True)
        outputs.append(out)

    for rel, size, path in entries:
        index = min(range(count), key=lambda i: (sizes[i], i))
        dst = os.path.join(outputs[index], rel)
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        move_entry(path, dst)
        sizes[index] += size

    remove_tree(src)
    return sizes


def move_group(group: str, target_key: str) -> int:
    src = os.path.join(FONTS_DIR, group)
    if not os.path.isdir(src):
        raise SystemExit(f"split-fonts: missing font group directory: {src}")
    target_root = f"{STAGE_PREFIX}-{target_key}"
    dst_root = os.path.join(target_root, group)
    if os.path.exists(dst_root):
        raise SystemExit(f"split-fonts: duplicate staging target: {dst_root}")
    os.makedirs(dst_root, exist_ok=True)
    total = 0
    for rel, size, path in collect_entries(src):
        dst = os.path.join(dst_root, rel)
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        move_entry(path, dst)
        total += size
    remove_tree(src)
    return total


def main() -> int:
    if not os.path.isdir(FONTS_DIR):
        raise SystemExit(f"split-fonts: missing fonts directory: {FONTS_DIR}")

    # Fail loudly if a new upstream version adds a font group directory we do
    # not know how to split, instead of silently keeping a giant core layer.
    unexpected = {
        name
        for name in os.listdir(FONTS_DIR)
        if os.path.isdir(os.path.join(FONTS_DIR, name))
        and not os.path.islink(os.path.join(FONTS_DIR, name))
        and name not in EXPECTED_GROUPS
    }
    if unexpected:
        raise SystemExit(
            "split-fonts: unexpected font group(s) "
            f"{sorted(unexpected)}; update SHARDED_GROUPS/UNSHARDED_GROUPS"
        )

    for group, count in SHARDED_GROUPS.items():
        sizes = shard_group(group, count)
        print(f"split-fonts: {group} -> {sizes} bytes", flush=True)

    rest_sizes: dict[str, int] = {}
    for group, target_key in UNSHARDED_GROUPS.items():
        size = move_group(group, target_key)
        rest_sizes[target_key] = rest_sizes.get(target_key, 0) + size
    for target_key, size in sorted(rest_sizes.items()):
        print(f"split-fonts: stage-{target_key} -> {size} bytes", flush=True)

    return 0


if __name__ == "__main__":
    sys.exit(main())
