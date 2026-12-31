# bedROP-fs — bedropfs for the bedROP payload runner

bedropfs is a port of the fsp-srv privilege-escalation payload to the bedROP
payload runner (Minecraft Bedrock 1.26.62, Switch 1 edition on Switch 2). The
runner exposes the primitive contract (`log`, `read8/32/64`, `write8/32/64`,
`call_rop`, `malloc`, `free`), so the core carries over unchanged. The seam is
`src/core/offsets.js`.

## Status

| Piece | State |
| --- | --- |
| Core exploit code (IPC, waves, discovery, promotion, cleanup) | Ported and working |
| `src/core/offsets.js` | Replaced with Minecraft 1.26.62 sdk-NSO offsets + startup signature check |
| SVC stubs (CreateThread/StartThread/ExitThread/priority/core-mask/CloseHandle/WaitSync/WaitForAddress/SignalToAddress) | Resolved from the 1.26.62 sdk NSO |
| `F_Tick` (GetSystemTick) | `mrs x0, cntpct_el0; ret` at `sdk+0x140db0` |
| `F_Sleep` | Raw `svc #0x0B` stub at `sdk+0x1755b4` |
| `GADGET_MEMCPY` | Taken from the runner's existing `memcpy_addr` |
| `SM_Initialize` / `SM_GetService` / `F_FindMount` | Resolved from the 1.26.62 sdk NSO |
| `IPC_SEND_DISPATCHER` | Resolved from the 1.26.62 sdk NSO |
| `GADGET_LOAD_TABLE` / `CALL4` / `SAVE_RESULT` / `LONGJMP` / `SETB` | Resolved from the 1.26.62 sdk NSO |
| kaiHEN SD files | 1.0.0 manifest sizes in `src/kaihen/state.mjs`; pack manifest installation streams files from the Resource Pack `user0:` folder to SD after promotion and before kaiHEN, and `tools/stage-sd.mjs` stages a directory from the PC in the manual flow |
| `persist/` | Only `chain-entry.mjs` (combined bedropFS + kaiHEN entry) and the pure-JS `compress_stage.js` decoder are kept; legacy Civ VII save files are not included. Minecraft auto-run persistence is built by `tools/persist-build.mjs` into the existing Payload runner resource pack |

## Port notes

- Save mount is `user0` on Minecraft (upstream used `save`).
- `SM_GetService` takes an explicit name length on this sdk.
- Thread scheduling is taken from the current thread (`F_CurrentThread` + the
  handle at `Thread+0x1B0`) instead of the thread-manager list.
- `F_WaitForAddress` / `F_SignalToAddress` must point at the real `svc #0x34` /
  `svc #0x35` stubs (`sdk+0x17588c` / `sdk+0x175774`), not the condvar
  `svc #0x1c` / `svc #0x1d` calls.
- W1 (bottleneck) delay is tuned for Minecraft's fsp-srv: the 64 KiB read
  finishes in ~0.4–1.1 ms, so its `roleDelays[1]` is 3.2 ms to stay in flight
  across the guard window (`margin >= 300 µs`).
- Save data recovery on a bad state: delete Minecraft save data → HOME
  Options → check corrupt data/redownload → local 26.62 update → first boot
  takes a while for the UI to appear.
- Semi-untethered persistence (`tools/persist.mjs`): the bedROP Payload runner
  pack already loads each Minecraft launch. The installer leaves its `main.js`
  alone and adds `hbui/bedropfs-runner.js` + `hbui/bedropfs-persist.js` plus an
  `hbui/index.html` that loads them. The patched runner decodes the bundled
  `persist/chain-entry.mjs` (bedropfs promotion then kaiHEN) and evals it in the
  same scope as a PC payload, while keeping the original Civ VII save installer
  files under `persist/` untouched as legacy reference. `tools/pack.mjs` can add
  an SD-root directory to the Resource Pack ZIP under `sdcard/` with a
  `bedropfs-sdcard.json` manifest; after promotion the chain installs those files
  to the SD card before checking the kaiHEN manifest. See
  [PERSISTENCE.md](PERSISTENCE.md). No cold-boot CFW is involved: after a reboot
  Minecraft still has to be opened once to run the userland exploit, and kaiHEN
  lasts until power-off.

## Build / send

```
npm install
npm run build
npm run send -- <console-ip>        # bedROP loader listens on 9026
```

`tools/send.mjs` works against the bedROP loader unchanged (same port, same
half-close protocol).

## Safety

Read `BRICK_RISKS.md` before any console run. Failed waves write 18 bytes at
unknown fsp-srv heap addresses. The abort guards, heap-counter checks and
cleanup verdicts carry over, but the risk is not zero. Hard reboot (hold
power 15 s) is the safe exit after an unsafe/unknown state.

## Upstream

See `README.md`, `HOW_IT_WORKS.md`, `LICENSE`, `THIRD_PARTY_NOTICES.md` — the
core carries over from ItsNerisma/CivSwitchFS (MIT). The ns2jb-derived code
remains GPL-2.0 as noted upstream.
