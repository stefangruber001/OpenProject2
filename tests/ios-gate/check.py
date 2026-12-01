#!/usr/bin/env python3
"""Judge what the iOS simulator gate saw.

    check.py <gate-out-dir> [--mode selftest|baseline]

Exit 1 unless every tab, on every device, showed a real page.

A REAL PAGE, MEASURED TWO INDEPENDENT WAYS — because App Review's screenshots
were five blank screens that every check this project had would have passed:
the old Maestro smoke test asked whether the tab BAR was there and whether the
word "offline" was absent, and both were true on a blank screen.

  1. What the page says about itself (selftest mode only). The app's
     `-CaneiSelfTest` run writes one result per tab: did the first load finish,
     is the sign-in form in the document, how much visible text is there, how
     long did it take. A fresh install is signed out, so every tab must arrive
     on the sign-in page.
  2. What a person would see. The simulator's own screenshot of each tab,
     cropped to the area between the status bar and the tab bar, must not be a
     flat colour. This is the check that matches the reviewer's eyes, and the
     only one that works on a build too old to run the self-test (baseline).

Also printed, not judged: what the WebKit networking process logged about
QUIC / HTTP/3 — the server used to advertise HTTP/3 behind a firewall that only
opens TCP, and this is where a phone trying it would show.
"""
import argparse
import glob
import json
import os
import re
import sys
from collections import Counter

from PIL import Image

MAX_MS = 20000  # every tab's first page inside 20 s
MIN_TEXT = 20  # characters of visible text
MIN_INK = 0.01  # share of the content area that is not the background colour


def ink_ratio(path):
    """Share of the content area that differs clearly from its dominant colour."""
    image = Image.open(path).convert("RGB")
    width, height = image.size
    # Below the status bar, above the floating tab bar — on both an iPhone and
    # a 13-inch iPad. Generous margins: a tab bar counted as "content" would
    # turn a blank page green.
    region = image.crop((0, int(height * 0.08), width, int(height * 0.78)))
    region = region.resize((max(1, region.width // 4), max(1, region.height // 4)))
    # get_flattened_data replaces getdata from Pillow 12; getdata goes in 14.
    pixels = list(getattr(region, "get_flattened_data", region.getdata)())
    if not pixels:
        return 0.0
    buckets = Counter((r >> 3, g >> 3, b >> 3) for r, g, b in pixels)
    (qr, qg, qb), _ = buckets.most_common(1)[0]
    base = (qr << 3, qg << 3, qb << 3)
    far = sum(
        1
        for r, g, b in pixels
        if abs(r - base[0]) + abs(g - base[1]) + abs(b - base[2]) > 48
    )
    return far / len(pixels)


def quic_summary(log_path):
    try:
        with open(log_path, encoding="utf-8", errors="replace") as handle:
            lines = handle.readlines()
    except OSError:
        return "no log"
    quic = [l for l in lines if re.search(r"quic|http/3|\bh3\b|alt-svc", l, re.I)]
    ours = [l for l in lines if "com.caneisubirats.erp" in l]
    out = f"{len(lines)} log lines, {len(ours)} from the app, {len(quic)} mention QUIC/HTTP-3"
    for line in quic[:6]:
        out += "\n      " + line.strip()[:220]
    return out


def judge_selftest(out_dir, family):
    """Return a list of (row, failures) for one device."""
    results_path = os.path.join(out_dir, f"{family}-selftest", "results.json")
    if not os.path.exists(results_path):
        return [(f"{family}: no results.json — the self-test never finished", ["missing"])]
    with open(results_path, encoding="utf-8") as handle:
        data = json.load(handle)
    rows = []
    for item in data.get("tabs", []):
        failures = []
        if item.get("status") != "finished":
            failures.append(f"status={item.get('status')} ({item.get('code') or item.get('phase')})")
        if not item.get("login"):
            failures.append("no sign-in form")
        if int(item.get("text", -1)) < MIN_TEXT:
            failures.append(f"text={item.get('text')}")
        if int(item.get("ms", 10**9)) > MAX_MS:
            failures.append(f"{item.get('ms')} ms > {MAX_MS}")
        shot = os.path.join(out_dir, f"{family}-{item.get('index', 0):02d}-{item.get('tab')}.png")
        if os.path.exists(shot):
            ink = ink_ratio(shot)
            if ink < MIN_INK:
                failures.append(f"screen is blank (ink {ink:.3f})")
            ink_text = f"{ink:.3f}"
        else:
            failures.append("no screenshot")
            ink_text = "-"
        row = (
            f"{family:6} {item.get('tab', '?'):12} {item.get('status', '?'):9} "
            f"{int(item.get('ms', 0)):6} ms  login={str(bool(item.get('login'))):5} "
            f"text={int(item.get('text', -1)):5}  ink={ink_text:6} path={item.get('path', '')}"
        )
        rows.append((row, failures))
    if not rows:
        rows.append((f"{family}: results.json lists no tabs", ["empty"]))
    return rows


def judge_baseline(out_dir, family):
    shot = os.path.join(out_dir, f"{family}-01-baseline.png")
    if not os.path.exists(shot):
        return [(f"{family}: no baseline screenshot", ["missing"])]
    ink = ink_ratio(shot)
    failures = [] if ink >= MIN_INK else [f"screen is blank (ink {ink:.3f})"]
    return [(f"{family:6} first tab after 30 s   ink={ink:.3f}", failures)]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("out_dir")
    parser.add_argument("--mode", default="selftest", choices=["selftest", "baseline"])
    args = parser.parse_args()

    families = sorted(
        {os.path.basename(p).split("-device.txt")[0] for p in glob.glob(os.path.join(args.out_dir, "*-device.txt"))}
    )
    if not families:
        print("✗ The gate ran on no device at all.")
        return 1

    runtime = open(os.path.join(args.out_dir, "runtime.txt")).read().strip() if os.path.exists(
        os.path.join(args.out_dir, "runtime.txt")
    ) else "?"
    print(f"Runtime: {runtime}")

    failed = False
    for family in families:
        device = open(os.path.join(args.out_dir, f"{family}-device.txt")).read().strip()
        print(f"\n{family}: {device}")
        judged = (
            judge_selftest(args.out_dir, family)
            if args.mode == "selftest"
            else judge_baseline(args.out_dir, family)
        )
        for row, failures in judged:
            mark = "✓" if not failures else "✗"
            print(f"  {mark} {row}")
            for failure in failures:
                print(f"      → {failure}")
            failed = failed or bool(failures)
        print("  network: " + quic_summary(os.path.join(args.out_dir, f"{family}-log.txt")))

    print("\n" + ("✗ GATE FAILED — not every tab showed a page." if failed else "✓ Every tab showed a page."))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
