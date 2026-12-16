/**
 * Build the Minecraft resource-pack persistence image.
 *
 * The existing bedROP Payload runner pack (`user0:/games/com.mojang/resource_packs/payload`)
 * already starts inside Minecraft on every launch, but it only listens for a PC payload on
 * port 9026. This builder packages the combined bedropfs + kaiHEN chain into that pack:
 * the original `hbui/main.js` stays untouched, the patched runner copy runs the chain from
 * an embedded compressed stage after the runner's own primitives are ready, and a small
 * installer payload writes the files through the running runner.
 */

import {createHash} from "node:crypto";
import fs from "node:fs";
import {mkdir, readFile, writeFile} from "node:fs/promises";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {deflateRawSync, inflateRawSync} from "node:zlib";
import esbuild from "esbuild";
import {PAYLOAD_VERSION} from "../src/version.mjs";
import {buildPayload, ROOT} from "./bundle.mjs";

export const PERSIST_PROFILE = "bedropfs-minecraft-1.26.62";
export const PACK_ROOT = "user0:/games/com.mojang/resource_packs/payload";
export const MAX_LOADER_BYTES = 500_000;

const PERSIST_DIR = path.join(ROOT, "persist");
const CHAIN_ENTRY = path.join(PERSIST_DIR, "chain-entry.mjs");
const DECODER_PATH = path.join(PERSIST_DIR, "compress_stage.js");
const RUNNER_ANCHOR = "        await log(\"BedROP 1.1 by teseting. Thanks to Gezine for the original exploit and safenut for the custom panorama & in game UI\");";
const RUNNER_CALL = /        await log\("Remote JS Loader starting\.\.\."\);\r?\n        remote_js_loader\(\);[ \t]*\r?\n/;
const RUNNER_MAIN_SCRIPT = /([ \t]*)<script defer="defer" src="\/hbui\/main\.js"><\/script>/g;
const UNINSTALL_FILES = [
    "hbui/bedropfs-runner.js",
    "hbui/bedropfs-persist.js",
    "hbui/index.before-bedropfs.html",
    "bedropfs-persist.json"
];

function isAscii(text) {
    for (let index = 0; index < text.length; index++) {
        if (text.charCodeAt(index) > 0x7f) {
            return false;
        }
    }

    return true;
}

function sha256(value) {
    return createHash("sha256").update(value).digest("hex");
}

function asciiBase64(text) {
    return Buffer.from(text, "utf8").toString("base64");
}

function fileExists(filePath) {
    try {
        fs.accessSync(filePath, fs.constants.R_OK);
        return true;
    } catch {
        return false;
    }
}

async function readUtf8Exact(filePath, label) {
    const bytes = await readFile(filePath);
    const text = bytes.toString("utf8");

    if (!Buffer.from(text, "utf8").equals(bytes)) {
        throw new Error(label + " is not valid UTF-8: " + filePath);
    }

    return text;
}

/** Resolve the bedROP Payload runner main.js. The file is not vendored in this repo. */
export function resolveRunnerMain(options = {}) {
    if (options.runnerMain) {
        const explicit = path.resolve(options.runnerMain);

        if (!fileExists(explicit)) {
            throw new Error("Runner main.js not found: " + explicit);
        }

        return explicit;
    }

    const candidates = [
        process.env.BEDROP_RUNNER_MAIN || "",
        path.join(ROOT, "..", "bedROP", "payload", "hbui", "main.js"),
        path.join(PERSIST_DIR, "runner-main.js")
    ].filter(Boolean);

    for (const candidate of candidates) {
        const resolved = path.resolve(candidate);

        if (fileExists(resolved)) {
            return resolved;
        }
    }

    throw new Error("bedROP payload runner main.js not found. Pass --runner-main <path> " +
        "or set BEDROP_RUNNER_MAIN (expected ../bedROP/payload/hbui/main.js).");
}

/** Extract the pure-JS inflate/base64 decoder from the vendored stage compressor. */
export function extractDecoder(compressStageSource) {
    const match = compressStageSource.match(/const DECODER = `([\s\S]*?)`;/);

    if (!match) {
        throw new Error("Stage decoder not found in persist/compress_stage.js");
    }

    if (!isAscii(match[1])) {
        throw new Error("Stage decoder contains non-ASCII characters");
    }

    return match[1];
}

