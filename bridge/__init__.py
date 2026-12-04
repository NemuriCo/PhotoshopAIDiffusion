"""Photoshop host for the pinned Krita AI Diffusion core."""
import sys
from pathlib import Path

CORE = Path(__file__).resolve().parents[1] / ".runtime/core"
if not (CORE / "ai_diffusion/util.py").is_file():
    raise RuntimeError("Run python scripts/prepare_core.py first")
sys.path.insert(0, str(CORE))
