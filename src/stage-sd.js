// Stage an SD-card directory from a PC after bedropFS promotion and before
// kaiHEN: each payload is driven by globalThis.__KH_STAGE_COMMAND.

import coreRuntime from "./core/runtime.mjs";
import {createContext, ensureArena, arenaSlots, check} from "./kaihen/state.mjs";
import {stageBegin, stageChunk, stageFinish} from "./kaihen/sdcard.mjs";

const {log} = coreRuntime;

function stageContext() {
    const context = createContext();
    const ledger = globalThis.__KH;

    if (ledger.khStageState) {
        context.arena = ledger.khStageState.arena;
        context.slots = ledger.khStageState.slots;
        return context;
    }

    ensureArena(context);
    arenaSlots(context);
    ledger.khStageState = {arena: context.arena, slots: context.slots};
    return context;
}

async function report(command, result) {
    await log("STAGE-SD " + JSON.stringify({action: command.action, ...result}));
    return result;
}

export async function run() {
    const command = globalThis.__KH_STAGE_COMMAND;
    check(command && typeof command === "object",
          "missing SD stage command");
    const context = stageContext();
    switch (command.action) {
        case "begin":
            await report(command,
                         stageBegin(context, command.name, command.path, command.size));
            return;
        case "chunk":
            await report(command,
                         stageChunk(context, command.name, command.offset, command.data));
            return;
        case "finish":
            await report(command, stageFinish(context, command.name));
            return;
        default:
            check(false, "unknown SD stage action: " + String(command.action));
    }
}
