#!/usr/bin/env node
/**
 * Write the persistence installer's files into a local unpacked Payload runner
 * resource-pack directory instead of sending the install payload to a console.
 *
 * The remote installer probes <pack>/hbui/main.js and then writes the backup,
 * auto-run scripts, marker, and patched index. This tool performs the same
 * writes against a directory on this machine, so another installer can copy
 * that unpacked pack into the console save later.
 */

import {mkdir, readFile, stat, writeFile} from "node:fs/promises";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {buildPersistentImage, MAX_LOADER_BYTES, PERSIST_PROFILE} from "./persist-build.mjs";
import {ROOT} from "./bundle.mjs";

const ARTIFACT_DIR = path.join(ROOT, "dist/persist");
const FILES_PATTERN = /var FILES = (\[.*?\]);/s;
const FINAL_INDEX_PATTERN = /var FINAL_INDEX = ("(?:[^"\\]|\\.)*");/s;
const PACK_NAME = "bedropFS-kaihen";
const PACK_DESCRIPTION =
    "bedROP Payload runner with bedropFS and kaiHEN scripts for Minecraft on Switch 2.";

function usage() {
    return [
        "Usage: npm run persist:dir -- <pack-dir> [--no-build] " +
            "[--runner-main <path>] [--runner-index <path>] [--debug-payload | --no-minify-payload]",
        "Writes the persistence files the install payload would send into a local unpacked Payload runner resource-pack directory."
    ].join("\n") + "\n";
}

export function parseArgs(args) {
    const positional = [];
    const options = {
        rebuild: true,
        debugPayload: false,
        minifyPayload: true,
        payloadModeSpecified: false,
        runnerMain: "",
        runnerIndex: ""
    };

    for (let index = 0; index < args.length; index++) {
        const arg = args[index];

        if (arg === "--no-build") {
            options.rebuild = false;
            continue;
        }

        if (arg === "--debug-payload") {
            options.debugPayload = true;
            options.payloadModeSpecified = true;
            continue;
        }

        if (arg === "--minify-payload") {
            options.minifyPayload = true;
            options.payloadModeSpecified = true;
            continue;
        }

        if (arg === "--no-minify-payload") {
            options.minifyPayload = false;
            options.payloadModeSpecified = true;
            continue;
        }

        if (arg === "--help" || arg === "-h") {
            options.help = true;
            continue;
        }

        if (arg === "--runner-main" || arg === "--runner-index") {
            const value = args[++index];

            if (!value) {
                throw new Error("Missing value for " + arg);
            }

            const key = arg === "--runner-main" ? "runnerMain" : "runnerIndex";

            options[key] = path.resolve(value);
            continue;
        }

        if (arg.startsWith("--")) {
            throw new Error("Unknown option: " + arg);
        }

        positional.push(arg);
    }

    if (options.help) {
        return options;
    }

    if (positional.length !== 1) {
        throw new Error(usage());
    }

    if (options.debugPayload) {
        options.minifyPayload = false;
    }

    if (options.payloadModeSpecified && !options.rebuild) {
        throw new Error("Payload mode options require a rebuild; remove --no-build");
    }

    if ((options.runnerMain || options.runnerIndex) && !options.rebuild) {
        throw new Error("Runner path options require a rebuild; remove --no-build");
    }

    return {packDir: positional[0], ...options};
}

function targetPath(root, relative) {
    return path.join(root, ...relative.split("/"));
}

async function requireRunnerPack(packDir) {
    let entry;

    try {
        entry = await stat(targetPath(packDir, "hbui/main.js"));
    } catch {
        throw new Error("bedROP Payload runner pack not found at " + packDir);
    }

    if (!entry.isFile()) {
        throw new Error("bedROP Payload runner pack not found at " + packDir);
    }
}

function matchLiteral(text, pattern, label) {
    const match = text.match(pattern);

    if (!match) {
        throw new Error(label + " literal not found");
    }

    return JSON.parse(match[1]);
}

function decodeLiteral(text, pattern, label) {
    return Buffer.from(matchLiteral(text, pattern, label), "base64").toString("utf8");
}

function isSafeRelative(relative) {
    return typeof relative === "string" && relative.length > 0 &&
        relative.split("/").every(part => part && part !== "." && part !== "..");
}

