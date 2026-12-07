"""Prompt completion using the pinned and project-local CSV tag dictionaries."""

import csv
from functools import lru_cache
from pathlib import Path

from ai_diffusion.settings import settings

ROOT = Path(__file__).resolve().parents[1]


def dictionaries():
    result = {}
    for folder in (ROOT / "reference/krita-ai-diffusion/ai_diffusion/tags", settings.default_path.parent / "tags"):
        if folder.is_symlink() or (folder.exists() and not folder.resolve().is_relative_to(ROOT)):
            continue
        for path in folder.glob("*.csv"):
            if not path.is_symlink() and path.resolve().is_relative_to(ROOT):
                result[path.stem] = path
    return result


@lru_cache(maxsize=16)
def read_tags(path, changed_at):
    with path.open(encoding="utf-8-sig", newline="") as file:
        return tuple(row[0] for row in csv.reader(file) if row and row[0] != "tag")


def complete(prefix):
    files = dictionaries()
    seen = set()
    result = []
    query = prefix.lower()
    for name in settings.tag_files:
        if path := files.get(name):
            for tag in read_tags(path, path.stat().st_mtime_ns):
                if tag.lower().startswith(query) and tag not in seen:
                    result.append(tag)
                    seen.add(tag)
                    if len(result) == 12:
                        return result
    return result
