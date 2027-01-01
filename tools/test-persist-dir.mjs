/*
 * Host-side checks for writing the persistence installer's files into a local
 * unpacked Payload runner resource-pack directory.
 */

import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {installDirectory, loadArtifacts, parseArgs} from "./persist-dir.mjs";
import {ROOT} from "./bundle.mjs";
import {PAYLOAD_VERSION} from "../src/version.mjs";

// --- parseArgs ---
const args = parseArgs(["pack"]);

assert.equal(args.packDir, "pack");
assert.equal(args.rebuild, true);
const noBuild = parseArgs(["pack", "--no-build"]);

assert.equal(noBuild.rebuild, false);
assert.throws(() => parseArgs([]), /Usage/);
assert.throws(() => parseArgs(["a", "b"]), /Usage/);
assert.throws(() => parseArgs(["pack", "--bogus"]), /Unknown option/);
assert.throws(() => parseArgs(["pack", "--no-build", "--runner-main", "x"]), /require a rebuild/);
assert.throws(() => parseArgs(["pack", "--no-build", "--debug-payload"]), /require a rebuild/);

// --- install against the committed dist/persist artifacts ---
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bedropfs-persist-dir-"));

try {
    const packDir = path.join(tempRoot, "pack");
    const mainPath = path.join(packDir, "hbui", "main.js");

    fs.mkdirSync(path.dirname(mainPath), {recursive: true});
    fs.writeFileSync(mainPath, "// fixture runner\n", "utf8");
    const originalManifest = {
        format_version: 2,
        header: {
            name: "Payload runner",
            description: "Payload runner pack",
            uuid: "555251d1-365e-45ea-a334-ec71dd3d0f0c",
            version: [0, 0, 1],
            min_engine_version: [1, 26, 50]
        },
        modules: [{
            description: "Payload runner pack",
            type: "resources",
            uuid: "a41c65ca-f10d-4338-b559-8ee98d50d572",
            version: [0, 0, 1]
        }]
    };

    fs.writeFileSync(path.join(packDir, "manifest.json"),
                     JSON.stringify(originalManifest) + "\n", "utf8");

    const artifacts = await loadArtifacts();
    const cli = spawnSync(process.execPath,
                          [path.join(ROOT, "tools/persist-dir.mjs"), packDir, "--no-build"],
                          {encoding: "utf8"});

    assert.equal(cli.status, 0, cli.stderr);

    const payload = fs.readFileSync(path.join(ROOT, "dist/persist/install-payload.js"), "utf8");
    const entries = JSON.parse(payload.match(/var FILES = (\[.*?\]);/s)[1]);

    for (const [name, encoded] of entries) {
        assert.equal(fs.readFileSync(path.join(packDir, name), "utf8"),
                     Buffer.from(encoded, "base64").toString("utf8"), name);
    }

    const finalIndex = JSON.parse(payload.match(/var FINAL_INDEX = ("(?:[^"\\]|\\.)*");/s)[1]);

    assert.equal(fs.readFileSync(path.join(packDir, "hbui/index.html"), "utf8"),
                 Buffer.from(finalIndex, "base64").toString("utf8"));
    assert.equal(fs.readFileSync(mainPath, "utf8"), "// fixture runner\n");
    const pack = JSON.parse(fs.readFileSync(path.join(packDir, "manifest.json"), "utf8"));

    assert.equal(pack.header.name, "bedropFS-kaihen");
    assert.equal(pack.header.description,
                 "bedROP Payload runner with bedropFS and kaiHEN scripts for Minecraft on Switch 2.");
    const releaseVersion = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"))
        .version.split(".").map(Number);

    assert.deepEqual(pack.header.version, releaseVersion);
    assert.equal(artifacts.manifest.version,
                 "bedropfs-" + releaseVersion.join(".") + "+kaihen-v" + PAYLOAD_VERSION);
    assert.equal(pack.header.uuid, originalManifest.header.uuid);
    assert.deepEqual(pack.header.min_engine_version, originalManifest.header.min_engine_version);
    assert.equal(pack.modules[0].uuid, originalManifest.modules[0].uuid);
    assert.equal(pack.modules[0].description, pack.header.description);
    assert.deepEqual(pack.modules[0].version, pack.header.version);
    const marker = JSON.parse(fs.readFileSync(path.join(packDir, "bedropfs-persist.json"), "utf8"));

    assert.equal(marker.version, artifacts.manifest.version);
    assert.equal(marker.profile, artifacts.manifest.profile);
    assert.equal(marker.installPayloadBytes, undefined);

    fs.rmSync(mainPath, {force: true});
    await assert.rejects(() => installDirectory(packDir, artifacts), /runner pack not found/);
    fs.writeFileSync(mainPath, "// fixture runner\n", "utf8");
    fs.writeFileSync(path.join(packDir, "manifest.json"), "{}\n", "utf8");
    await assert.rejects(() => installDirectory(packDir, artifacts), /header and module UUIDs/);
} finally {
    fs.rmSync(tempRoot, {recursive: true, force: true});
}

console.log("persist-dir tests passed");
