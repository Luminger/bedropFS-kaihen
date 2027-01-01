# bedropFS (reworked)

Filesystem privilege escalation for the Nintendo Switch 2, through Minecraft Bedrock 1.26.62 (Switch 1 edition) and the bedROP payload runner.

bedropfs races `fsp-srv` heap allocations to rewrite a content-storage cache entry, then walks the resulting memory window to find the root filesystem object and its backends. All three stored PIDs are promoted to `1`, and the elevated session is exposed as `globalThis.fspSrv` for follow-up payloads.

> [!WARNING]
> Each failed wave writes path bytes at an unknown heap address. The exploit includes abort guards, heap-counter verification, and post-wave safety checks, but the risk is not zero. Read [BRICK_RISKS.md](BRICK_RISKS.md) for the failure states and when to hard reboot.

**New here?** Follow [TUTORIAL.md](TUTORIAL.md) for the step-by-step flow.

---

### Tested configuration

- Nintendo Switch 2, firmware **23.0.1**
- **Minecraft Bedrock 1.26.62**, Switch 1 edition (physical cartridge + local update)
- bedROP payload runner listening on port **9026**

---

### Requirements

- Node.js **24 or later** and npm
- The console in Minecraft with the bedROP payload runner at `Awaiting payload`

---

### Usage

Install dependencies once from this repository:

```bash
npm install
```

Build and send the payload:

```bash
npm run build
npm run send -- <console-ip>
# if it prints "ggs! you bedrop'd your switch 2", optionally stage SD files,
# then start kaiHEN:
npm run stage:sd -- <console-ip> <sd-directory>
node tools/send.mjs --entry src/kaihen.js <console-ip>
```

`<sd-directory>` is a directory laid out as the SD card root, for example an
extracted kaiHEN 1.0.0 release `sdcard/` tree with its `bootstrap.bin` placed at
`kaihen/bin/bootstrap.bin`. `npm run stage:sd` writes the files through the
promoted filesystem session; without an installed pack manifest, place the
kaiHEN 1.0.0 tree on the card in advance instead.

Wait for `=== HEN IS RUNNING ===`, then close Minecraft normally and hold **R** while opening a Switch 1 or Switch 2 game twice (the second launch opens hbmenu).

Payload output is streamed back over the same socket by the bedROP runner and can be saved with `--save-logs` or by teeing the output.

The exploit does not touch the screen or controller input; the game keeps its normal UI while the payload runs.

---

### Semi-untethered: no PC after install

The boot-persistent piece is Minecraft's existing **Payload runner** resource
pack (`user0:/games/com.mojang/resource_packs/payload/`). One install through the
running runner makes that pack auto-run bedropfs promotion and kaiHEN on every
Minecraft launch. HEN still lives in RAM and ends on power-off, so after each
boot you only open Minecraft `bedROCK` and press Play; no PC is needed.

```bash
# one-time install using the prebuilt artifacts in dist/persist/
# (console must be at "Awaiting payload" on the original runner)
npm run persist -- <console-ip> --yes --no-build

# uninstall / restore the original runner
npm run persist -- <console-ip> --uninstall --yes --no-build
```

