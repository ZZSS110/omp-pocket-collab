# Fork verification and limits

The base is the [official OMP Mobile v0.9.3 tag](FORK-NOTICE.md); evidence below is for the **new fork**, not the earlier OMP Pocket v0.3 Android app. No model account, DSH account credentials, personal OMP process or user VPS was used.

| Check | Result in the build environment | What it shows |
|---|---|---|
| `npm test` (daemon) | 243 passed; 4 OS-gated Unix socket cases skipped | Existing daemon behavior plus paired identity and cooperative route/lease checks, including the vendored DSH connection controller |
| `npm test` (Android JS) | 272 passed | App behavior and actual React guest screen interactions with synthetic native host primitives and relay transport |
| `node --test omp-live-extension/test/*.test.mjs integration/*.test.mjs` | 9 passed; 2 Unix socket cases skipped | Both OMP extension entries load under one manifest; scoped grants, ordinary prompts, two observers, continued desktop use, future sessions under explicit persistent consent, read-only and revocation |
| `npm run typecheck` | Passed | TypeScript checks for the forked app |
| Kernel binding of a local filesystem Unix socket | **Unavailable here** (`listen EPERM`) | No successful native AF_UNIX run is claimed. The runnable production-transport tests are included. |
| A real phone paired to a real self-hosted relay and actual OMP | **Not verified by these local tests** | The handoff is not a configured or live deployment to anyone's infrastructure. |

The in-memory branch uses the real OMP extension/NDJSON protocol parser, real daemon admission/router and real mobile TypeScript client. It models the **local socket transport, on-disk IPC security checks, already-authenticated peer contexts and OMP runtime**. The restricted environment does not turn these simulations into a native-socket or public-relay claim. The Android React interactions do not emulate Android OS components; packaging/signature checks, if delivered with an APK, are separate.

On the intended Linux/macOS host, after `npm ci --ignore-scripts`, require **all OS-backed IPC tests** (no silent skip) before opening it to your own phone:

```sh
OMP_LIVE_REQUIRE_UNIX=1 node --test daemon/test/cooperative-live.test.mjs omp-live-extension/test/*.test.mjs integration/*.test.mjs
```

Then use the [one-minute desktop/phone acceptance flow](cooperative-live.zh-CN.md#本机验收不需要模型密钥). The phone must never fall back from the live collaboration room to the legacy takeover controls.
