#!/usr/bin/env node
/**
 * Build and send the Minecraft resource-pack persistence installer.
 *
 * One authorized connection to the running bedROP Payload runner (port 9026) writes the
 * auto-run scripts into the existing Payload runner pack. After restarting Minecraft the
 * runner evaluates bedropfs + kaiHEN from the embedded stage with no PC involved.
 */

import {readFile} from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import {createInterface} from "node:readline";
import {fileURLToPath} from "node:url";
import {buildPersistentImage, MAX_LOADER_BYTES, PERSIST_PROFILE} from "./persist-build.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ARTIFACT_DIR = path.join(ROOT, "dist/persist");
const INSTALL_PAYLOAD = path.join(ARTIFACT_DIR, "install-payload.js");
const UNINSTALL_PAYLOAD = path.join(ARTIFACT_DIR, "uninstall-payload.js");
const MANIFEST = path.join(ARTIFACT_DIR, "manifest.json");
const RESPONSE_TIMEOUT_MS = 180_000;

function usage() {
    return "Usage: npm run persist -- <console-ip> [--uninstall] [--yes] [--port 9026] " +
        "[--no-build] [--runner-main <path>] [--runner-index <path>] " +
        "[--debug-payload | --no-minify-payload]\n" +
        "       npm run persist -- --build-only";
}

function sendAndWait(host, port, payload, timeoutMs = RESPONSE_TIMEOUT_MS) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let settled = false;
        const socket = net.createConnection({host, port});
        const timeout = setTimeout(() => {
            finish(new Error("The loader did not finish the payload in time"));
            socket.destroy();
        }, timeoutMs);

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
        socket.once("error", error => {
            const partial = Buffer.concat(chunks).toString("utf8");
            finish(new Error("Could not reach the bedROP runner at " +
                host + ":" + port + " - is Minecraft at 'Awaiting payload'? (" + error.message + ")" +
                (partial ? "\n--- console output before the connection dropped ---\n" + partial : "")));
        });
        socket.once("close", hadError => {
            if (settled) {
                return;
            }

            if (hadError) {
                const partial = Buffer.concat(chunks).toString("utf8");
                finish(new Error("Connection to the loader was interrupted" +
                    (partial ? "\n--- console output before the connection dropped ---\n" + partial : "")));
                return;
            }

            finish(null, Buffer.concat(chunks).toString("utf8"));
        });
    });
}

async function confirmAction(action, assumedYes) {
    if (assumedYes) {
        return true;
    }

    console.log("About to " + action + ".");
    console.log("This writes to the Payload runner resource pack inside Minecraft's user0 save data; " +
        "it does not touch the game save, does not send payloads, and can be reverted with --uninstall.");
    console.log("Read BRICK_RISKS.md before running any exploit. Tested with Minecraft Bedrock 1.26.62 and kaiHEN 20261201.");

    if (!process.stdin.isTTY) {
        throw new Error("Refusing to continue without --yes on a non-interactive terminal");
    }

    const rl = createInterface({input: process.stdin, output: process.stdout});

    try {
        const answer = (await rl.question("Type yes to continue: ")).trim().toLowerCase();

        return answer === "yes" || answer === "y";
    } finally {
        rl.close();
    }
}

async function loadPayload(options) {
    const payloadPath = options.uninstall ? UNINSTALL_PAYLOAD : INSTALL_PAYLOAD;
    const manifestText = await readFile(MANIFEST, "utf8");
    const manifest = JSON.parse(manifestText);
    const payloadBytes = await readFile(payloadPath);

    if (manifest.profile !== PERSIST_PROFILE) {
        throw new Error("Persistent artifacts do not match this tool; rerun without --no-build");
    }

    if (!payloadBytes.length || payloadBytes.length >= MAX_LOADER_BYTES) {
        throw new Error("Persistence payload is empty or exceeds the runner limit; rerun without --no-build");
    }

    if (payloadBytes.some(byte => byte > 0x7f)) {
        throw new Error("Persistence payload is not ASCII; rerun without --no-build");
    }

    return {manifest, payload: payloadBytes.toString("ascii"), label: options.uninstall ? "uninstall" : "install"};
}

export function parseArgs(args) {
    const positional = [];
    const options = {
        port: 9026,
        uninstall: false,
        rebuild: true,
        assumedYes: false,
        buildOnly: false,
        debugPayload: false,
        minifyPayload: true,
        payloadModeSpecified: false,
        runnerMain: "",
        runnerIndex: ""
    };

    for (let index = 0; index < args.length; index++) {
        const arg = args[index];

        if (arg === "--uninstall") {
            options.uninstall = true;
            continue;
        }

        if (arg === "--yes" || arg === "-y") {
            options.assumedYes = true;
            continue;
        }

        if (arg === "--no-build") {
            options.rebuild = false;
            continue;
        }

        if (arg === "--build-only") {
            options.buildOnly = true;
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

        if (arg === "--port") {
            const value = args[++index];

            if (!value) {
                throw new Error("Missing value for --port");
            }

            options.port = Number(value);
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

    if (options.buildOnly) {
        if (positional.length) {
            throw new Error("--build-only does not take a console IP");
        }
    } else if (positional.length !== 1) {
        throw new Error(usage());
    }

    if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535) {
        throw new Error("Invalid port");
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

    return {host: positional[0] || "", ...options};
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

    if (options.buildOnly) {
        return;
    }

    const {payload, label} = await loadPayload(options);
    const allowed = await confirmAction(options.uninstall ?
        "uninstall the bedropfs/kaiHEN auto-run from Minecraft's Payload runner pack" :
        "install the bedropfs/kaiHEN auto-run into Minecraft's Payload runner pack", options.assumedYes);

    if (!allowed) {
        console.log("Cancelled.");
        process.exitCode = 1;
        return;
    }

    console.log("Sending " + label + " payload to " + options.host + ":" + options.port +
        " (" + Buffer.byteLength(payload, "ascii") + " bytes)...");
    const output = await sendAndWait(options.host, options.port, payload);

    if (output) {
        process.stdout.write(output);

        if (!output.endsWith("\n")) {
            process.stdout.write("\n");
        }
    }

    const failureLine = output.split(/\r?\n/).find(line =>
        line.startsWith("persist install failed: ") ||
        line.startsWith("persist uninstall failed: ") ||
        line.startsWith("Installation failed: ") ||
        line.startsWith("Error in payload: ")
    );

    if (failureLine) {
        throw new Error(failureLine);
    }

    const marker = options.uninstall ? "persist uninstall: OK" : "persist install: OK";

    if (!output.includes(marker)) {
        throw new Error("No completion marker reached the PC; check the Minecraft screen before retrying");
    }

    if (options.uninstall) {
        console.log("Uninstalled. Close Minecraft normally and reopen it; the original Awaiting payload runner is restored.");
    } else {
        console.log("Installed. Close Minecraft normally, reopen it and press Play: bedropfs + kaiHEN now " +
            "run from the resource pack with no PC. After '=== HEN IS RUNNING ===', close Minecraft normally " +
            "and hold R while opening a game twice.");
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        await main();
    } catch (error) {
        console.error("Persistence failed: " + error.message);
        process.exitCode = 1;
    }
}
