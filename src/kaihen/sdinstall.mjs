// kaiHEN port — install SD-card files shipped inside the persistent Payload
// runner pack. The pack manifest lives on user0; each listed source is streamed
// from that filesystem to the SD card through the promoted FS session.

import runtime from "../core/runtime.mjs";
import {check, khLog, hex, arenaSlots, readU64LE, readNative,
    u64Bytes} from "./state.mjs";
import {openSdCard, sdGetEntryType, sdOpenFile, sdFileSize, sdReadFileChunk,
    sdWriteFileChunk, ensureSdDirectories, removeSdFile, createSdFile,
    sdCommit, sdWriteFile} from "./sdcard.mjs";
import {cmifSend, requireOk, oneMovedHandle, canonical} from "./wire.mjs";
import {createSha256, sha256} from "./sha256.mjs";
import {PACK_ROOT, SDCARD_MANIFEST_FILENAME, SDCARD_MANIFEST_SCHEMA,
    SDCARD_MANIFEST_MAX_FILES, SDCARD_FILE_MAX_BYTES, SDCARD_PATH_MAX_LENGTH}
    from "../version.mjs";

const {writeStr, closeHandle, openMount} = runtime;

const PACK_SAVE_ROOT = PACK_ROOT.replace(/^user0:/, "");
const MANIFEST_SAVE_PATH = PACK_SAVE_ROOT + "/" + SDCARD_MANIFEST_FILENAME;
const MARKER_PATH = "/kaihen/bedropfs-sdcard.json";
const CHUNK_BYTES = 0x10000;
const MAX_MANIFEST_BYTES = 0x40000;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;

function bytesToText(bytes) {
    let text = "";
    for (let at = 0; at < bytes.length; at += 8192) {
        const end = Math.min(at + 8192, bytes.length);
        text += String.fromCharCode.apply(null, bytes.slice(at, end));
    }
    return text;
}

function textToBytes(text) {
    const bytes = [];
    for (let i = 0; i < text.length; i++) bytes.push(text.charCodeAt(i));
    return bytes;
}

function validSegments(path) {
    if (typeof path !== "string" || path.length < 1 ||
        path.length > SDCARD_PATH_MAX_LENGTH || path.includes("\\")) return false;
    const segments = path.split("/");
    for (const segment of segments)
        if (!segment || segment === "." || segment === "..") return false;
    return true;
}

function validManifestEntry(item) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return false;
    if (typeof item.path !== "string" || item.path[0] !== "/" ||
        !validSegments(item.path.slice(1))) return false;
    if (typeof item.source !== "string" || item.source[0] === "/" ||
        !validSegments(item.source)) return false;
    if (!Number.isSafeInteger(item.size) || item.size < 0 ||
        item.size > SDCARD_FILE_MAX_BYTES) return false;
    return typeof item.sha256 === "string" && SHA256_PATTERN.test(item.sha256);
}

export function validateSdcardManifest(manifest) {
    const validShape = manifest && typeof manifest === "object" &&
        !Array.isArray(manifest) && manifest.schema === SDCARD_MANIFEST_SCHEMA &&
        Array.isArray(manifest.files) &&
        manifest.files.length <= SDCARD_MANIFEST_MAX_FILES;
    check(validShape, "pack SD manifest has an unsupported shape");
    const paths = new Set();
    const sources = new Set();
    for (const item of manifest.files) {
        check(validManifestEntry(item),
            "pack SD manifest has an invalid file entry");
        check(!paths.has(item.path) && !sources.has(item.source),
            "pack SD manifest repeats a path or source");
        paths.add(item.path);
        sources.add(item.source);
    }
    return manifest;
}

export function parseSdcardManifest(bytes) {
    let manifest;
    try {
        manifest = JSON.parse(bytesToText(bytes));
    } catch (error) {
        check(false, "pack SD manifest is not valid JSON");
    }
    return validateSdcardManifest(manifest);
}

