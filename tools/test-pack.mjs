/*
 * Host-side checks for the Resource Pack zip builder and the generated SD
 * install manifest.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {inflateRawSync} from "node:zlib";
import {parseArgs, writePackZip} from "./pack.mjs";

globalThis.__BEDROPFS_CORE_API__ = {};
const {validateSdcardManifest} = await import("../src/kaihen/sdinstall.mjs");

function readZipEntries(buffer) {
    let eocd = buffer.length - 22;
    while (eocd >= 0 && buffer.readUInt32LE(eocd) !== 0x06054b50) {
        eocd--;
    }
    assert.ok(eocd >= 0, "zip end-of-central-directory record is present");
    const count = buffer.readUInt16LE(eocd + 10);
    let offset = buffer.readUInt32LE(eocd + 16);
    const entries = new Map();
    for (let index = 0; index < count; index++) {
        assert.equal(buffer.readUInt32LE(offset), 0x02014b50);
        const method = buffer.readUInt16LE(offset + 10);
        const compressedSize = buffer.readUInt32LE(offset + 20);
        const nameLength = buffer.readUInt16LE(offset + 28);
        const extraLength = buffer.readUInt16LE(offset + 30);
        const commentLength = buffer.readUInt16LE(offset + 32);
        const localOffset = buffer.readUInt32LE(offset + 42);
        const name = buffer.toString("utf8", offset + 46, offset + 46 + nameLength);
        assert.equal(buffer.readUInt32LE(localOffset), 0x04034b50);
        const localNameLength = buffer.readUInt16LE(localOffset + 26);
        const localExtraLength = buffer.readUInt16LE(localOffset + 28);
        const dataStart = localOffset + 30 + localNameLength + localExtraLength;
        const compressed = buffer.subarray(dataStart, dataStart + compressedSize);
        entries.set(name, method === 8 ? inflateRawSync(compressed) : compressed);
        offset += 46 + nameLength + extraLength + commentLength;
    }
    return entries;
}

const parsed = parseArgs(["--pack-dir", "pack", "--sdcard-dir", "card",
    "--output", "out.zip"]);
assert.equal(parsed.packDir, path.resolve("pack"));
assert.equal(parsed.sdcardDir, path.resolve("card"));
assert.equal(parsed.output, path.resolve("out.zip"));
assert.throws(() => parseArgs(["--pack-dir", "pack"]), /Usage/);
assert.throws(() => parseArgs(["--output", "out.zip", "--bogus"]), /Unknown option/);
assert.equal(parseArgs(["--help"]).help, true);

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bedropfs-pack-"));

try {
    const packDir = path.join(tempRoot, "pack");
    const sdcardDir = path.join(tempRoot, "card");
    const output = path.join(tempRoot, "release", "pack.zip");
    fs.mkdirSync(path.join(packDir, "hbui"), {recursive: true});
    fs.mkdirSync(path.join(sdcardDir, "kaihen", "bin", "ro"), {recursive: true});
    fs.mkdirSync(path.join(sdcardDir, "switch"), {recursive: true});
    fs.writeFileSync(path.join(packDir, "manifest.json"), "{}\n");
    fs.writeFileSync(path.join(packDir, "content.zipe"), "zip");
    fs.writeFileSync(path.join(packDir, "hbui", "main.js"), "// runner\n");
    fs.writeFileSync(path.join(sdcardDir, "kaihen", "bin", "ro", "main"), "ro-bytes");
    fs.writeFileSync(path.join(sdcardDir, "switch", "hpak.nro"), "hpak-bytes");

    const result = writePackZip({packDir, sdcardDir, output});
    assert.equal(result.entries, 6);
    const entries = readZipEntries(fs.readFileSync(output));
    assert.equal(entries.get("hbui/main.js").toString("utf8"), "// runner\n");
    assert.equal(entries.get("sdcard/kaihen/bin/ro/main").toString("utf8"), "ro-bytes");
    assert.equal(entries.get("sdcard/switch/hpak.nro").toString("utf8"), "hpak-bytes");
    const manifest = validateSdcardManifest(JSON.parse(entries.get("bedropfs-sdcard.json").toString("utf8")));
    assert.deepEqual(manifest.files.map(item => item.path), [
        "/kaihen/bin/ro/main",
        "/switch/hpak.nro"
    ]);
    assert.deepEqual(manifest.files.map(item => item.source), [
        "sdcard/kaihen/bin/ro/main",
        "sdcard/switch/hpak.nro"
    ]);
    assert.deepEqual(manifest.files.map(item => item.size), [8, 10]);

    const noSdOutput = path.join(tempRoot, "no-sd.zip");
    writePackZip({packDir, sdcardDir: "", output: noSdOutput});
    const plain = readZipEntries(fs.readFileSync(noSdOutput));
    assert.equal(plain.has("bedropfs-sdcard.json"), false);
    assert.equal(plain.size, 3);

    fs.writeFileSync(path.join(packDir, "bedropfs-sdcard.json"), "conflict");
    assert.throws(() => writePackZip({packDir, sdcardDir, output}), /conflicts/);

    const emptyCard = path.join(tempRoot, "empty-card");
    assert.throws(() => writePackZip({packDir, sdcardDir: emptyCard, output}),
                  /SD directory not found/);
} finally {
    fs.rmSync(tempRoot, {recursive: true, force: true});
}

console.log("pack tests passed");
