/*
 * Send an SD-root-shaped directory to a console after the bedropfs payload has
 * succeeded and before kaiHEN runs. Files are written in chunks with the
 * console-side stageBegin/stageChunk/stageFinish API.
 */

import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {buildPayload, MAX_PAYLOAD_BYTES, ROOT} from "./bundle.mjs";

const STAGE_ENTRY = path.join(ROOT, "src/stage-sd.js");
const MAX_SEND_BYTES = MAX_PAYLOAD_BYTES - 1024;
const DEFAULT_CHUNK_BYTES = 64 * 1024;
const RESPONSE_TIMEOUT_MS = 120_000;
const RESULT_PREFIX = "STAGE-SD ";

function usage() {
    return "Usage: node tools/stage-sd.mjs <console-ip> <directory> " +
        "[--port 9026] [--chunk-size <bytes>] [--dry-run]";
}

export function parseArgs(args) {
    const options = {port: 9026, chunkSize: DEFAULT_CHUNK_BYTES, dryRun: false};
    const positional = [];
    for (let index = 0; index < args.length; index++) {
        const arg = args[index];

        if (arg === "--port" || arg === "--chunk-size") {
            const value = args[++index];

            if (!value) {
                throw new Error("Missing value for " + arg);
            }

            const number = Number.parseInt(value, 10);

            if (!Number.isInteger(number) || number <= 0) {
                throw new Error("Invalid value for " + arg + ": " + value);
            }

            if (arg === "--port") {
                if (number > 65535) {
                    throw new Error("Invalid port");
                }

                options.port = number;
            } else {
                options.chunkSize = number;
            }

            continue;
        }

        if (arg === "--dry-run") {
            options.dryRun = true;
            continue;
        }

        if (arg.startsWith("--")) {
            throw new Error("Unknown option: " + arg);
        }

        positional.push(arg);
    }

    if (positional.length !== 2) {
        throw new Error(usage());
    }

    return {...options, host: positional[0], directory: path.resolve(positional[1])};
}

export function collectSdcardFiles(root) {
    const files = [];
    const walk = (directory, prefix) => {
        const entries = fs.readdirSync(directory, {withFileTypes: true});
        entries.sort((left, right) => left.name.localeCompare(right.name));
        for (const entry of entries) {
            const fullPath = path.join(directory, entry.name);
            const relative = prefix ? prefix + "/" + entry.name : entry.name;

            if (entry.isDirectory()) {
                walk(fullPath, relative);
                continue;
            }

            if (!entry.isFile()) {
                throw new Error("SD directory contains a non-regular file: " + fullPath);
            }

            const stat = fs.statSync(fullPath);
            files.push({path: "/" + relative, source: fullPath, size: stat.size});
        }
    };
    walk(root, "");
    return files.sort((left, right) => left.path.localeCompare(right.path));
}

function sendPayload(host, port, payload) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let settled = false;
        const socket = net.createConnection({host, port});
        const timeout = setTimeout(() => finish(new Error("stage-sd: payload timed out")),
                                   RESPONSE_TIMEOUT_MS);
        function finish(error, value) {
            if (settled) {
                return;
            }

            settled = true;
            clearTimeout(timeout);

            if (error) {
                reject(error);
            } else {
                resolve(value);
            }
        }
        socket.once("connect", () => socket.write(payload, () => socket.end()));
        socket.on("data", chunk => chunks.push(chunk));
        socket.once("end", () => finish(null, Buffer.concat(chunks).toString("utf8")));
        socket.once("close", hadError => {
            if (!settled && hadError) {
                finish(new Error("stage-sd: connection interrupted"));
            }
        });
        socket.once("error", error => finish(error));
    });
}

function commandPayload(basePayload, command) {
    return "globalThis.__KH_STAGE_COMMAND = " + JSON.stringify(command) + ";\n" +
        basePayload;
}

function parseStageResult(output, action) {
    for (const line of output.split(/\r?\n/)) {
        const index = line.indexOf(RESULT_PREFIX);

        if (index !== -1) {
            const parsed = JSON.parse(line.slice(index + RESULT_PREFIX.length));

            if (parsed.action === action) {
                return parsed;
            }
        }
    }

    if (/Error in payload|EXCEPTION:|No valid data received/.test(output)) {
        throw new Error("stage-sd: console rejected " + action + ":\n" + output.trim());
    }

    throw new Error("stage-sd: no result for " + action + ":\n" + output.trim());
}

async function sendCommand(basePayload, options, command) {
    const payload = commandPayload(basePayload, command);

    if (Buffer.byteLength(payload, "ascii") >= MAX_SEND_BYTES) {
        throw new Error("stage-sd: payload exceeds the 500 KB runner limit");
    }

    if (options.dryRun) {
        return {action: command.action, offset: 0, dryRun: true};
    }

    const output = await sendPayload(options.host, options.port, payload);
    return parseStageResult(output, command.action);
}

async function stageFile(basePayload, options, file) {
    const begin = await sendCommand(basePayload, options, {
        action: "begin", name: file.path, path: file.path, size: file.size
    });
    let offset = begin.offset || 0;

    if (offset > file.size) {
        throw new Error("stage-sd: console offset past end for " + file.path);
    }

    const bytes = fs.readFileSync(file.source);

    if (bytes.length !== file.size) {
        throw new Error("stage-sd: file changed while staging: " + file.source);
    }

    for (; offset < bytes.length; offset += options.chunkSize) {
        const end = Math.min(offset + options.chunkSize, bytes.length);
        await sendCommand(basePayload, options, {
            action: "chunk", name: file.path, offset,
            data: bytes.subarray(offset, end).toString("base64")
        });
    }
    await sendCommand(basePayload, options, {action: "finish", name: file.path});
    console.log("staged " + file.path + " (" + file.size + " bytes)");
}

async function main() {
    const options = parseArgs(process.argv.slice(2));

    if (!fs.statSync(options.directory, {throwIfNoEntry: false})?.isDirectory()) {
        throw new Error("SD directory not found: " + options.directory);
    }

    const files = collectSdcardFiles(options.directory);

    if (!files.length) {
        throw new Error("SD directory is empty: " + options.directory);
    }

    const built = await buildPayload({entry: STAGE_ENTRY});
    console.log("-- staging " + files.length + " file(s) from " + options.directory +
        " to " + options.host + ":" + options.port +
        " (payload " + built.bytes + " bytes) --");
    for (const file of files) {
        await stageFile(built.payload, options, file);
    }
    console.log("-- SD staging complete --");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        await main();
    } catch (error) {
        console.error(String(error?.message || error));
        process.exitCode = 1;
    }
}