function savePathPacket(context, handle, cmd, path, extra) {
    const slots = arenaSlots(context);
    writeStr(slots.path, path);
    return cmifSend(handle, {
        pkt: slots.pkt, cmd,
        x: [{addr: slots.path, size: 0x301}],
        input: extra || []
    });
}

function saveReadChunk(context, handle, offset, size) {
    const slots = arenaSlots(context);
    const reply = cmifSend(handle, {
        pkt: slots.pkt, cmd: 0,
        input: u64Bytes(0n).concat(u64Bytes(BigInt(offset)))
            .concat(u64Bytes(BigInt(size))),
        b: [{addr: slots.data, size}]
    });
    requireOk(reply, "pack file read");
    const count = readU64LE(readNative(slots.pkt + BigInt(reply.dataAt), 8), 0);
    check(count === BigInt(size),
        "pack file read short: " + count + " of " + size);
    return readNative(slots.data, size);
}

function saveFileSize(context, handle) {
    const slots = arenaSlots(context);
    const reply = cmifSend(handle, {pkt: slots.pkt2, cmd: 4, input: [],
        rawWords: 8});
    requireOk(reply, "pack file size");
    return readU64LE(readNative(slots.pkt2 + BigInt(reply.dataAt), 8), 0);
}

function saveEntryExists(context, mount, path) {
    const reply = savePathPacket(context, mount, 7, path);
    check(reply.transport === 0,
        "pack path lookup transport failed: " + hex(reply.transport));
    if (reply.result === 0) return true;
    check(canonical(reply.result) === 0x202,
        "pack path lookup failed for " + path + ": " + hex(reply.result));
    return false;
}

function readPackManifestBytes(context, mount) {
    if (!saveEntryExists(context, mount, MANIFEST_SAVE_PATH)) return null;
    const opened = savePathPacket(context, mount, 8, MANIFEST_SAVE_PATH,
        [1, 0, 0, 0]);
    const handle = oneMovedHandle(opened, "open pack SD manifest");
    try {
        const size = Number(saveFileSize(context, handle));
        check(size > 0 && size <= MAX_MANIFEST_BYTES,
            "pack SD manifest size out of bounds: " + size);
        const bytes = [];
        for (let at = 0; at < size; at += CHUNK_BYTES) {
            const length = Math.min(CHUNK_BYTES, size - at);
            const chunk = saveReadChunk(context, handle, at, length);
            for (let i = 0; i < length; i++) bytes.push(chunk[i]);
        }
        return bytes;
    } finally {
        closeHandle(handle);
    }
}

function sdExistingSize(context, sd, path) {
    const entry = sdGetEntryType(context, sd, path);
    check(entry.transport === 0,
        "SD lookup transport failed for " + path + ": " + hex(entry.transport));
    if (entry.result !== 0) {
        check(canonical(entry.result) === 0x202,
            "SD lookup failed for " + path + ": " + hex(entry.result));
        return null;
    }
    const handle = sdOpenFile(context, sd, path, 1);
    try {
        return Number(sdFileSize(context, handle));
    } finally {
        closeHandle(handle);
    }
}

function hashSdFile(context, handle, size) {
    const hash = createSha256();
    for (let at = 0; at < size; at += CHUNK_BYTES) {
        const length = Math.min(CHUNK_BYTES, size - at);
        hash.update(sdReadFileChunk(context, handle, at, length));
    }
    return hash.hex();
}

function existingSdFileMatches(context, sd, item) {
    if (sdExistingSize(context, sd, item.path) !== item.size) return false;
    const handle = sdOpenFile(context, sd, item.path, 1);
    try {
        return hashSdFile(context, handle, item.size) === item.sha256;
    } finally {
        closeHandle(handle);
    }
}

