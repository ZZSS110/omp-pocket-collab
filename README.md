# OMP Pocket

English · [简体中文](README.zh-CN.md)

Join the same running [Oh My Pi (OMP)](https://github.com/can1357/oh-my-pi) session from Android while continuing to use OMP on the host. This is the public host plugin repository. You do not need an OMP fork.

## Install the host plugin

Use a normal terminal on the Linux or WSL host. This release targets the official standalone OMP **19.4.9** and uses its bundled runtime; no separate Node.js installation is needed.

```bash
omp plugin install 'https://github.com/ZZSS110/omp-pocket-collab.git#host-plugin'
```

No GitHub sign-in is needed on the host. The same command switches an existing local-archive install to the Git update source. Then reopen OMP. [Host release and optional installer](https://github.com/ZZSS110/omp-pocket-collab/releases/tag/v0.6.0-beta.8).

## Connect your phone

1. In OMP, run `/pocket login https://your-relay.example` with your compatible HTTPS relay address. If it is already configured, use `/pocket login`. Enter the credentials only when prompted.
2. Open [OMP Pocket for Android](https://github.com/ZZSS110/omp-pocket/releases/tag/v0.6.0-beta.7) (Android 12 or newer; GitHub repository access required to download the APK). Sign in to the same relay and account, then select this host.
3. Back in OMP, run `/pocket auto on` and select and confirm this phone.

**Live collaboration.** For a new session, run `omp-pocket` in the project's terminal if you installed the optional shortcut. The native Git install does not create that shortcut. If it is missing, run `/pocket auto launch` in OMP, then copy the command it prints into the project's terminal. The launcher requires stock OMP 19.4.9. Open the session on the Android home screen. Pairing does not automatically share sessions already started with plain `omp`.

**Saved history.** Run `/pocket history on` once on the host and confirm the selected phone, then open **Saved history** in the app. This is a read-only view of supported sessions in the default OMP archive (`~/.omp/agent/sessions`). There is no need to launch a live session. Custom archive layouts are not supported in this release.

## Update or sign out

```bash
omp plugin upgrade omp-pocket
```

Reopen OMP to load the updated plugin. The update does not restart running sessions. Use `/pocket status` to check the host connection or `/pocket logout` to disconnect this host and revoke its Pocket phone access without closing local sessions.

## License and upstream

[Apache-2.0](LICENSE) · [Notices](NOTICE). This project builds on [OMP Mobile](https://github.com/Rinai-R/omp-mobile); its `/mobile` documentation describes a different plugin and is not the installation guide for OMP Pocket.
