# `persist/` contents

## Active Minecraft auto-run persistence

- `chain-entry.mjs` — combined entry bundled by `tools/persist-build.mjs`:
  bedropFS promotion (`src/core.js`) then kaiHEN (`src/kaihen.js`).
- `compress_stage.js` — vendored upstream module; only its `DECODER` string
  (pure-JS raw-deflate/base64 decoder) is extracted at build time and injected
  into the patched runner copy.
- `LICENSE` — upstream MIT notice for the vendored CivSwitch stage decoder.

The built artifacts live in `dist/persist/`:

- `bedropfs-runner.js` — patched copy of the bedROP Payload runner `main.js`
  with the auto-run hook.
- `bedropfs-persist.js` — `window.__bedropfsPersist` with the compressed chain
  stage (`deflate-base64`).
- `index.html` — resource-pack `hbui/index.html` loading the two scripts above.
- `index.original.html` — stock pack index kept for backup/uninstall.
- `chain-payload.js` — decoded chain source (debug/verification).
- `install-payload.js` / `uninstall-payload.js` — payloads sent once over port
  9026 by `tools/persist.mjs` while the runner is at `Awaiting payload`.
- `manifest.json` — version, hashes, and payload sizes.

The legacy Civ VII save-persistence files from upstream CivSwitchFS are not
included in this repository.

See [`../PERSISTENCE.md`](../PERSISTENCE.md) for the full user flow, safety notes,
and uninstall instructions.
