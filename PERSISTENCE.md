# Semi-untethered use (no PC after install)

bedropfs normally needs a PC after every boot: open Minecraft `bedROCK` until the
bedROP runner shows `Awaiting payload`, then send `dist/core.js` and `src/kaihen.js`.
The persistence installer removes the PC from that loop.

It does **not** create a cold-boot custom firmware. This is still a userland
`fsp-srv` exploit running inside Minecraft:

- HEN (kaiHEN) lives in RAM only and ends when the console powers off or restarts.
- After every boot/power cycle, launch Minecraft `bedROCK` once to trigger the
  exploit. That launch now runs bedropfs + kaiHEN automatically, with no PC.
- No new boot-time privilege or NAND write is invented. The SD card with the
  kaiHEN files must stay inserted.

---

## What the existing persistence tooling was

The older Civ VII save-trigger persistence files from upstream CivSwitchFS are not
included here; they target `save:/saves/Single/XSTRIG.Civ7Save`, Civ VII SDK offsets,
and browser primitives that do not apply to Minecraft Bedrock. Only
`persist/chain-entry.mjs` (the combined bedropFS + kaiHEN entry) and
`persist/compress_stage.js` (the pure-JS stage decoder) are kept under `persist/`.

The boot-persistent piece bedROP already has is the **Payload runner resource
pack** in Minecraft's own save data:

```
user0:/games/com.mojang/resource_packs/payload/
  manifest.json
  hbui/index.html
  hbui/main.js      <- bedROP runner: V8 primitives, then TCP listener on 9026
```

Minecraft loads that pack on every launch and runs `hbui/main.js`, which waits
for a network payload on port 9026. The missing piece was making that runner
execute the chain itself. This installer does exactly that, in place, without
touching bedropfs' exploit logic (`src/core/`) or kaiHEN's chain (`src/kaihen/`).

---

## What the installer changes

Built by `tools/persist-build.mjs`, installed by `tools/persist.mjs` through the
currently running runner (one authorized connection on port 9026):

1. `persist/chain-entry.mjs` is bundled by `tools/bundle.mjs` into one script:
   `runPromotion()` from `src/core.js`, a retention check on
   `globalThis.fspSrv` / `globalThis.fsMemory`, then `runKaihen()` from
   `src/kaihen.js` with the safe default skips (`dx`, `probes`).
2. That bundle is ASCII-normalised, deflate-raw compressed, and embedded as a
   base64 stage in `hbui/bedropfs-persist.js` (the stage is decoded on-console by
   the pure-JS inflate decoder from `persist/compress_stage.js`).
3. The original `hbui/main.js` is **left untouched**. A patched copy is written as
   `hbui/bedropfs-runner.js`: it is the same bedROP runner (same V8 exploit, same
   ROP setup, same socket helpers) with one injected hook before its final log
   lines. The hook:
   - clears `user0:/minecraftpe/resource_init_lock` and commits `user0`, matching
     what the runner does when it receives a PC payload;
   - decodes and directly `eval`s the embedded chain in the same scope, so the
     chain sees the runner's `log`, `read32/64`, `write32/64`, `call_rop`,
     `malloc/free`, `sdk_base`, `main_base`, `sleep` and file helpers;
   - on success, logs completion and restarts the original optional 9026
     listener (the same "Awaiting payload" state as after a manual send);
   - on decode/eval failure, logs the error and also restarts the original 9026
     listener, so one PC rescue connection remains possible.
4. `hbui/index.html` is repointed to load `bedropfs-persist.js` then
   `bedropfs-runner.js`. A backup of the original HTML is written to
   `hbui/index.before-bedropfs.html`.
5. A small `bedropfs-persist.json` marker records version/hashes. All files are
   written under the Payload runner pack's `user0:` folder, then
   `commitSaveData("user0")` is called.

Install write order is scripts and backup first, `hbui/index.html` last. No game
save, world, log, or system NAND save is modified.

---

## Requirements

- Node.js 20 or later.
- The console's existing Minecraft Bedrock 1.26.62 `bedROCK` setup with the
  **Payload runner** resource pack already active and showing
  `Awaiting payload at <ip>:9026` (the stock bedROP runner).
- kaiHEN 20261201 files already staged on the SD card (`/kaihen/bin/*`,
  `/kaihen/lib/*`, etc. — `src/kaihen/state.mjs` lists the manifest). If those
  files are missing, the chain fails at the kaiHEN SD check; copy the release
  `sdcard/` tree or use the existing helpers first.
- For rebuilding the installer: the bedROP payload runner source
  `main.js` and its `index.html` on this PC. The default lookup is
  `../bedROP/payload/hbui/main.js`, or pass
  `--runner-main <path>` / set `BEDROP_RUNNER_MAIN`. The built
  `dist/persist/` artifacts (including uninstall) are self-contained once built.

---

## Commands

The repository ships prebuilt `dist/persist/` artifacts, so installing or
uninstalling needs no runner source. One authorized connection is required; the
console must already be showing `Awaiting payload` from the runnable Payload
runner:

