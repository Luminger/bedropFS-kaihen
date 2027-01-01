# bedropFS (reworked) — Step-by-step tutorial

This guide walks from a fresh PC + console setup to a semi-untethered boot flow
with **no PC after the one-time install**. It uses Minecraft Bedrock's existing
bedROP Payload runner; it does not install custom firmware.

> **Risk first:** read [BRICK_RISKS.md](BRICK_RISKS.md). If the log says
> `STATE IS UNSAFE` or `STATE IS UNKNOWN`, hard reboot immediately: hold **Power
> for 15 seconds**, then power back on normally.

---

## 1. What you need

- Nintendo Switch 2 on firmware **23.0.1**
- **Minecraft Bedrock 1.26.62**, Switch 1 edition (physical cartridge + local update)
- The **bedROCK** Minecraft save and its **Payload runner** resource pack already
  installed, so launching bedROCK shows `Awaiting payload at <ip>:9026`
- kaiHEN 1.0.0 files on the SD card (`kaihen/bin/*`, `kaihen/lib/*`, `hbmenu.nro`,
  etc.); the card must stay inserted. The release pack ZIP includes them and
  installs them automatically, or you can stage a directory with `npm run stage:sd`.
- A PC with **Node.js 20 or later** on the same network as the console
- The console's local IP address (Switch: System Settings → Internet →
  Connection Status)

In the commands below, replace `<console-ip>` with that address, for example
`192.168.1.50`.

---

## 2. First run from the PC (no persistence yet)

### 2.1 Build the payloads on the PC

```bash
npm install
npm run build
```

### 2.2 Start the runner on the console

1. Power on the console normally.
2. Open **Minecraft**, load the **bedROCK** world, and press **Play**.
3. Wait until the screen shows:

```text
Awaiting payload at <console-ip>:9026
```

### 2.3 Run bedropFS

On the PC:

```bash
node tools/send.mjs <console-ip>
```

Watch the console/log output. A successful run ends with:

```text
ggs! you bedrop'd your switch 2 in <time> s, :D
```

If it fails safely, it prints `STATE IS SAFE TO RESTART`; simply run the payload
again after restarting the game (fresh heap). If it prints `STATE IS UNSAFE` or
`STATE IS UNKNOWN`, hard reboot (hold Power 15 seconds) before trying again.

### 2.4 Stage SD files if needed

The release Resource Pack ZIP includes the kaiHEN 1.0.0 SD tree and installs it
automatically after promotion. In the direct PC flow, or to replace individual
files, stage a directory laid out as the SD card root before starting kaiHEN:

```bash
npm run stage:sd -- <console-ip> <sd-directory>
```

To place the official 1.0.0 release files in `<sd-directory>`, copy its
`sdcard/` contents to the directory root and put the release root
`bootstrap.bin` at `kaihen/bin/bootstrap.bin`.

### 2.5 Start kaiHEN

Once `ggs!` has appeared, send the kaiHEN payload:

```bash
node tools/send.mjs --entry src/kaihen.js <console-ip>
```

Wait for:

```text
=== HEN IS RUNNING ===
```

Then close Minecraft **normally**, and hold **R** while opening a Switch 1 or
Switch 2 game twice: the first launch records the game's signing policy, the
second opens **hbmenu**. HEN stays active until the console restarts or powers
off.

---

## 3. One-time semi-untethered install (no PC after this)

The installer patches Minecraft's existing **Payload runner** resource pack
inside Minecraft's `user0:` save data. Once installed, every fresh boot only needs
you to open Minecraft bedROCK and press Play — no PC required. No NAND/system
save is written, and the original `hbui/main.js` is left untouched.

1. On the console, make sure the runner is showing `Awaiting payload at
   <console-ip>:9026` again (close and reopen Minecraft if needed).
2. On the PC, run:

```bash
node tools/persist.mjs <console-ip> --yes --no-build
```

The prebuilt `dist/persist/` image is already included in this repository. The
tool writes the auto-run scripts into `user0:/games/com.mojang/resource_packs/payload/`,
restores/completes the install, and prints:

```text
persist install: OK version=bedropfs-0.1.3+kaihen-v7
```

3. Close Minecraft normally.

### Every boot from now on

1. Power on the console normally (stock boot).
2. Open **Minecraft bedROCK** and press **Play**.
3. The patched runner auto-runs bedropFS, installs any SD files listed by the
pack, and then starts kaiHEN. You should see:

```text
bedropfs auto-run ...: starting bedropfs + kaiHEN
PERSIST: starting bedropfs promotion (auto-run, no PC) - kaiHEN payload v7
...
ggs! you bedrop'd your switch 2 in <time> s, :D
PERSIST: promotion retained a session; starting kaiHEN
KH: SD install: ... written, ... unchanged (... files)
=== HEN IS RUNNING ===
bedropfs auto-run: chain finished
```

4. Close Minecraft normally, then hold **R** while opening a Switch 1/2 game
   twice to open hbmenu.

If the auto-run hits `STATE IS UNSAFE` / `STATE IS UNKNOWN`, hold **Power for 15
seconds** to hard reboot, then launch Minecraft bedROCK again; it retries
automatically. The failed auto-run leaves the 9026 listener available as a PC
fallback.

---

## 4. Uninstall / restore the stock runner

While the runner is showing `Awaiting payload`:

```bash
node tools/persist.mjs <console-ip> --uninstall --yes --no-build
```

Then restart Minecraft. Alternatively, disable the `Payload runner` global
resource pack in Minecraft's Settings → Global Resources without a PC.

---

## 5. Rebuilding persistence after changing the code

The prebuilt `dist/persist/` artifacts need no runner source. If you change the
exploit, kaiHEN, or the persistence hook, rebuild the image with the bedROP
Payload runner's `hbui/main.js` from your bedROP installation:

```bash
node tools/persist-build.mjs --runner-main <path-to-bedROP/payload/hbui/main.js>
```

Then reinstall the updated persistence using the command in section 3. To build a
release ZIP with the SD files included, run:

```bash
node tools/pack.mjs --pack-dir <unpacked-pack-dir> \
  --sdcard-dir <sd-directory> --output bedropfs-kaihen-payload.zip
```

---

## 6. Follow-up payloads and diagnostics

After a successful run, follow-up payloads can use `globalThis.fspSrv`. Example:

```bash
npm run example:user-storage -- <console-ip>
```

- `README.md` — quick reference and credits
- `PERSISTENCE.md` — detailed persistence flow, requirements, and reversibility
- `HOW_IT_WORKS.md` — technical explanation of the exploit
- `BRICK_RISKS.md` — failure states and safe reboot rules
- `THIRD_PARTY_NOTICES.md` — third-party licenses and credits