/** Inject the no-PC auto-run hook into the runner's main.js and redirect its final call. */
export function patchRunnerMain(source, decoderSource) {
    if (!isAscii(decoderSource)) {
        throw new Error("Stage decoder contains non-ASCII characters");
    }

    const anchorIndex = source.indexOf(RUNNER_ANCHOR);

    if (anchorIndex === -1 || source.indexOf(RUNNER_ANCHOR, anchorIndex + 1) !== -1) {
        throw new Error("bedROP runner main.js not recognized: log anchor is missing or ambiguous");
    }

    const callMatches = [...source.matchAll(new RegExp(RUNNER_CALL.source, "g"))];

    if (callMatches.length !== 1) {
        throw new Error("bedROP runner main.js not recognized: remote_js_loader call is missing or ambiguous");
    }

    const eol = source.includes("\r\n") ? "\r\n" : "\n";
    const autoRunCall = "        await __bedropfsAutoRun();" + eol;
    const fromAnchor = source.slice(anchorIndex);
    const replacedTail = fromAnchor.replace(RUNNER_CALL, autoRunCall);

    if (replacedTail === fromAnchor) {
        throw new Error("bedROP runner main.js patch target could not be replaced");
    }

    const hook = [
        "        var __bedropfsDecodeStage = (function () {",
        decoderSource,
        "            return function (text) {",
        "                return str(inflate(B64(text)));",
        "            };",
        "        })();",
        "",
        "        async function __bedropfsAutoRun() {",
        "            var persist = window.__bedropfsPersist;",
        "            if (!persist || typeof persist.stage !== \"string\" ||",
        "                persist.encoding !== \"deflate-base64\") {",
        "                await log(\"Remote JS Loader starting...\");",
        "                remote_js_loader();",
        "                return;",
        "            }",
        "            try {",
        "                delete_file(\"user0:/minecraftpe/resource_init_lock\");",
        "                commitSaveData(\"user0\");",
        "            } catch (error) {",
        "                await log(\"bedropfs auto-run: resource lock cleanup failed: \" +",
        "                    (error && error.message ? error.message : error));",
        "            }",
        "            var source;",
        "            try {",
        "                source = __bedropfsDecodeStage(persist.stage);",
        "                await log(\"bedropfs auto-run \" + (persist.version || \"\") +",
        "                    \": starting bedropfs + kaiHEN (\" + source.length + \" chars)\");",
        "            } catch (error) {",
        "                await log(\"bedropfs auto-run: decode failed: \" +",
        "                    (error && error.message ? error.message : error));",
        "                await log(\"Remote JS Loader starting...\");",
        "                remote_js_loader();",
        "                return;",
        "            }",
        "            window.__bedropfsPersistResult = {ok: false,",
        "                version: persist.version || \"\", startedAt: Date.now()};",
        "            try {",
        "                await eval(source);",
        "                window.__bedropfsPersistResult.ok = true;",
        "                window.__bedropfsPersistResult.finishedAt = Date.now();",
        "                await log(\"bedropfs auto-run: chain finished\");",
        "            } catch (error) {",
        "                window.__bedropfsPersistResult.error = String(",
        "                    error && error.message ? error.message : error);",
        "                window.__bedropfsPersistResult.finishedAt = Date.now();",
        "                await log(\"bedropfs auto-run failed: \" +",
        "                    window.__bedropfsPersistResult.error);",
        "                if (error && error.stack) {",
        "                    await log(String(error.stack).slice(0, 500));",
        "                }",
        "                await log(\"Remote JS Loader starting...\");",
        "                remote_js_loader();",
        "                return;",
        "            }",
        "            await log(\"bedropfs auto-run: optional PC listener active\");",
        "            remote_js_loader();",
        "        }",
        "",
        ""
    ].join(eol);
    const patched = source.slice(0, anchorIndex) + hook + replacedTail;

    if (patched === source || !patched.includes("await __bedropfsAutoRun();") ||
        RUNNER_CALL.test(patched)) {
        throw new Error("bedROP runner main.js patch did not apply");
    }

    return patched;
}

