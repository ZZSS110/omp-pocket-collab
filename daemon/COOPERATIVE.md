# Live collaboration in this OMP Mobile fork

This is a separate function of the existing, authenticated OMP Mobile daemon. It neither opens a second OMP session nor mirrors a terminal. The original interactive TUI stays the writer. By design it does **not** mint public links, call `my.omp.sh`, speak OMP's official Collab WebSocket protocol, send keystrokes/commands, or invoke the upstream `/takeover` endpoint.

## Two authorizations, one device pairing

1. Register the mobile and host against the **same private** [DSH Remote relay](https://github.com/liguobao/ds-harness-remote/blob/66568a349efb566629ebba0f06acc1b6a2346dc3/apps/server/README.md). OMP Mobile already supports account/password sign-in on account-only servers. Credentialed devices reconnect with their saved identities; repeat pairing per session is not necessary. Do not use the default public URL. The open self-host server does not implement every hosted pairing endpoint: an anonymous QR/code error does not imply an account login failed.
2. The operator opts interactive TUI sessions into discoverability with [the live extension](../omp-live-extension/README.md). A paired phone can list metadata, then attach to an exact instance and generation. **Leaving** drops just that phone's access; it does not stop the desktop process, revoke other devices or disable the host's eligibility for a later join. A desktop opt-out withdraws the instance and invalidates grants. Removing a device from the DSH account is different from leaving one session.

The new feature reuses the Apache-2.0 OMP Mobile client/daemon and its existing MIT DSH host/client transport. It does not incorporate the separate AGPL-licensed DSH Go application's code. The generic upstream OMP Mobile APIs still have their original, much broader machine permissions. This path is NOT a sandbox for devices allowed to use those independent machine features. Only pair your own trusted phone.

## Boundaries

- The DSH `ConnectionController` validates a Noise-secured channel plus the peer's pinned public key. Only its router factory supplies `peerDeviceId` and `connectionId`. The host connection is outbound to the configured DSH relay. The new routes intercept the existing encrypted `omp.http.open` tunnel; a Tailscale/direct client, loopback caller, daemon bearer, self-asserted identity, or imitation relay header cannot invoke them. The legacy generic tunnel is **not** a fallback for this namespace.
- Each grant belongs to a particular phone, Noise connection, OMP instance, generation and access level. An inactive grant expires after 45 seconds; the normal snapshot poll refreshes it. Device loss, tunnel replacement or parent daemon shutdown ends local access; in-flight already admitted text cannot be retracted. A lost reply is not a reason to automatically resubmit.
- A short, owner-only local IPC path is required. The server reads 0600 `<instance>.json` descriptors and owner-only `<instance>.sock` sockets under 0700 `~/.omp-mobile/live`, optionally overridden *on both sides* by an absolute `OMP_MOBILE_LIVE_DIR`. A file/URL/path from a phone is never a routing target. A local user who can already act as the OMP process account is trusted. Windows named pipes are not implemented.
- On an account-only DSH deployment, revoke a device in **the server's device administration** (current self-host code uses `DELETE /api/v1/account/devices/:id` with the administrator's account session). Do not assume the hosted membership revoke endpoint exists on every self-host build. If the daemon's membership revoke command reports failure, finish revocation from the account dashboard. A cooperative local revocation closes its active grants immediately, but is not an account deletion.

## Wire contract

Discovery: the relay-accessed `/hello` advertises `cooperative-live-v1`. Other builds may omit it. All responses to share, prompt and snapshot requests are unlisted, per-device responses sent inside the encrypted DSH stream. These are virtual daemon paths, not routes to configure on the VPS's web proxy.

| Method + virtual path | Purpose |
| --- | --- |
| GET `/collab/live` | `{version:1,sessions:[{instanceId,generation,sessionId,title,busy,access,canSend,attached}]}`. Metadata only, no daemon keys, capabilities or transcript. |
| POST `/collab/live/:id/attach` | JSON `{generation,access?}`. Allowed: `view` or `prompt`; omitted uses the host's policy. Returns `{version:1,instanceId,generation,grant,access,canSend}`. |
| GET `/collab/live/:id/snapshot?generation=N` | With grant header. Returns a bounded text snapshot: `{version:1,instanceId,generation,revision,busy,access,canSend,messages}`; at most 24 user/assistant messages, each at most 2,000 characters. |
| POST `/collab/live/:id/prompt` | With grant header; JSON `{generation,id,text}`, where `id` is a lowercase UUID for this submission. Ordinary text only, max 4,000 characters, no slash/shell commands. Returns 202 and `{version:1,id,state}`. If acknowledgement is unknown, inspect the transcript, never automatically create a new submission. |
| POST `/collab/live/:id/detach` | With grant header; JSON `{generation}`. Drops this lease only. |

Send the grant only as `X-OMP-Collab-Grant`, not in a query string. On 403/409/410, distinguish denied or read-only access, stale selection, busy host and gone session using the `code` field; refresh the list to resolve a stale generation. `dropped` means a known refusal, not a queued turn. A device does not get output after a terminal switches to a new generation just because it knew the predecessor grant.

## Local verification

```sh
node --test daemon/test/cooperative-live.test.mjs daemon/test/relay.test.mjs daemon/test/relay-login.test.mjs
# On a normal Linux machine, require actual Unix-socket tests rather than skipping when bind is denied:
OMP_LIVE_REQUIRE_UNIX=1 node --test daemon/test/cooperative-live.test.mjs
```

The daemon tests use fixture device identities and no model. The in-memory fixture is a programmatic dependency passed only by tests; it cannot be enabled by a mobile request, CLI option or environment variable. Separate real-socket fixtures exercise private IPC where the OS allows it. No local single-user daemon test alone verifies a deployed VPS, actual phone or a full production Noise pairing.
