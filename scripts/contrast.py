#!/usr/bin/env python3
"""Verify AA contrast for the teacher theme's filled and text tokens.

Usage: python3 scripts/contrast.py
Exits non-zero when any pair falls below its required WCAG ratio. The hex
values mirror app/globals.css; keep them in sync when the palette moves.
"""

from __future__ import annotations

import sys

AA_TEXT = 4.5
AA_LARGE = 3.0

PAIRS = [
    # name, foreground, background, minimum ratio
    ("light primary text", "#1f6f66", "#ffffff", AA_TEXT),
    ("light primary hover text", "#175e56", "#ffffff", AA_TEXT),
    ("light primary filled", "#ffffff", "#1f6f66", AA_TEXT),
    ("light error text", "#b23a48", "#ffffff", AA_TEXT),
    ("light error filled", "#ffffff", "#b23a48", AA_TEXT),
    ("light primary on background", "#1f6f66", "#faf9f7", AA_TEXT),
    ("light error on background", "#b23a48", "#faf9f7", AA_TEXT),
    ("light muted on white", "#716f69", "#ffffff", AA_TEXT),
    ("light muted on background", "#716f69", "#faf9f7", AA_TEXT),
    ("light success text", "#23702f", "#ffffff", AA_TEXT),
    ("light success on tint", "#23702f", "#e9f7eb", AA_TEXT),
    ("light accent text", "#7d5a08", "#ffffff", AA_TEXT),
    ("light accent on tint", "#7d5a08", "#f6eed9", AA_TEXT),
    ("success filled", "#10301a", "#6bcb77", AA_TEXT),
    ("warning filled", "#1a1a2e", "#f0c762", AA_TEXT),
    ("dark success text", "#6bcb77", "#1c1f28", AA_TEXT),
    ("dark accent text", "#d4a843", "#1c1f28", AA_TEXT),
    ("dark primary filled", "#10201d", "#3db5a6", AA_TEXT),
    ("dark primary text", "#3db5a6", "#1c1f28", AA_TEXT),
    ("dark error filled", "#1a0b08", "#e07a6a", AA_TEXT),
    ("dark error text", "#e07a6a", "#1c1f28", AA_TEXT),
]


def _channel(value: int) -> float:
    srgb = value / 255
    return srgb / 12.92 if srgb <= 0.04045 else ((srgb + 0.055) / 1.055) ** 2.4


def luminance(hex_color: str) -> float:
    value = hex_color.lstrip("#")
    if len(value) != 6:
        raise ValueError(f"expected a 6-digit hex colour, got {hex_color!r}")
    r, g, b = (int(value[index : index + 2], 16) for index in (0, 2, 4))
    return 0.2126 * _channel(r) + 0.7152 * _channel(g) + 0.0722 * _channel(b)


def contrast_ratio(foreground: str, background: str) -> float:
    lighter, darker = sorted(
        (luminance(foreground), luminance(background)), reverse=True
    )
    return (lighter + 0.05) / (darker + 0.05)


def main() -> int:
    failures = 0
    for name, foreground, background, required in PAIRS:
        ratio = contrast_ratio(foreground, background)
        status = "ok" if ratio >= required else "FAIL"
        if ratio < required:
            failures += 1
        print(
            f"{status:4} {name:28} {foreground} on {background} "
            f"{ratio:5.2f}:1 (min {required:g})"
        )

    if failures:
        print(f"\n{failures} contrast pair(s) below AA", file=sys.stderr)
        return 1
    print(f"\nAll {len(PAIRS)} pairs meet AA")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