/** Point the resource pack index at the auto-run scripts while leaving main.js in place. */
export function patchIndexHtml(source) {
    if (source.includes("bedropfs-persist.js") || source.includes("bedropfs-runner.js")) {
        throw new Error("bedROP runner index.html already contains persistence scripts");
    }

    const matches = [...source.matchAll(RUNNER_MAIN_SCRIPT)];

    if (matches.length !== 1) {
        throw new Error("bedROP runner index.html not recognized: main.js script tag is missing or ambiguous");
    }

    const eol = source.includes("\r\n") ? "\r\n" : "\n";

    return source.replace(RUNNER_MAIN_SCRIPT, (match, indent) =>
        indent + "<script defer=\"defer\" src=\"/hbui/bedropfs-persist.js\"></script>" + eol +
        indent + "<script defer=\"defer\" src=\"/hbui/bedropfs-runner.js\"></script>");
}

/** Compress an ASCII chain source into the base64 stage embedded in bedropfs-persist.js. */
export function encodeStage(source) {
    if (!source.length || !isAscii(source)) {
        throw new Error("Chain stage is empty or contains non-ASCII characters");
    }

    const compressed = deflateRawSync(Buffer.from(source, "ascii"), {level: 9});

    if (inflateRawSync(compressed).toString("ascii") !== source) {
        throw new Error("Stage compression round-trip failed");
    }

    return compressed.toString("base64");
}

/** Build the combined promotion + kaiHEN script that runs inside the runner's eval scope. */
export async function buildChainSource(options = {}) {
    const built = await buildPayload({
        entry: options.chainEntry || CHAIN_ENTRY,
        debug: options.debugPayload === true,
        minifyIdentifiers: options.minifyPayload !== false
    });
    const transformed = await esbuild.transform(built.payload, {
        loader: "js",
        target: "es2020",
        minifyWhitespace: options.debugPayload !== true,
        minifyIdentifiers: false,
        minifySyntax: false,
        charset: "ascii",
        legalComments: "none"
    });
    const source = transformed.code.trim() + "\n";

    if (!source.length || !isAscii(source)) {
        throw new Error("Chain payload is empty or contains non-ASCII characters");
    }

    return {
        source,
        bytes: Buffer.byteLength(source, "ascii"),
        payloadBytes: built.bytes,
        identifiersMinified: built.identifiersMinified,
        fullMinified: built.minified
    };
}

function buildInstallPayload(files, finalIndexBase64, version) {
    const list = JSON.stringify(files);

    return `(async function () {
    var PACK = ${JSON.stringify(PACK_ROOT)};
    var VERSION = ${JSON.stringify(version)};
    var FILES = ${list};
    var FINAL_INDEX = ${JSON.stringify(finalIndexBase64)};
    var B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    function persistCString(text) {
        if (typeof alloc_string === "function") return alloc_string(text);
        var addr = malloc(text.length + 1);
        for (var i = 0; i < text.length; i++) write8(addr + BigInt(i), BigInt(text.charCodeAt(i)));
        write8(addr + BigInt(text.length), 0n);
        return addr;
    }
    function persistFopen(name, mode) {
        if (typeof fopen === "function") return fopen(name, mode);
        var a = persistCString(name), b = persistCString(mode);
        var h = call_rop(sdk_base + 0x56de90n, a, b);
        free(a); free(b);
        return h;
    }
    function persistFwrite(ptr, size, count, handle) {
        if (typeof fwrite === "function") return fwrite(ptr, size, count, handle);
        return call_rop(sdk_base + 0x646770n, ptr, BigInt(size), BigInt(count), handle);
    }
    function persistFclose(handle) {
        if (typeof fclose === "function") return fclose(handle);
        return call_rop(sdk_base + 0x595b00n, handle);
    }
    function persistDelete(path) {
        if (typeof delete_file === "function") return delete_file(path);
        var a = persistCString(path);
        var r = BigInt.asIntN(32, call_rop(sdk_base + 0x094c00n, a));
        free(a);
        return r;
    }
    function persistCommit(mount) {
        if (typeof commitSaveData === "function") return commitSaveData(mount);
        var a = persistCString(mount);
        var r = call_rop(sdk_base + 0xab580n, a);
        free(a);
        return r;
    }
    function decodeBase64(text) {
        var out = [];
        var acc = 0;
        var bits = 0;
        for (var i = 0; i < text.length; i++) {
            var c = text.charAt(i);
            if (c === "=") break;
            var v = B64.indexOf(c);
            if (v < 0) continue;
            acc = (acc << 6) | v;
            bits += 6;
            if (bits >= 8) {
                bits -= 8;
                out.push((acc >> bits) & 255);
            }
        }
        return out;
    }
    function writeFile(target, b64) {
        var bytes = decodeBase64(b64);
        var handle = persistFopen(target, "wb");
        if (!handle) throw new Error("open failed: " + target);
        try {
            var chunk = 65536;
            var buffer = malloc(chunk);
            if (!buffer) throw new Error("malloc failed");
            try {
                for (var at = 0; at < bytes.length; at += chunk) {
                    var len = Math.min(chunk, bytes.length - at);
                    for (var i = 0; i < len; i++) {
                        write8(buffer + BigInt(i), BigInt(bytes[at + i]));
                    }
                    var wrote = persistFwrite(buffer, 1, len, handle);
                    if (Number(wrote) !== len) {
                        throw new Error("short write " + target + ": " + wrote + "/" + len);
                    }
                }
            } finally {
                free(buffer);
            }
        } finally {
            persistFclose(handle);
        }
    }
    try {
        var probe = persistFopen(PACK + "/hbui/main.js", "rb");
        if (!probe) throw new Error("bedROP Payload runner pack not found at " + PACK);
        persistFclose(probe);
        await log("persist install: writing " + FILES.length + " files to " + PACK);
        for (var f = 0; f < FILES.length; f++) {
            writeFile(PACK + "/" + FILES[f][0], FILES[f][1]);
            await log("persist install: wrote " + FILES[f][0]);
        }
        try {
            writeFile(PACK + "/hbui/index.html", FINAL_INDEX);
        } catch (error) {
            try { writeFile(PACK + "/hbui/index.html", FILES[0][1]); } catch (ignored) {}
            throw error;
        }
        await log("persist install: wrote hbui/index.html");
        var committed = persistCommit("user0");
        await log("persist install: committed user0 (" + String(committed) + ")");
        await log("persist install: OK version=" + VERSION + " - restart Minecraft");
    } catch (error) {
        await log("persist install failed: " + String(error && error.message ? error.message : error));
        throw error;
    }
})()
`;
}

