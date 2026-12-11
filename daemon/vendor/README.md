`dsh-remote-host.mjs` is the Host side of ds-harness-remote's relay (device pairing, the
relay control connection and its Noise IK channel), bundled from
[liguobao/ds-harness-remote](https://github.com/liguobao/ds-harness-remote) at commit
ea1c0925f8be825a5f5afac32ad2d0b2c699f7f7 with `bun build --target=node --format=esm` over an
entry that re-exports `HostPairing`, `HostServerConnection`, `ConnectionController`,
`IdentityStore`, `HostServerApi`, `ServerCredentialStore` and `SafeLogger` from
`packages/plugin/src`, and `createEvent`, `createRpcError`, `createRpcResponse` and
`MAX_SECURE_MESSAGE_BYTES` from `@dsh-remote/protocol`. Not edited here; see
`LICENSE.dsh-remote` (MIT).

`qrcode-generator.mjs` is the **unmodified** `dist/qrcode.mjs` from the MIT-licensed
`qrcode-generator@2.0.4` npm tarball pinned by `daemon/package-lock.json`. It lets
standalone OMP run this checkout without npm or downloads (Bun already implements
`ws`). See `LICENSE.qrcode-generator`. When updating it, validate the tarball
against the lockfile's SHA-512 and copy that one module and its license.

The separate dsh-remote-host-guarded.mjs is a Pocket-modified derivative with room-bound response/event delivery checks; only the unguarded dsh-remote-host.mjs is unmodified upstream bytes. BUNDLED-TRANSITIVE-NOTICES.txt applies to both. See ../UPSTREAM-SOURCES.md.