function decodeEntry(entry) {
    if (!Array.isArray(entry) || entry.length !== 2 || !isSafeRelative(entry[0]) ||
        typeof entry[1] !== "string") {
        throw new Error("Installer FILES entry is malformed");
    }

    return [entry[0], Buffer.from(entry[1], "base64").toString("utf8")];
}

function parseInstallFiles(entries) {
    if (!Array.isArray(entries) || entries.length === 0) {
        throw new Error("Installer FILES literal is empty");
    }

    const files = entries.map(decodeEntry);
    const names = new Set(files.map(entry => entry[0]));

    if (names.size !== files.length || !names.has("bedropfs-persist.json")) {
        throw new Error("Installer FILES entries are duplicated or incomplete");
    }

    return files;
}

function assertPayloadSize(label, text) {
    if (!text.length || text.length >= MAX_LOADER_BYTES) {
        throw new Error(label + " payload is empty or over the runner limit");
    }
}

export async function loadArtifacts() {
    const [manifestText, installText] = await Promise.all([
        readFile(path.join(ARTIFACT_DIR, "manifest.json"), "utf8"),
        readFile(path.join(ARTIFACT_DIR, "install-payload.js"), "ascii")
    ]);
    const manifest = JSON.parse(manifestText);

    if (manifest.profile !== PERSIST_PROFILE) {
        throw new Error("Persistent artifacts do not match this tool; rerun without --no-build");
    }

    assertPayloadSize("install", installText);

    return {
        manifest,
        patchedIndex: decodeLiteral(installText, FINAL_INDEX_PATTERN, "FINAL_INDEX"),
        files: parseInstallFiles(matchLiteral(installText, FILES_PATTERN, "FILES"))
    };
}

function hasRunnerPackIdentity(pack) {
    if (pack.format_version !== 2 || !Array.isArray(pack.modules) || pack.modules.length !== 1) {
        return false;
    }

    const resource = pack.modules[0];

    return typeof pack.header?.uuid === "string" && pack.header.uuid.length > 0 &&
        resource?.type === "resources" && typeof resource.uuid === "string" &&
        resource.uuid.length > 0;
}

async function namedPackManifest(root) {
    const [manifestText, packageText] = await Promise.all([
        readFile(targetPath(root, "manifest.json"), "utf8"),
        readFile(path.join(ROOT, "package.json"), "utf8")
    ]);
    const pack = JSON.parse(manifestText);
    const packageVersion = JSON.parse(packageText).version;
    const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(packageVersion);

    if (!match) {
        throw new Error("Expected a numeric package version for the Resource Pack manifest");
    }

    const version = match.slice(1).map(Number);

    if (version.some(part => part > 65535) || !hasRunnerPackIdentity(pack)) {
        throw new Error("Expected a bedROP Resource Pack manifest with header and module UUIDs");
    }

    pack.header.name = PACK_NAME;
    pack.header.description = PACK_DESCRIPTION;
    pack.header.version = version;
    pack.modules[0].description = PACK_DESCRIPTION;
    pack.modules[0].version = version;

    return JSON.stringify(pack, null, 4) + "\n";
}

export async function installDirectory(packDir, artifacts) {
    const root = path.resolve(packDir);

    await requireRunnerPack(root);
    const manifest = await namedPackManifest(root);

    await mkdir(targetPath(root, "hbui"), {recursive: true});

    for (const [relative, data] of artifacts.files) {
        await writeFile(targetPath(root, relative), data, "utf8");
    }

    await writeFile(targetPath(root, "hbui/index.html"), artifacts.patchedIndex, "utf8");
    await writeFile(targetPath(root, "manifest.json"), manifest, "utf8");

    return artifacts;
}

async function main() {
    const options = parseArgs(process.argv.slice(2));

    if (options.help) {
        console.log(usage());
        return;
    }

    if (options.rebuild) {
        console.log("Building persistent image...");
        await buildPersistentImage({
            debugPayload: options.debugPayload,
            minifyPayload: options.minifyPayload,
            runnerMain: options.runnerMain || undefined,
            runnerIndex: options.runnerIndex || undefined
        });
    }

    const artifacts = await loadArtifacts();
    const packDir = path.resolve(options.packDir);

    await installDirectory(packDir, artifacts);
    console.log("Wrote " + artifacts.files.length + " persistence files and hbui/index.html to " + packDir);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        await main();
    } catch (error) {
        console.error("Persistence directory failed: " + error.message);
        process.exitCode = 1;
    }
}