Prebuilt `dist/persist/` artifacts are included, so `--no-build` is all you need
for install/uninstall. For a ready-to-install resource-pack ZIP of the patched
Payload runner, download `bedropfs-kaihen-payload.zip` from the
[Luminger/bedropFS-kaihen releases page](https://github.com/Luminger/bedropFS-kaihen/releases),
copy it to `sdmc:/QuickROP/` on the Switch sender, and select it in
[QuickROP](https://github.com/Luminger/QuickROP). The ZIP appears as `bedropFS-kaihen` in the
chooser; a save-write report does not prove the pack was activated. To write the same unpacked
pack directory locally, pass an existing Payload runner directory:

```bash
node tools/persist-dir.mjs <pack-dir> \
  --runner-main <path-to-bedROP/payload/hbui/main.js> \
  --runner-index <path-to-bedROP/payload/hbui/index.html>
```

To rebuild the persistence image after editing the payload or kaiHEN chain, pass
the bedROP Payload runner source explicitly:

```bash
node tools/persist-build.mjs --runner-main <path-to-bedROP/payload/hbui/main.js>
```

To build a distributable Resource Pack ZIP, optionally including an SD-root
directory that the console installs after promotion and before kaiHEN:

```bash
node tools/pack.mjs --pack-dir <unpacked-pack-dir> \
  --sdcard-dir <sd-directory> --output bedropfs-kaihen-payload.zip
```

The directory is stored under `sdcard/` in the ZIP, and `bedropfs-sdcard.json`
at the pack root lists every target path, size and SHA-256. The installed pack
does this automatically on the first launch. Release builds pin kaiHEN 1.0.0 and
include its SD tree and licenses.

The original `hbui/main.js` is never overwritten; the installer adds
`hbui/bedropfs-runner.js` and `hbui/bedropfs-persist.js`, repoints
`hbui/index.html` (backup kept), and commits `user0`. On each launch the patched
runner executes the compressed chain (`src/core.js` → `src/kaihen.js`) and, on
success or failure, restarts the original 9026 listener for optional PC
follow-ups/uninstall. Read [PERSISTENCE.md](PERSISTENCE.md) for the full flow,
requirements, what still needs one authorized connection, safety, and
reversibility. Legacy upstream Civ VII save-persistence files are not included;
only the chain entry and pure-JS stage decoder live under `persist/`.

---

### How it works

Read [HOW_IT_WORKS.md](HOW_IT_WORKS.md) for the exploit walkthrough, from cache-entry rewrite to PID promotion. The wave timing and all tunable constants are in [src/core/config.mjs](src/core/config.mjs). Port notes for this build are in [PORTING.md](PORTING.md).

---

### Follow-up payloads

After the exploit reports success, send follow-up payloads that use `globalThis.fspSrv` for filesystem operations. See [examples/user-storage.mjs](examples/user-storage.mjs):

```bash
npm run example:user-storage -- <console-ip>
```

---

### Troubleshooting

- **`ggs! you bedrop'd your switch 2`**: the exploit succeeded and the elevated session is available as `globalThis.fspSrv` for follow-up payloads.
- **`Cache alias readback is original` or `displaced`**: the copy did not confirm an alias at the configured marker. A safe retry keeps the same marker and allocation order. Three consecutive unusable readbacks stop the run.
- **`STATE IS SAFE TO RESTART`**: cleanup verified that workers stopped, the candidate cache is safe or retired, `/hole` is gone, tracked allocations were released, all PID writes were restored, and no retained endpoint is active. No known hazard forces a hard reboot before shutting down, but the hard reboot stays the lowest-risk exit, and the next run needs it anyway for a fresh heap.
- **`STATE IS UNSAFE`**: do not close the game or reboot normally. Hard reboot by holding the power button for 15 seconds. See [the hard reboot explanation](BRICK_RISKS.md#why-a-hard-reboot-is-the-safe-option-here).
- **`STATE IS UNKNOWN`**: cleanup could not be verified. Treat it as unsafe and hard reboot as described above.

If several runs stop at the same stage or memory discovery cannot find an address, restart Minecraft and the bedROP runner setup so the game gets a fresh heap and save state, then send the payload again.

---

### Credits

- **[Teseting/Falsidge](https://github.com/falsidge/bedROP)**: original Minecraft entrypoint (BedropFS)
- **[Gezine/CivSwitch](https://github.com/Gezine/CivSwitch)**: original userland exploit
- **[pepsipu/ns2jb](https://gitlab.com/pepsipu/ns2jb)**: original FS exploit
- **Slapah/CivSwitch**: first working ns2jb port
- **[Kurumuz/ns2jb](https://gitlab.com/kurumuz/ns2jb)**: improved version of ns2jb
- **Alula**: improved FS acquisition advice
- **Nerisma**: CivSwitchFS rework
- **Solanum**: new heap grooming techniques
- **Ave**: ported kaiHEN to Civ7

---

### License

The original code in this repository is distributed under the MIT license. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for detailed notices and credits.
