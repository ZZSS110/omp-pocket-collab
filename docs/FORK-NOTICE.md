# OMP Pocket Collab: fork provenance and distribution

This source is a modified fork, **not an official OMP Mobile or Oh My Pi release**. It is based on Rinai-R/omp-mobile tag [v0.9.3](https://github.com/Rinai-R/omp-mobile/releases/tag/v0.9.3), commit `375bd754a577d02e0c2336f68e4edca4ca1f8f7a`, upstream tree `478dd6fabb614a5ca94920065c806814ed081e63`. The original [LICENSE](../LICENSE) (Apache-2.0), [NOTICE](../NOTICE) and all bundled third-party notices remain applicable and unaltered. Fork contributors do not claim authorship of upstream code.

Fork changes concern the live OMP extension, paired-device admission and in-process session routing, the Android app identity/connection defaults/live machine picker and guest room, package discovery, tests and documentation. The private root package installs the two extension entries together. The app does not install updates from the upstream release channel. Original tool controls, icons and source references do not imply upstream endorses this build.

The original upstream automated Android/npm/Release workflow was replaced with a **read-only, manually dispatched verification-only workflow**. Import, push, pull request and tag events in this fork do not invoke CI; no workflow publishes npm packages, creates releases, or deploys a VPS. The source handoff itself makes none of those changes. For tagged upstream history and its original workflow see the pinned commit above.

For a machine with the upstream tag available, a source patch generated from this tree can be applied on a **new branch** based exactly on that tag (with a clean working tree):

```sh
git switch -c pocket-collab v0.9.3
git am /path/to/OMP-Pocket-Collab.patch
```

Then follow the [setup and test instructions](cooperative-live.zh-CN.md). Do not apply the patch to an old stopped session's dirty worktree. Signing credentials, Android SDK/Gradle caches, node_modules, device tokens and user session data are never part of the source patch.