```powershell
# install using the prebuilt dist/persist/ artifacts
npm run persist -- <console-ip> --yes --no-build

# uninstall / restore the original runner
npm run persist -- <console-ip> --uninstall --yes --no-build
```

Without `--yes`, the tool prints the warning and asks you to type `yes`. It sends
one payload over 9026, waits for the completion marker, and never touches
`tools/send.mjs` or sends exploit payloads itself.

To rebuild the image from source (after changing the exploit, kaiHEN, or the
persistence hook), provide the bedROP Payload runner's `hbui/main.js`:

```powershell
node tools/persist-build.mjs --runner-main <path-to-bedROP/payload/hbui/main.js>
# outputs: dist/persist/{install-payload.js,uninstall-payload.js,bedropfs-runner.js,bedropfs-persist.js,index.html,index.original.html,manifest.json}
```

You can run uninstall whenever the runner shows `Awaiting payload` again: either
after a successful auto-run chain finishes (the optional listener restarts on
success), or after a failed auto-run falls back to the listener. As a no-PC
disable, you can also deactivate the `Payload runner` global resource pack in
Minecraft's Settings > Global Resources; the files stay in `user0:` until the
uninstall command restores/deletes them.

---

## Every-boot flow after install

1. Power on the console normally (stock boot). HEN is not running yet.
2. Insert the SD card if it is not already inserted. Open Minecraft, load
   `bedROCK`, press Play.
3. The patched Payload runner starts automatically. After its V8 setup it shows
   `bedropfs auto-run ...: starting bedropfs + kaiHEN`, then runs bedropfs
   promotion and kaiHEN:
   - `PERSIST: starting bedropfs promotion (auto-run, no PC) - kaiHEN payload v6`
   - bedropfs attempt/verdict logs
   - `PERSIST: promotion retained a session; starting kaiHEN`
   - `KH: ... === HEN IS RUNNING ===`
   - `bedropfs auto-run: chain finished` and the optional PC listener message
4. Close Minecraft normally. Hold **R** while opening a Switch 1/2 game twice:
   the first launch records the game's signing policy, the second opens hbmenu.
   (This is kaiHEN's normal flow; it is not automated further.)
5. HEN, LayeredFS, and plugins stay active until the console restarts or powers
   off. On the next boot, repeat from step 1 — no PC is involved.

If bedropfs reports `STATE IS UNSAFE`, `STATE IS UNKNOWN`, or the auto-run fails
before HEN, follow [BRICK_RISKS.md](BRICK_RISKS.md): hard reboot (hold power for
15 seconds) before trying again. The failed auto-run leaves the original 9026
listener running as a PC fallback.

---

## What still needs one connection to the console

- **Install**: the first `npm run persist -- <console-ip> --yes --no-build` writes
  the new files through the already-running original runner.
- **Uninstall**: `--uninstall --yes` while the runner is listening again (or
  deactivate the resource pack in Minecraft's UI without a PC).
- **PC rescue / manual follow-ups**: if auto-run fails, the original 9026 loader
  is restarted; `npm run send -- ...` still works as before and accepts the same
  payloads. After a successful auto-run, the listener is also restarted, so
  existing follow-up examples keep working.
- **Optional relay logs**: run on the PC only if you want logs streamed to
  `logs/`; it is not needed for auto-run.

---

## Reversibility

- Original `hbui/main.js` is never overwritten; it remains in the pack.
- Original `index.html` is backed up as `hbui/index.before-bedropfs.html` and is
  embedded in `dist/persist/uninstall-payload.js`.
- New files added: `hbui/bedropfs-runner.js`, `hbui/bedropfs-persist.js`,
  `hbui/index.before-bedropfs.html`, `bedropfs-persist.json`. Uninstall restores
  `index.html` and deletes exactly those files, then commits `user0`.
- No save data is deleted, no NAND/system save is written by the installer, and
  the exploit's own savedata scratch cleanup remains in `src/core/` untouched.
- Reinstalling is idempotent: the same file set is rewritten and `index.html` is
  replaced with the patched version; `main.js` stays intact.

---

## Troubleshooting

- **`bedROP Payload runner pack not found`**: the console is not on the
  bedROP/Minecraft runner or its pack path differs. Verify with a manual
  `npm run send -- ...` session that the runner is up; the installer refuses to
  write unless `user0:/games/com.mojang/resource_packs/payload/hbui/main.js`
  opens.
- **`bedropfs auto-run failed`**: the error is shown on-screen and in the
  optional listener; if promotion failed, hard reboot before another attempt.
  Check the SD card has the full kaiHEN 20261201 tree and that
  `/kaihen/kaihen-civswitch.json` (or `civswitchfs-skipcheck`) matches the
  installed release.
- **Minecraft still shows the old `Awaiting payload` after install**: the
  installer writes for the next launch; close and reopen Minecraft after the
  `persist install: OK` line.
- **Uninstall command cannot connect**: the runner is only listening at
  `Awaiting payload` (after auto-run finishes or on fallback). Open Minecraft
  and wait for that line; or deactivate the pack in Settings.