function buildUninstallPayload(originalIndexBase64) {
    return `(async function () {
    var PACK = ${JSON.stringify(PACK_ROOT)};
    var DELETE = ${JSON.stringify(UNINSTALL_FILES)};
    var ORIGINAL_INDEX = ${JSON.stringify(originalIndexBase64)};
    var B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    function persistCString(text) {
        if (typeof alloc_string === "function") return alloc_string(text);
        var addr = malloc(text.length + 1);
        for (var i = 0; i < text.length; i++) write8(addr + BigInt(i), BigInt(text.charCodeAt(i)));
        write8(addr + BigInt(text.length), 0n);
        return addr;
    }
    function persistFopen(name, mode) {
        if (typeof fopen === "function") return fopen(name, mode);
        var a = persistCString(name), b = persistCString(mode);
        var h = call_rop(sdk_base + 0x56de90n, a, b);
        free(a); free(b);
        return h;
    }
    function persistFwrite(ptr, size, count, handle) {
        if (typeof fwrite === "function") return fwrite(ptr, size, count, handle);
        return call_rop(sdk_base + 0x646770n, ptr, BigInt(size), BigInt(count), handle);
    }
    function persistFclose(handle) {
        if (typeof fclose === "function") return fclose(handle);
        return call_rop(sdk_base + 0x595b00n, handle);
    }
    function persistDelete(path) {
        if (typeof delete_file === "function") return delete_file(path);
        var a = persistCString(path);
        var r = BigInt.asIntN(32, call_rop(sdk_base + 0x094c00n, a));
        free(a);
        return r;
    }
    function persistCommit(mount) {
        if (typeof commitSaveData === "function") return commitSaveData(mount);
        var a = persistCString(mount);
        var r = call_rop(sdk_base + 0xab580n, a);
        free(a);
        return r;
    }
    function decodeBase64(text) {
        var out = [];
        var acc = 0;
        var bits = 0;
        for (var i = 0; i < text.length; i++) {
            var c = text.charAt(i);
            if (c === "=") break;
            var v = B64.indexOf(c);
            if (v < 0) continue;
            acc = (acc << 6) | v;
            bits += 6;
            if (bits >= 8) {
                bits -= 8;
                out.push((acc >> bits) & 255);
            }
        }
        return out;
    }
    function writeFile(target, b64) {
        var bytes = decodeBase64(b64);
        var handle = persistFopen(target, "wb");
        if (!handle) throw new Error("open failed: " + target);
        try {
            var chunk = 65536;
            var buffer = malloc(chunk);
            if (!buffer) throw new Error("malloc failed");
            try {
                for (var at = 0; at < bytes.length; at += chunk) {
                    var len = Math.min(chunk, bytes.length - at);
                    for (var i = 0; i < len; i++) {
                        write8(buffer + BigInt(i), BigInt(bytes[at + i]));
                    }
                    var wrote = persistFwrite(buffer, 1, len, handle);
                    if (Number(wrote) !== len) {
                        throw new Error("short write " + target + ": " + wrote + "/" + len);
                    }
                }
            } finally {
                free(buffer);
            }
        } finally {
            persistFclose(handle);
        }
    }
    try {
        var probe = persistFopen(PACK + "/hbui/main.js", "rb");
        if (!probe) throw new Error("bedROP Payload runner pack not found at " + PACK);
        persistFclose(probe);
        writeFile(PACK + "/hbui/index.html", ORIGINAL_INDEX);
        await log("persist uninstall: restored hbui/index.html");
        for (var d = 0; d < DELETE.length; d++) {
            try {
                var removed = persistDelete(PACK + "/" + DELETE[d]);
                await log("persist uninstall: removed " + DELETE[d] + " (" + String(removed) + ")");
            } catch (error) {
                await log("persist uninstall: delete failed " + DELETE[d] + ": " +
                    String(error && error.message ? error.message : error));
            }
        }
        var committed = persistCommit("user0");
        await log("persist uninstall: committed user0 (" + String(committed) + ")");
        await log("persist uninstall: OK - restart Minecraft");
    } catch (error) {
        await log("persist uninstall failed: " + String(error && error.message ? error.message : error));
        throw error;
    }
})()
`;
}

