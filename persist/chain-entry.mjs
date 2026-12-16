// bedropfs persistent chain entry: one eval runs PID promotion and then
// starts kaiHEN. Used by the Minecraft resource-pack auto-run payload.

import coreRuntime from "../src/core/runtime.mjs";
import {PAYLOAD_VERSION} from "../src/version.mjs";
import {run as runPromotion} from "../src/core.js";
import {run as runKaihen} from "../src/kaihen.js";
import {SD_MANIFEST} from "../src/kaihen/state.mjs";

const {log} = coreRuntime;

function hasRetainedSession() {
    const fsp = globalThis.fspSrv;
    const mem = globalThis.fsMemory;

    return Boolean(fsp && typeof fsp.handle === "number" && fsp.rootObj &&
        mem && mem.candidateHandle && mem.endpoint && mem.domainLayout);
}

export async function run() {
    await log("PERSIST: starting bedropfs promotion (auto-run, no PC) - kaiHEN payload v" +
        PAYLOAD_VERSION);
    await runPromotion();

    if (!hasRetainedSession()) {
        throw new Error("PERSIST: promotion did not retain a session; " +
            "check the verdict above and hard reboot (hold power 15 seconds) " +
            "before the next attempt");
    }

    await log("PERSIST: promotion retained a session; starting kaiHEN");
    globalThis.__KH_MODE = "run";
    globalThis.__KH_SKIP = ["dx", "probes"];
    globalThis.__KH_MANIFEST = SD_MANIFEST;
    await runKaihen();
    await log("PERSIST: kaiHEN chain returned");
}
