#!/usr/bin/env python3
"""Offline checks for the Android 12+ arm64 release, using Android SDK aapt2."""
import argparse
import json
import re
import subprocess
import sys
from pathlib import Path
from zipfile import ZIP_STORED, ZipFile

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("apk", type=Path)
parser.add_argument("--aapt2", default="aapt2", help="path to Android SDK build-tools aapt2")
args = parser.parse_args()
cfg = json.loads((Path(__file__).resolve().parents[1] / "app.json").read_text())["expo"]
badging = subprocess.check_output([args.aapt2, "dump", "badging", str(args.apk)], text=True)
props = next(p[1]["android"] for p in cfg["plugins"] if isinstance(p, list) and p[0] == "expo-build-properties")
package = re.search(r"^package: name='([^']+)' versionCode='(\d+)'", badging, re.M)
sdk = re.search(r"^(?:minSdkVersion|sdkVersion):'(\d+)'", badging, re.M)
required = cfg["android"]
def check(ok, msg):
    if not ok:
        sys.exit("APK check failed: " + msg)

check(package and (package[1], int(package[2])) == (required["package"], required["versionCode"]), "package/versionCode mismatch")
check(sdk and int(sdk[1]) == props["minSdkVersion"] == 31, "expected installed manifest minSdk=31")
check(re.search(r"^native-code: 'arm64-v8a'\s*$", badging, re.M), "not the ARM64-only release")
check(not re.search(r"^application-debuggable\b", badging, re.M), "debuggable build")

with ZipFile(args.apk) as apk:
    libs = [f for f in apk.infolist() if f.filename.startswith("lib/") and f.filename.endswith(".so")]
    check(bool(libs) and all(f.compress_type == ZIP_STORED for f in libs), "native libraries should be mmap-friendly")
    bundle = apk.getinfo("assets/index.android.bundle")
    with apk.open(bundle) as js:
        check(bundle.compress_type == ZIP_STORED and js.read(8) == bytes.fromhex("c61fbc03c103191f"), "expected uncompressed compiled Hermes bundle")
    dex = [f for f in apk.namelist() if re.fullmatch(r"classes(?:\d+)?\.dex", f)]
    check(dex and not any(b"Lexpo/modules/ompglass/" in apk.read(f) for f in dex), "unused native glass renderer is present")
    for ext in ("prof", "profm"):
        check(apk.getinfo("assets/dexopt/baseline." + ext).file_size > 0, "missing bundled library baseline profile")
print(f"OK: {package[1]}, build {package[2]}, API {sdk[1]}+, ARM64, non-debuggable; stored Hermes and native libraries, baseline profile, no glass DEX.")
