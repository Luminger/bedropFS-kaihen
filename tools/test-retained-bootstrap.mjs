/*
 * Host-side checks for the retained cache-array bootstrap guard and the production
 * settings that keep the attempt-2 one-page arm and runaway readback misses out.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import {ROOT} from "./bundle.mjs";
import {createFspIdentityConfig, resolveBurstPages} from "../src/core/config.mjs";

const BYTES_PATH = path.join(ROOT, "src", "core", "analysis", "bytes.js");
vm.runInThisContext(fs.readFileSync(BYTES_PATH, "utf8"));

globalThis.__BEDROPFS_CORE_API__ = {
    waitMs: () => Promise.resolve(),
    AnalysisBytes: globalThis.AnalysisBytes,
    GADGET_MEMSET: 1n,
    allocPage: () => 0n,
    call_rop: () => {},
    closeHandle: () => 0,
    hex32: value => "0x" + (Number(value) >>> 0).toString(16),
    ipcStorageRead: () => ({error: 0}),
    prepPacket: () => {},
    read32: () => 0,
    read64: () => 0n,
    read8: () => 0n,
    sendIPC: () => 0,
    write32: () => {},
    write8: () => {},
    writeXDesc: () => {}
};

const {describeRetainedCacheArraySnapshotFault} =
    await import("../src/core/helpers/util.mjs");

const STORAGE_SIZE = 0x200000;
const PLAN_BYTES = Array.from({length: 0x28}, (_, index) => (index % 7) + 1);
const ARRAY_PLAN = {bytes: PLAN_BYTES, storageSize: STORAGE_SIZE};

function validArraySnapshot() {
    const bytes = new Array(0x5A0).fill(0);

    for (let index = 0; index < 16; index++) {
        bytes[index] = PLAN_BYTES[index];
    }

    return bytes;
}

assert.equal(describeRetainedCacheArraySnapshotFault(validArraySnapshot(), ARRAY_PLAN), null,
             "recognized owned cache array passes");

const movedHeader = validArraySnapshot();
movedHeader[0] ^= 1;
assert.equal(describeRetainedCacheArraySnapshotFault(movedHeader, ARRAY_PLAN), "header+0x00",
             "stale/missing header copy is named");

const flags = validArraySnapshot();
flags[0x10] = 1;
assert.equal(describeRetainedCacheArraySnapshotFault(flags, ARRAY_PLAN), "header+0x10=1",
             "nonzero +0x10 is named");

const pointer = validArraySnapshot();
pointer[0x20] = 0x40;
assert.equal(describeRetainedCacheArraySnapshotFault(pointer, ARRAY_PLAN), "header+0x20",
             "nonzero +0x20 pointer is named");

const dirtyTail = validArraySnapshot();
dirtyTail[0x30 + 0x90 + 0x11] = 1;
dirtyTail[0x30 + 0x90] = 0x40;
dirtyTail[0x30 + 0x90 + 8] = 0x40;
dirtyTail[0x30 + 0x90 + 0x11] = 1;
assert.equal(describeRetainedCacheArraySnapshotFault(dirtyTail, ARRAY_PLAN), "tail-guard",
             "unrecognized tail is named");

// ----- production schedules -----

const schedule = createFspIdentityConfig().BURST_PAGE_SCHEDULE;

assert.deepEqual(schedule, [0, 1, 2, 2, 2, 2],
                 "burst schedule sweeps held=0/1/2 then retries the safe held=2 shape");
assert.equal(resolveBurstPages(schedule, 2), 1, "attempt 2 holds one page as in run 42");
assert.equal(resolveBurstPages(schedule, 3), 2, "attempt 3 keeps the known-good two-page arm");
assert.equal(resolveBurstPages(schedule, 4), 2, "attempt 4 never charges held=3 over-carve");

const config = createFspIdentityConfig();
assert.equal(config.READBACK_FAILURE_ABORT_ATTEMPTS, 3,
             "three consecutive readback misses stop a dead boot before held=3");
assert.equal(createFspIdentityConfig({attempt: 2, holdPages: 1}).CLASS_PAGE_BURST_PAGES, 1,
             "an explicit plan-held page count overrides attempt-indexed burst pages");
assert.equal(createFspIdentityConfig({attempt: 5, holdPages: 0}).CLASS_PAGE_BURST_PAGES, 0,
             "a retry after a hit can hold zero pages again");
assert.equal(Array.isArray(config.CACHE_ALIAS_PREFIX) && config.CACHE_ALIAS_PREFIX.length, 18,
             "clean alias prefix header is configured");

// ----- direct retained-array bootstrap eligibility -----

const {canBootstrapRetainedArrayDirect} =
    await import("../src/core/steps/promotion.mjs");
const DIRECT_CYCLE = 0x28000;
const DIRECT_CONTROL = 0x4000;
const DIRECT_ANCHOR = 0x37c19d8000;
const DIRECT_READ_OFFSET = DIRECT_CYCLE * 0x100 + 0x140;
const directPlan = {
    target: DIRECT_ANCHOR,
    addressBias: DIRECT_ANCHOR - DIRECT_READ_OFFSET,
    readOffset: DIRECT_READ_OFFSET,
    storageSize: 0x8000000,
    cycle: DIRECT_CYCLE,
    lowerWindow: {proposedStart: DIRECT_ANCHOR - 0x4000000}
};

assert.equal(canBootstrapRetainedArrayDirect(directPlan, directPlan,
                                             DIRECT_ANCHOR - 0x435000, 0x5A0, DIRECT_CONTROL, DIRECT_CYCLE), true,
             "held=1 failure layout (array-anchor = 0x3000 mod 0x28000) bootstraps directly");
assert.equal(canBootstrapRetainedArrayDirect(directPlan, directPlan,
                                             DIRECT_ANCHOR - DIRECT_CYCLE * 10 + 0x2000, 0x5A0, DIRECT_CONTROL, DIRECT_CYCLE), true,
             "the other admitted slab offset (0x2000 mod 0x28000) bootstraps directly");
assert.equal(canBootstrapRetainedArrayDirect(directPlan, directPlan,
                                             DIRECT_ANCHOR - DIRECT_CYCLE * 10 + 0x7000, 0x5A0, DIRECT_CONTROL, DIRECT_CYCLE), false,
             "the held=2 success layout (0x7000 mod 0x28000) keeps the copy-wave path");
assert.equal(canBootstrapRetainedArrayDirect(directPlan, directPlan,
                                             DIRECT_ANCHOR - DIRECT_CYCLE + 0x3DC0, 0x5A0, DIRECT_CONTROL, DIRECT_CYCLE), false,
             "an array span crossing its cache block is refused");
assert.equal(canBootstrapRetainedArrayDirect(directPlan, {...directPlan},
                                             DIRECT_ANCHOR - 0x435000, 0x5A0, DIRECT_CONTROL, DIRECT_CYCLE), false,
             "a plan that is not the active plan is refused");

console.log("retained bootstrap guard: all checks passed");
