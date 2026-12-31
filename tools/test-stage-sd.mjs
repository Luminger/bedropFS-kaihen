/*
 * Host-side checks for the manual SD staging tool's argument parsing, directory
 * walk, and chunked payload size.
 */

import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {MAX_PAYLOAD_BYTES, buildPayload, ROOT} from "./bundle.mjs";
import {collectSdcardFiles, parseArgs} from "./stage-sd.mjs";

const parsed = parseArgs(["192.168.1.50", "card", "--port", "9027",
    "--chunk-size", "1024", "--dry-run"]);

assert.equal(parsed.host, "192.168.1.50");
assert.equal(parsed.port, 9027);
assert.equal(parsed.chunkSize, 1024);
assert.equal(parsed.dryRun, true);
assert.equal(parsed.directory, path.resolve("card"));
assert.throws(() => parseArgs(["host"]), /Usage/);
assert.throws(() => parseArgs(["host", "dir", "--bogus"]), /Unknown option/);
assert.throws(() => parseArgs(["host", "dir", "--port", "0"]), /Invalid value/);
assert.throws(() => parseArgs(["host", "dir", "--port", "70000"]), /Invalid port/);
assert.throws(() => parseArgs(["host", "dir", "--chunk-size"]), /Missing value/);

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bedropfs-stage-sd-"));

try {
    const card = path.join(tempRoot, "card");
    fs.mkdirSync(path.join(card, "kaihen", "bin", "ro"), {recursive: true});
    fs.mkdirSync(path.join(card, "switch"), {recursive: true});
    fs.writeFileSync(path.join(card, "kaihen", "bin", "ro", "main"), "ro");
    fs.writeFileSync(path.join(card, "hbmenu.nro"), "menu");
    fs.writeFileSync(path.join(card, "switch", "hpak.nro"), "hpak");

    const files = collectSdcardFiles(card);
    assert.deepEqual(files.map(file => file.path), [
        "/hbmenu.nro",
        "/kaihen/bin/ro/main",
        "/switch/hpak.nro"
    ]);
    assert.equal(files[1].size, 2);

    const built = await buildPayload({entry: path.join(ROOT, "src/stage-sd.js")});
    const chunk = Buffer.alloc(64 * 1024).toString("base64");
    const command = JSON.stringify({action: "chunk", name: "/a", offset: 0, data: chunk});
    const sendSize = built.bytes + command.length + 64;
    assert.ok(sendSize < MAX_PAYLOAD_BYTES,
              "default 64 KiB chunk fits the 500 KB runner limit");

    const cli = spawnSync(process.execPath,
                          [path.join(ROOT, "tools/stage-sd.mjs"), "127.0.0.1", card,
                              "--dry-run", "--chunk-size", "1024"],
                          {encoding: "utf8"});
    assert.equal(cli.status, 0, cli.stderr || cli.stdout);
    assert.match(cli.stdout, /staged \/hbmenu\.nro/);
    assert.match(cli.stdout, /staged \/switch\/hpak\.nro/);
} finally {
    fs.rmSync(tempRoot, {recursive: true, force: true});
}

console.log("stage-sd tests passed");
