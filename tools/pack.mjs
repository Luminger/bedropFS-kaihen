/*
 * Build the Resource Pack zip from an unpacked Payload runner pack directory.
 * An optional SD-root-shaped directory is added under sdcard/ and described by
 * bedropfs-sdcard.json so the on-console chain can install it after promotion.
 */

import {createHash} from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {deflateRawSync} from "node:zlib";
import {SDCARD_MANIFEST_FILENAME, SDCARD_MANIFEST_SCHEMA,
    SDCARD_MANIFEST_MAX_FILES, SDCARD_FILE_MAX_BYTES, SDCARD_PATH_MAX_LENGTH}
    from "../src/version.mjs";

const SDCARD_PREFIX = "sdcard";
const MAX_ZIP_ENTRIES = 0xffff;
const MAX_ZIP_BYTES = 0xffffffff;

const CRC_TABLE = new Uint32Array(256);
for (let index = 0; index < 256; index++) {
    let value = index;
    for (let bit = 0; bit < 8; bit++) {
        value = (value & 1) ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    CRC_TABLE[index] = value >>> 0;
}

function sha256File(filePath) {
    return createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function walkFiles(root, label) {
    const files = [];
    const walk = (directory, prefix) => {
        const entries = fs.readdirSync(directory, {withFileTypes: true});
        entries.sort((left, right) => left.name.localeCompare(right.name));
        for (const entry of entries) {
            const fullPath = path.join(directory, entry.name);
            const relative = prefix ? prefix + "/" + entry.name : entry.name;

            if (entry.isDirectory()) {
                walk(fullPath, relative);
            } else if (entry.isFile()) {
                const stat = fs.statSync(fullPath);
                files.push({relative, fullPath, size: stat.size});
            } else {
                throw new Error(label + " contains a non-regular file: " + fullPath);
            }
        }
    };
    walk(root, "");
    return files.sort((left, right) => left.relative.localeCompare(right.relative));
}

function usage() {
    return "Usage: node tools/pack.mjs --pack-dir <dir> --output <zip> [--sdcard-dir <dir>]";
}

export function parseArgs(args) {
    const options = {packDir: "", sdcardDir: "", output: ""};
    for (let index = 0; index < args.length; index++) {
        const arg = args[index];

        if (arg === "--help" || arg === "-h") {
            options.help = true;
            continue;
        }

        if (arg === "--pack-dir" || arg === "--sdcard-dir" || arg === "--output") {
            const value = args[++index];

            if (!value) {
                throw new Error("Missing value for " + arg);
            }

            const key = arg === "--pack-dir" ? "packDir" :
                arg === "--sdcard-dir" ? "sdcardDir" : "output";
            options[key] = path.resolve(value);
            continue;
        }

        throw new Error("Unknown option: " + arg);
    }

    if (options.help) {
        return options;
    }

    if (!options.packDir || !options.output) {
        throw new Error(usage());
    }

    return options;
}

function validateSdcardFiles(files) {
    if (files.length === 0) {
        throw new Error("SD directory is empty");
    }

    if (files.length > SDCARD_MANIFEST_MAX_FILES) {
        throw new Error("SD directory has more than " +
            SDCARD_MANIFEST_MAX_FILES + " files");
    }

    for (const file of files) {
        const target = "/" + file.relative;

        if (target.length > SDCARD_PATH_MAX_LENGTH || target.includes("\\")) {
            throw new Error("SD path is invalid or too long: " + target);
        }

        if (file.size > SDCARD_FILE_MAX_BYTES) {
            throw new Error("SD file is over the size limit: " + target);
        }
    }
}

export function buildSdcardManifest(sdcardDir) {
    if (!fs.statSync(sdcardDir, {throwIfNoEntry: false})?.isDirectory()) {
        throw new Error("SD directory not found: " + sdcardDir);
    }

    const files = walkFiles(sdcardDir, "SD directory");
    validateSdcardFiles(files);
    const manifest = {
        schema: SDCARD_MANIFEST_SCHEMA,
        files: []
    };
    const entries = [];
    for (const file of files) {
        manifest.files.push({
            path: "/" + file.relative,
            source: SDCARD_PREFIX + "/" + file.relative,
            size: file.size,
            sha256: sha256File(file.fullPath)
        });
        entries.push({
            name: SDCARD_PREFIX + "/" + file.relative,
            data: fs.readFileSync(file.fullPath)
        });
    }
    entries.push({
        name: SDCARD_MANIFEST_FILENAME,
        data: Buffer.from(JSON.stringify(manifest, null, 2) + "\n", "utf8")
    });
    return {manifest, entries};
}

function crc32(data) {
    let crc = 0xffffffff;
    for (let index = 0; index < data.length; index++) {
        crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ data[index]) & 0xff];
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date) {
    const time = ((date.getHours() & 31) << 11) |
        ((date.getMinutes() & 63) << 5) |
        (Math.floor(date.getSeconds() / 2) & 31);
    const day = (((date.getFullYear() - 1980) & 127) << 9) |
        (((date.getMonth() + 1) & 15) << 5) | (date.getDate() & 31);
    return {time, day};
}

function prepareEntry(entry, offset, stamp) {
    if (typeof entry.name !== "string" || !entry.name || entry.name[0] === "/" ||
        entry.name.split("/").some(part => !part || part === "." || part === "..")) {
        throw new Error("Invalid zip entry name: " + entry.name);
    }

    const nameBytes = Buffer.from(entry.name, "utf8");
    const data = entry.data;
    const deflated = deflateRawSync(data, {level: 9});
    const stored = deflated.length < data.length;
    const payload = stored ? deflated : data;
    const flags = nameBytes.length !== entry.name.length ? 0x0800 : 0;

    if (data.length > MAX_ZIP_BYTES || payload.length > MAX_ZIP_BYTES ||
        offset > MAX_ZIP_BYTES) {
        throw new Error("Zip entry exceeds the 32-bit zip limit: " + entry.name);
    }

    const local = Buffer.alloc(30 + nameBytes.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(stored ? 8 : 0, 8);
    local.writeUInt16LE(stamp.time, 10);
    local.writeUInt16LE(stamp.day, 12);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    nameBytes.copy(local, 30);
    return {nameBytes, flags, stored, payload, data, crc: local.readUInt32LE(14),
        offset, local};
}

function centralDirectory(entry) {
    const central = Buffer.alloc(46 + entry.nameBytes.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(entry.flags, 8);
    central.writeUInt16LE(entry.stored ? 8 : 0, 10);
    central.writeUInt16LE(entry.local.readUInt16LE(10), 12);
    central.writeUInt16LE(entry.local.readUInt16LE(12), 14);
    central.writeUInt32LE(entry.crc, 16);
    central.writeUInt32LE(entry.payload.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(entry.nameBytes.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(entry.offset, 42);
    entry.nameBytes.copy(central, 46);
    return central;
}

export function createZipBuffer(entries) {
    if (entries.length > MAX_ZIP_ENTRIES) {
        throw new Error("Too many zip entries");
    }

    const names = new Set();
    const stamp = dosDateTime(new Date());
    const locals = [];
    const centralParts = [];
    let offset = 0;
    for (const rawEntry of [...entries].sort((left, right) =>
        left.name.localeCompare(right.name))) {
        if (names.has(rawEntry.name)) {
            throw new Error("Duplicate zip entry: " + rawEntry.name);
        }

        names.add(rawEntry.name);
        const entry = prepareEntry(rawEntry, offset, stamp);
        locals.push(entry.local, entry.payload);
        centralParts.push(centralDirectory(entry));
        offset += entry.local.length + entry.payload.length;
    }
    const central = Buffer.concat(centralParts);

    if (offset > MAX_ZIP_BYTES || central.length > MAX_ZIP_BYTES) {
        throw new Error("Zip exceeds the 32-bit zip limit");
    }

    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(0, 4);
    end.writeUInt16LE(0, 6);
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(central.length, 12);
    end.writeUInt32LE(offset, 16);
    end.writeUInt16LE(0, 20);
    return Buffer.concat([...locals, central, end]);
}

export function writePackZip(options) {
    const packFiles = walkFiles(options.packDir, "Payload runner pack");
    const entries = packFiles.map(file => ({
        name: file.relative,
        data: fs.readFileSync(file.fullPath)
    }));

    if (options.sdcardDir) {
        const sdcard = buildSdcardManifest(options.sdcardDir);
        const existing = new Set(entries.map(entry => entry.name));
        for (const entry of sdcard.entries) {
            if (existing.has(entry.name)) {
                throw new Error("SD directory conflicts with pack file: " + entry.name);
            }

            existing.add(entry.name);
        }
        entries.push(...sdcard.entries);
    }

    const zip = createZipBuffer(entries);
    fs.mkdirSync(path.dirname(options.output), {recursive: true});
    fs.writeFileSync(options.output, zip);
    return {bytes: zip.length, entries: entries.length};
}

async function main() {
    const options = parseArgs(process.argv.slice(2));

    if (options.help) {
        console.log(usage());
        return;
    }

    if (!fs.statSync(options.packDir, {throwIfNoEntry: false})?.isDirectory()) {
        throw new Error("Pack directory not found: " + options.packDir);
    }

    const result = writePackZip(options);
    console.log("wrote " + options.output + " (" + result.entries +
        " files, " + result.bytes + " bytes)");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        await main();
    } catch (error) {
        console.error("pack failed: " + String(error?.message || error));
        process.exitCode = 1;
    }
}
