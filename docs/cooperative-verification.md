# Fork verification and limits

The base is the [official OMP Mobile v0.9.3 tag](FORK-NOTICE.md); evidence below is for the **new fork**, not the earlier OMP Pocket v0.3 Android app. No model account, DSH account credentials, personal OMP process or user VPS was used.

| Check | Result in the build environment | What it shows |
|---|---|---|
| Fresh non-root Linux host, empty HOME and clean checkout; no `node`, `npm`, `bun` on PATH | Passed using the official OMP 19.4.9 Linux x64 standalone (embedded Bun 1.4.5) | Read-only `--check`, actual OMP plugin link, detached daemon, authenticated loopback `/status`, view-only opt-in and idempotent rerun preserving PID/relay. No external relay or existing accounts used. |
| Embedded Bun: QR, relay, relay-login and the modelled two-phone collaboration test | 23 passed | The vendored QR file matches the SHA-512-verified npm tarball. The endpoints/peers are test fixtures, not a phone paired to a production server. |
| `npm test` (daemon) | 243 passed; 4 OS-gated Unix socket cases skipped | Existing daemon behavior plus paired identity and cooperative route/lease checks, including the vendored DSH connection controller |
| `npm test` (Android JS) | 272 passed | App behavior and actual React guest screen interactions with synthetic native host primitives and relay transport |
| `node --test omp-live-extension/test/*.test.mjs integration/*.test.mjs` | 9 passed; 2 Unix socket cases skipped | Both OMP extension entries load under one manifest; scoped grants, ordinary prompts, two observers, continued desktop use, future sessions under explicit persistent consent, read-only and revocation |
| `npm run typecheck` | Passed | TypeScript checks for the forked app |
| Kernel binding of a local filesystem Unix socket | **Unavailable here** (`listen EPERM`) | No successful native AF_UNIX run is claimed. The runnable production-transport tests are included. |
| A real phone paired to a real self-hosted relay and actual OMP | **Not verified by these local tests** | The handoff is not a configured or live deployment to anyone's infrastructure. |

The in-memory branch uses the real OMP extension/NDJSON protocol parser, real daemon admission/router and real mobile TypeScript client. It models the **local socket transport, on-disk IPC security checks, already-authenticated peer contexts and OMP runtime**. The restricted environment does not turn these simulations into a native-socket or public-relay claim. The Android React interactions do not emulate Android OS components; packaging/signature checks, if delivered with an APK, are separate.

To reproduce the host migration smoke on a disposable Linux test account, from a clean checkout run `bash scripts/test-host-runtime.sh /absolute/path/to/omp`. It creates a separate temporary HOME, masks system JS tools, uses loopback only and refuses to start if port 7390 is occupied. For an existing deployment use **`bash scripts/install-collab.sh --check`**, not the smoke script.

OS-backed Unix IPC could not be tested with embedded Bun in this build sandbox either (the kernel denied AF_UNIX; Bun reported “Failed to listen”). The fresh-install smoke and modelled test above do not substitute for end-to-end phone validation.

For a developer test on the intended Linux/macOS host, after `npm ci --ignore-scripts`, require **all OS-backed IPC tests** (no silent skip) before opening it to your own phone:

```sh
OMP_LIVE_REQUIRE_UNIX=1 node --test daemon/test/cooperative-live.test.mjs omp-live-extension/test/*.test.mjs integration/*.test.mjs
```

Then use the [one-minute desktop/phone acceptance flow](cooperative-live.zh-CN.md#本机验收不需要模型密钥). The phone must never fall back from the live collaboration room to the legacy takeover controls.
