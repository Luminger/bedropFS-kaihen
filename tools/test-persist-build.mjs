/*
 * Host-side checks for the Minecraft resource-pack persistence build:
 * runner/index patching, stage decoding, payload size limits, and a dry run of the
 * generated install/uninstall payloads against a fake runner filesystem.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import * as acorn from "acorn";
import {
    buildPersistentImage,
    encodeStage,
    extractDecoder,
    MAX_LOADER_BYTES,
    PACK_ROOT,
    patchIndexHtml,
    patchRunnerMain
} from "./persist-build.mjs";
import {parseArgs} from "./persist.mjs";
import {ROOT} from "./bundle.mjs";

const FIXTURE_RUNNER = [
    "(async function () {",
    "        function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }",
    "        function delete_file(path) { return path; }",
    "        function commitSaveData(mount) { return mount; }",
    "        function remote_js_loader() {}",
    "        async function log(message) { return message; }",
    "        await log(\"BedROP 1.1 by teseting. Thanks to Gezine for the original exploit and safenut for the custom panorama & in game UI\");",
    "        await log(\"Remote JS Loader starting...\");",
    "        remote_js_loader();",
    "})();",
    ""
].join("\r\n");
const FIXTURE_INDEX = "<!doctype html>\r\n<html>\r\n  <head>\r\n" +
    "    <script defer=\"defer\" src=\"/hbui/main.js\"></script>\r\n" +
    "  </head>\r\n</html>\r\n";
const COMPRESS_STAGE = fs.readFileSync(path.join(ROOT, "persist/compress_stage.js"), "utf8");
const DECODER = extractDecoder(COMPRESS_STAGE);

function isAscii(text) {
    for (let index = 0; index < text.length; index++) {
        if (text.charCodeAt(index) > 0x7f) {
            return false;
        }
    }

    return true;
}

function parseScript(source, label) {
    acorn.parse(source, {ecmaVersion: "latest", sourceType: "script"});
    assert.ok(source.length > 0, label + " should not be empty");
}

function decodeWithJsDecoder(stage) {
    const context = {};

    vm.createContext(context);
    vm.runInContext("var decodeStage = function (text) {" + DECODER +
        "\nreturn str(inflate(B64(text))); };", context);
    return context.decodeStage(stage);
}

function makeFakeRunner(files) {
    const handles = new Map();
    const writes = [];
    const commits = [];
    const mem = new Uint8Array(0x11000);
    const base = 0x1000;
    let nextHandle = 1n;
    const sandbox = {
        log: async function () {},
        fopen(target, mode) {
            if (mode === "rb") {
                return files.has(target) ? nextHandle++ : 0n;
            }

            if (mode === "wb") {
                const handle = nextHandle++;

                handles.set(handle, {path: target, parts: []});
                writes.push(target);
                return handle;
            }

            throw new Error("unexpected fopen mode " + mode);
        },
        fwrite(pointer, size, count, handle) {
            const entry = handles.get(handle);

            assert.ok(entry, "fwrite handle must be open");
            const length = Number(size) * Number(count);
            const start = Number(pointer) - base;

            entry.parts.push(Buffer.from(mem.subarray(start, start + length)));
            return BigInt(count);
        },
        fclose(handle) {
            const entry = handles.get(handle);

            if (entry) {
                files.set(entry.path, Buffer.concat(entry.parts));
                handles.delete(handle);
            }

            return 0;
        },
        malloc(size) {
            assert.ok(Number(size) <= 0x10000);
            return BigInt(base);
        },
        free() {},
        write8(address, value) {
            mem[Number(address) - base] = Number(value);
        },
        delete_file(target) {
            return files.delete(target) ? 0n : 1n;
        },
        commitSaveData(mount) {
            commits.push(mount);
            return 0n;
        }
    };

    return {sandbox, files, writes, commits};
}

// --- patchRunnerMain / patchIndexHtml ---
const patchedRunner = patchRunnerMain(FIXTURE_RUNNER, DECODER);

assert.ok(patchedRunner.includes("async function __bedropfsAutoRun()"));
assert.ok(patchedRunner.includes("await __bedropfsAutoRun();"));
assert.ok(patchedRunner.includes("await eval(source);"));
assert.ok(patchedRunner.includes("delete_file(\"user0:/minecraftpe/resource_init_lock\");"));
assert.ok(!patchedRunner.includes("        await log(\"Remote JS Loader starting...\");\r\n        remote_js_loader();\r\n"));
parseScript(patchedRunner, "patched runner");
assert.throws(() => patchRunnerMain("no anchor here", DECODER), /anchor is missing/);
assert.throws(() => patchRunnerMain(FIXTURE_RUNNER + FIXTURE_RUNNER, DECODER), /anchors|ambiguous/);

const patchedIndex = patchIndexHtml(FIXTURE_INDEX);

assert.ok(patchedIndex.indexOf("/hbui/bedropfs-persist.js") <
    patchedIndex.indexOf("/hbui/bedropfs-runner.js"));
assert.ok(!patchedIndex.includes("src=\"/hbui/main.js\""));
assert.throws(() => patchIndexHtml("<html></html>"), /script tag/);
assert.throws(() => patchIndexHtml(patchedIndex), /already contains/);

// --- Stage encode/decode round trip with the pure-JS decoder used on-console ---
const sampleSource = "(async () => {\n    await log(\"PERSIST: sample\");\n})();\n";
const sampleStage = encodeStage(sampleSource);

assert.equal(decodeWithJsDecoder(sampleStage), sampleSource);

// --- parseArgs ---
const buildOnly = parseArgs(["--build-only"]);

assert.equal(buildOnly.buildOnly, true);
assert.equal(buildOnly.host, "");
const uninstallArgs = parseArgs(["192.168.1.20", "--uninstall", "--yes", "--no-build"]);

assert.equal(uninstallArgs.host, "192.168.1.20");
assert.equal(uninstallArgs.uninstall, true);
assert.equal(uninstallArgs.assumedYes, true);
assert.equal(uninstallArgs.rebuild, false);
assert.throws(() => parseArgs(["192.168.1.20", "--uninstall", "--yes", "--no-build", "--runner-main", "x"]),
              /require a rebuild/);

// --- Full build against fixtures, then dry-run the install/uninstall payloads ---
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bedropfs-persist-"));

try {
    const fixtureDir = path.join(tempRoot, "pack");
    const outputDir = path.join(tempRoot, "out");

    fs.mkdirSync(fixtureDir, {recursive: true});
    const fixtureMain = path.join(fixtureDir, "main.js");
    const fixtureIndex = path.join(fixtureDir, "index.html");

    fs.writeFileSync(fixtureMain, FIXTURE_RUNNER, "utf8");
    fs.writeFileSync(fixtureIndex, FIXTURE_INDEX, "utf8");

    const built = await buildPersistentImage({
        runnerMain: fixtureMain,
        runnerIndex: fixtureIndex,
        outputDir,
        quiet: true
    });

    assert.equal(built.manifest.profile, "bedropfs-minecraft-1.26.62");
    assert.ok(built.chainSource.includes("PERSIST: starting bedropfs promotion"));
    assert.ok(built.chainSource.includes("PERSIST: promotion retained a session"));
    assert.ok(built.chainSource.includes("PERSIST: kaiHEN chain returned"));
    assert.ok(built.chainSource.includes("globalThis.__KH_MODE"));
    assert.ok(built.chainSource.includes("SD install:"));
    assert.ok(built.chainSource.includes("bedropfs-sdcard.json"));
    assert.ok(built.installPayload.length < MAX_LOADER_BYTES);
    assert.ok(built.uninstallPayload.length < MAX_LOADER_BYTES);
    assert.ok(isAscii(built.installPayload));
    assert.ok(isAscii(built.uninstallPayload));
    assert.equal(decodeWithJsDecoder(built.stage), built.chainSource);
    parseScript(built.chainSource, "chain source");
    parseScript(built.installPayload, "install payload");
    parseScript(built.uninstallPayload, "uninstall payload");
    parseScript(built.runnerSource, "built runner");
    assert.equal(fs.readFileSync(path.join(outputDir, "index.original.html"), "utf8"), FIXTURE_INDEX);
    assert.equal(fs.readFileSync(path.join(outputDir, "bedropfs-persist.js"), "utf8"), built.persistSource);

    const packMain = PACK_ROOT + "/hbui/main.js";
    const packIndex = PACK_ROOT + "/hbui/index.html";
    const files = new Map([
        [packMain, Buffer.from(FIXTURE_RUNNER, "utf8")],
        [packIndex, Buffer.from(FIXTURE_INDEX, "utf8")]
    ]);
    const fake = makeFakeRunner(files);

    await vm.runInNewContext(built.installPayload, fake.sandbox);
    assert.equal(files.get(packMain).toString("utf8"), FIXTURE_RUNNER, "main.js must stay untouched");
    assert.equal(files.get(packIndex).toString("utf8"), built.patchedIndex);
    assert.equal(files.get(PACK_ROOT + "/hbui/bedropfs-runner.js").toString("utf8"), built.runnerSource);
    assert.equal(files.get(PACK_ROOT + "/hbui/bedropfs-persist.js").toString("utf8"), built.persistSource);
    assert.equal(files.get(PACK_ROOT + "/hbui/index.before-bedropfs.html").toString("utf8"), FIXTURE_INDEX);
    assert.equal(JSON.parse(files.get(PACK_ROOT + "/bedropfs-persist.json").toString("utf8")).version,
                 built.manifest.version);
    assert.equal(fake.writes[fake.writes.length - 1], packIndex, "index.html must be written last");
    assert.deepEqual(fake.commits, ["user0"]);

    await vm.runInNewContext(built.uninstallPayload, fake.sandbox);
    assert.equal(files.get(packMain).toString("utf8"), FIXTURE_RUNNER, "main.js must survive uninstall");
    assert.equal(files.get(packIndex).toString("utf8"), FIXTURE_INDEX);
    assert.ok(!files.has(PACK_ROOT + "/hbui/bedropfs-runner.js"));
    assert.ok(!files.has(PACK_ROOT + "/hbui/bedropfs-persist.js"));
    assert.ok(!files.has(PACK_ROOT + "/hbui/index.before-bedropfs.html"));
    assert.ok(!files.has(PACK_ROOT + "/bedropfs-persist.json"));
    assert.deepEqual(fake.commits, ["user0", "user0"]);
} finally {
    fs.rmSync(tempRoot, {recursive: true, force: true});
}

// --- Optional real-runner sanity check when the sibling bedROP payload source is present ---
const localRunner = path.join(ROOT, "..", "bedROP", "payload", "hbui", "main.js");

if (fs.existsSync(localRunner)) {
    const source = fs.readFileSync(localRunner, "utf8");
    const patched = patchRunnerMain(source, DECODER);

    parseScript(patched, "patched real bedROP runner");
}

console.log("persist-build tests passed");