function assertLoaderPayload(label, payload) {
    if (!payload.length || !isAscii(payload)) {
        throw new Error(label + " payload is empty or contains non-ASCII characters");
    }

    const bytes = Buffer.byteLength(payload, "ascii");

    if (bytes >= MAX_LOADER_BYTES) {
        throw new Error(label + " payload is " + bytes + " bytes, over the " +
            MAX_LOADER_BYTES + "-byte runner limit");
    }

    return bytes;
}

/** Build all artifacts into dist/persist (or options.outputDir). Makes no network connections. */
export async function buildPersistentImage(options = {}) {
    const outputDir = options.outputDir ? path.resolve(options.outputDir) : path.join(ROOT, "dist/persist");
    const runnerMainPath = resolveRunnerMain(options);
    const runnerIndexPath = options.runnerIndex ?
        path.resolve(options.runnerIndex) : path.join(path.dirname(runnerMainPath), "index.html");

    if (!fileExists(runnerIndexPath)) {
        throw new Error("Runner index.html not found: " + runnerIndexPath);
    }

    const [packageText, compressStageSource, runnerMainSource, indexSource] =
        await Promise.all([
            readFile(path.join(ROOT, "package.json"), "utf8"),
            readFile(DECODER_PATH, "utf8"),
            readUtf8Exact(runnerMainPath, "Runner main.js"),
            readUtf8Exact(runnerIndexPath, "Runner index.html")
        ]);
    const packageJson = JSON.parse(packageText);
    const decoderSource = extractDecoder(compressStageSource);
    const runner = patchRunnerMain(runnerMainSource, decoderSource);
    const index = patchIndexHtml(indexSource);
    const chain = await buildChainSource(options);
    const stage = encodeStage(chain.source);
    const version = "bedropfs-" + packageJson.version + "+kaihen-v" + PAYLOAD_VERSION;
    const persistObject = {
        schema: 1,
        profile: PERSIST_PROFILE,
        version: version,
        encoding: "deflate-base64",
        stage: stage,
        triggerTiming: false
    };
    const persistSource = "/* bedropfs persistent auto-run stage (generated by tools/persist-build.mjs) */\n" +
        "window.__bedropfsPersist = " + JSON.stringify(persistObject) + ";\n";
    const marker = {
        schema: 1,
        profile: PERSIST_PROFILE,
        version: version,
        payloadVersion: PAYLOAD_VERSION,
        packRoot: PACK_ROOT,
        encoding: "deflate-base64",
        chainBytes: chain.bytes,
        stageChars: stage.length,
        runnerBytes: Buffer.byteLength(runner, "utf8"),
        originalRunnerSha256: sha256(runnerMainSource),
        patchedRunnerSha256: sha256(runner),
        originalIndexSha256: sha256(indexSource),
        patchedIndexSha256: sha256(index),
        persistSha256: sha256(persistSource),
        files: {
            "hbui/index.html": sha256(index),
            "hbui/bedropfs-runner.js": sha256(runner),
            "hbui/bedropfs-persist.js": sha256(persistSource),
            "hbui/index.before-bedropfs.html": sha256(indexSource)
        }
    };
    const markerJson = JSON.stringify(marker, null, 2) + "\n";
    const installFiles = [
        ["hbui/index.before-bedropfs.html", asciiBase64(indexSource)],
        ["hbui/bedropfs-runner.js", asciiBase64(runner)],
        ["hbui/bedropfs-persist.js", asciiBase64(persistSource)],
        ["bedropfs-persist.json", asciiBase64(markerJson)]
    ];
    const installPayload = buildInstallPayload(installFiles, asciiBase64(index), version);
    const uninstallPayload = buildUninstallPayload(asciiBase64(indexSource));
    const installBytes = assertLoaderPayload("persist install", installPayload);
    const uninstallBytes = assertLoaderPayload("persist uninstall", uninstallPayload);
    const manifest = {
        ...marker,
        installPayloadBytes: installBytes,
        uninstallPayloadBytes: uninstallBytes
    };

    await mkdir(outputDir, {recursive: true});
    await Promise.all([
        writeFile(path.join(outputDir, "bedropfs-runner.js"), runner, "utf8"),
        writeFile(path.join(outputDir, "bedropfs-persist.js"), persistSource, "ascii"),
        writeFile(path.join(outputDir, "index.html"), index, "utf8"),
        writeFile(path.join(outputDir, "index.original.html"), indexSource, "utf8"),
        writeFile(path.join(outputDir, "chain-payload.js"), chain.source, "ascii"),
        writeFile(path.join(outputDir, "install-payload.js"), installPayload, "ascii"),
        writeFile(path.join(outputDir, "uninstall-payload.js"), uninstallPayload, "ascii"),
        writeFile(path.join(outputDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8")
    ]);

    if (options.quiet !== true) {
        console.log("Persistent image: " + version + " (chain " + chain.bytes +
            " bytes -> stage " + stage.length + " chars)");
        console.log("Installer payload: " + installBytes + " bytes; uninstall payload: " +
            uninstallBytes + " bytes; output: " + path.relative(ROOT, outputDir));
        console.log("No installation was started.");
    }

    return {
        manifest,
        chainSource: chain.source,
        chainBytes: chain.bytes,
        stage,
        persistSource,
        runnerSource: runner,
        indexSource,
        patchedIndex: index,
        installPayload,
        uninstallPayload,
        runnerMainPath,
        runnerIndexPath,
        outputDir
    };
}

export function readOptions(args) {
    const options = {
        debugPayload: false,
        minifyPayload: true
    };

    for (let index = 0; index < args.length; index++) {
        const arg = args[index];

        if (arg === "--debug-payload") {
            options.debugPayload = true;
            continue;
        }

        if (arg === "--minify-payload") {
            options.minifyPayload = true;
            continue;
        }

        if (arg === "--no-minify-payload") {
            options.minifyPayload = false;
            continue;
        }

        if (arg === "--runner-main" || arg === "--runner-index" || arg === "--output") {
            const value = args[++index];

            if (!value) {
                throw new Error("Missing value for " + arg);
            }

            const key = arg === "--runner-main" ? "runnerMain" :
                arg === "--runner-index" ? "runnerIndex" : "outputDir";

            options[key] = path.resolve(value);
            continue;
        }

        throw new Error("Unknown option: " + arg);
    }

    if (options.debugPayload) {
        options.minifyPayload = false;
    }

    return options;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        await buildPersistentImage(readOptions(process.argv.slice(2)));
    } catch (error) {
        console.error("Persistence build failed: " + error.message);
        process.exitCode = 1;
    }
}
