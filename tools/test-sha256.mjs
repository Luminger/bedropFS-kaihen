/*
 * Host-side checks for the console's pure-JS SHA-256 against Node's crypto.
 */

import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {createSha256, sha256} from "../src/kaihen/sha256.mjs";

function nodeSha256(bytes) {
    return createHash("sha256").update(Buffer.from(bytes)).digest("hex");
}

for (let length = 0; length <= 260; length++) {
    const bytes = Array.from({length}, (_, index) => (index * 37 + 11) & 0xff);
    assert.equal(sha256(bytes), nodeSha256(bytes), "single-shot length " + length);
}

const data = Array.from({length: 100000}, (_, index) => (index * 13 + index >> 3) & 0xff);
const chunked = createSha256();
let offset = 0;
for (const size of [0, 1, 63, 64, 65, 4096, 65536, 129, 100000]) {
    const end = Math.min(offset + size, data.length);
    chunked.update(data.slice(offset, end));
    offset = end;
}
chunked.update(data.slice(offset));
assert.equal(chunked.hex(), nodeSha256(data), "chunked update matches Node crypto");

console.log("sha256 tests passed");
