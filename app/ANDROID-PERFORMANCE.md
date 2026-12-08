# Android release / frame pacing

The collaboration preview now targets **Android 12 (API 31) or newer**. The package ID stays `dev.omppocket.collab`; keep the previous signing key to allow updates. Removing old Android support is a compatibility choice, not evidence of an FPS speedup.

Scrolling and sheet movement use native scrolling/Reanimated's display-clock timing. The app no longer sends per-gesture refresh hints from JS or writes/resets the Android window's refresh-rate preference when a 450 ms timer expires. The display/OS, user-selected refresh mode and power settings still determine the actual refresh rate; the app does not lock it to 60, 90 or 120 Hz. The removed glass renderer is excluded from Android native module registration, not just hidden in the UI. No R8 setting or animation-duration system setting was changed.

## Verify the artifact (offline)

After building the ARM64 release, run from the repository root:

```sh
python3 app/scripts/check-release-apk.py path/to/release.apk --aapt2 "$ANDROID_HOME/build-tools/36.0.0/aapt2"
```

The check reads the APK's compiled manifest, ABI, embedded Hermes bytecode, uncompressed native libraries, library baseline profiles and DEX. Verify signing separately with `apksigner verify --verbose --print-certs` and compare the certificate with the prior release.

## Compare perceived lag on a real phone

Use a release build, the same device, display refresh option, power mode and conversation. Warm each build once. For a reproducible comparison, perform the same sequence on both: scroll a long paused transcript for 10 seconds, open/close the composer sheet, then switch tabs and switch back. Keep live network/model output out of the scrolling run; test streaming separately.

```sh
adb shell dumpsys gfxinfo dev.omppocket.collab reset
# Perform the interaction now, then immediately:
adb shell dumpsys gfxinfo dev.omppocket.collab framestats > pocket-frames.txt
```

Compare total frames, Android's reported janky-frame percentage and 90th/95th-percentile frame times for each run. Repeat at least three times per build and compare medians; warm-up, thermal throttling and system overlays can distort a single run. Do not infer input-to-display latency or a fixed FPS from one window's raw frame count. This reads the app's rendering stats, not the transcript.

[Android SDK: dumpsys gfxinfo](https://developer.android.com/tools/dumpsys#gfxinfo) · [Android: slow rendering](https://developer.android.com/topic/performance/vitals/render)
