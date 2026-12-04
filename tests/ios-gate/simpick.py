#!/usr/bin/env python3
"""Pick the simulator runtime and device types the iOS gate runs on.

    simpick.py runtime <min-major>          -> runtime identifier, or ""
    simpick.py device <runtime-id> iphone   -> device type identifier, or ""
    simpick.py device <runtime-id> ipad     -> device type identifier, or ""

Reads `xcrun simctl list runtimes -j` on stdin.

THE NEWEST iOS, NOT THE ONE THAT HAPPENS TO BE INSTALLED. App Review tests on
the newest system — 1.1 (15) and 1.1 (16) were both rejected on 27.0 — and
this shell had never once been launched on it. A gate that quietly falls back
to an older runtime would be green for exactly the reason the reviews were not.

The devices are App Review's own: iPhone 17 Pro Max (1.1 (16)) and iPad Air
13-inch (M3) (1.1 (15)), with the nearest same-family model as a fallback when a
runtime does not ship that exact one.
"""
import json
import re
import sys


def version_tuple(text):
    return tuple(int(part) for part in re.findall(r"\d+", text or "0")[:3])


def ios_runtimes(data):
    for runtime in data.get("runtimes", []):
        ident = runtime.get("identifier", "")
        if runtime.get("platform") not in (None, "iOS") or ".iOS-" not in ident:
            continue
        if not runtime.get("isAvailable", False):
            continue
        yield runtime


def pick_runtime(data, minimum):
    best = None
    for runtime in ios_runtimes(data):
        version = version_tuple(runtime.get("version"))
        if not version or version[0] < minimum:
            continue
        if best is None or version > best[0]:
            best = (version, runtime["identifier"])
    return best[1] if best else ""


PREFERRED = {
    "iphone": [r"^iPhone 17 Pro Max$", r"Pro Max", r"^iPhone"],
    "ipad": [r"^iPad Air 13-inch \(M3\)$", r"^iPad Air 13-inch", r"^iPad Air", r"^iPad"],
}


def pick_device(data, runtime_id, family):
    runtime = next((r for r in ios_runtimes(data) if r["identifier"] == runtime_id), None)
    if runtime is None:
        return ""
    types = runtime.get("supportedDeviceTypes", [])
    for pattern in PREFERRED[family]:
        matches = [t for t in types if re.search(pattern, t.get("name", ""))]
        if matches:
            # Lists are oldest-first; the last match is the newest model.
            return matches[-1]["identifier"]
    return ""


def main(argv):
    data = json.load(sys.stdin)
    if len(argv) >= 3 and argv[1] == "runtime":
        print(pick_runtime(data, int(argv[2])))
    elif len(argv) >= 4 and argv[1] == "device":
        print(pick_device(data, argv[2], argv[3]))
    else:
        print(__doc__, file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