function copyPackSourceToSd(context, sd, mount, item) {
    const sourcePath = PACK_SAVE_ROOT + "/" + item.source;
    const opened = savePathPacket(context, mount, 8, sourcePath, [1, 0, 0, 0]);
    const source = oneMovedHandle(opened, "open pack source " + item.source);
    try {
        const size = saveFileSize(context, source);
        check(size === BigInt(item.size),
            "pack source size differs for " + item.source + ": " +
            size + " != " + item.size);
        ensureSdDirectories(context, sd, item.path);
        removeSdFile(context, sd, item.path);
        createSdFile(context, sd, item.path, item.size);
        const target = sdOpenFile(context, sd, item.path, 3);
        const hash = createSha256();
        try {
            for (let at = 0; at < item.size; at += CHUNK_BYTES) {
                const length = Math.min(CHUNK_BYTES, item.size - at);
                const chunk = saveReadChunk(context, source, at, length);
                hash.update(chunk);
                sdWriteFileChunk(context, target, at, chunk);
            }
        } finally {
            closeHandle(target);
        }
        check(hash.hex() === item.sha256,
            "pack source hash differs for " + item.source);
    } catch (error) {
        removeSdFile(context, sd, item.path);
        throw error;
    } finally {
        closeHandle(source);
    }
}

function readSdMarker(context, sd) {
    const entry = sdGetEntryType(context, sd, MARKER_PATH);
    if (entry.transport !== 0 || entry.result !== 0) return null;
    const handle = sdOpenFile(context, sd, MARKER_PATH, 1);
    try {
        const size = Number(sdFileSize(context, handle));
        if (size <= 0 || size > 0x1000) return null;
        const bytes = sdReadFileChunk(context, handle, 0, size);
        try {
            return JSON.parse(bytesToText(bytes));
        } catch (error) {
            return null;
        }
    } finally {
        closeHandle(handle);
    }
}

function markerMatchesManifest(context, sd, manifestDigest) {
    const marker = readSdMarker(context, sd);
    return Boolean(marker && marker.schema === SDCARD_MANIFEST_SCHEMA &&
        marker.manifestSha256 === manifestDigest);
}

function writeSdMarker(context, sd, manifestDigest, fileCount) {
    const marker = {schema: 1, manifestSha256: manifestDigest,
        fileCount};
    sdWriteFile(context, sd, MARKER_PATH,
        textToBytes(JSON.stringify(marker) + "\n"));
}

async function installManifestFiles(context, sd, mount, manifest, trusted) {
    let updated = 0;
    let unchanged = 0;
    for (const item of manifest.files) {
        const skip = trusted ?
            sdExistingSize(context, sd, item.path) === item.size :
            existingSdFileMatches(context, sd, item);
        if (skip) {
            unchanged++;
            continue;
        }
        copyPackSourceToSd(context, sd, mount, item);
        updated++;
        await khLog("SD install: wrote " + item.path + " (" +
            item.size + " bytes)");
    }
    if (updated > 0) sdCommit(context, sd);
    return {updated, unchanged};
}

export async function installPackSdcardFiles(context) {
    const mount = openMount("user0");
    check(mount && mount.handle,
        "could not clone user0 to read the pack SD manifest");
    try {
        const bytes = readPackManifestBytes(context, mount.handle);
        if (!bytes) {
            await khLog("SD install: no pack manifest at " +
                MANIFEST_SAVE_PATH + "; using card files as-is");
            return {present: false, updated: 0, unchanged: 0};
        }
        const manifestDigest = sha256(bytes);
        const manifest = parseSdcardManifest(bytes);
        const sd = openSdCard(context);
        const trusted = markerMatchesManifest(context, sd, manifestDigest);
        const counts = await installManifestFiles(context, sd, mount.handle,
            manifest, trusted);
        if (!trusted || counts.updated > 0)
            writeSdMarker(context, sd, manifestDigest, manifest.files.length);
        await khLog("SD install: " + counts.updated + " written, " +
            counts.unchanged + " unchanged (pack manifest " +
            manifest.files.length + " files)");
        return {present: true, ...counts};
    } finally {
        closeHandle(mount.handle);
    }
}
