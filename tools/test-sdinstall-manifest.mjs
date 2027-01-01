/*
 * Host-side checks for the pack-installed SD file manifest parser and validator.
 */

import assert from "node:assert/strict";

globalThis.__BEDROPFS_CORE_API__ = {};

const {parseSdcardManifest, validateSdcardManifest} =
    await import("../src/kaihen/sdinstall.mjs");
const {sha256} = await import("../src/kaihen/sha256.mjs");

function textBytes(text) {
    return Array.from(Buffer.from(text, "utf8"));
}

const valid = {
    schema: 1,
    files: [{
        path: "/kaihen/bin/ro/main",
        source: "sdcard/kaihen/bin/ro/main",
        size: 44297,
        sha256: sha256([])
    }]
};
const validBytes = textBytes(JSON.stringify(valid));

assert.deepEqual(parseSdcardManifest(validBytes), validateSdcardManifest(valid));
assert.equal(validateSdcardManifest({schema: 1, files: []}).files.length, 0);
assert.throws(() => parseSdcardManifest(textBytes("{")), /not valid JSON/);
assert.throws(() => validateSdcardManifest(null), /unsupported shape/);
assert.throws(() => validateSdcardManifest({schema: 2, files: []}), /unsupported shape/);
assert.throws(() => validateSdcardManifest({schema: 1, files: "x"}), /unsupported shape/);
assert.throws(() => validateSdcardManifest({schema: 1,
    files: Array.from({length: 513}, (_, index) => ({
        path: "/f" + index, source: "sdcard/f" + index, size: 0,
        sha256: sha256([])
    }))}), /unsupported shape/);

const badEntries = [
    null,
    {},
    {...valid.files[0], path: "kaihen/bin/ro/main"},
    {...valid.files[0], path: "/kaihen/../ro/main"},
    {...valid.files[0], path: "/kaihen//ro/main"},
    {...valid.files[0], path: "/kaihen\\bin\\ro\\main"},
    {...valid.files[0], source: "/sdcard/kaihen/bin/ro/main"},
    {...valid.files[0], source: "sdcard/../kaihen/bin/ro/main"},
    {...valid.files[0], size: -1},
    {...valid.files[0], size: 0x8000001},
    {...valid.files[0], sha256: "1234"},
    {...valid.files[0], sha256: "A".repeat(64)}
];

for (const entry of badEntries) {
    assert.throws(() => validateSdcardManifest({schema: 1, files: [entry]}),
                  /invalid file entry|unsupported shape/);
}

assert.throws(() => validateSdcardManifest({schema: 1, files: [valid.files[0],
    {...valid.files[0], source: "sdcard/other"}]}), /repeats/);
assert.throws(() => validateSdcardManifest({schema: 1, files: [valid.files[0],
    {...valid.files[0], path: "/kaihen/bin/hen/main"}]}), /repeats/);

// A one-character relative source or target is valid.
const short = {schema: 1, files: [{path: "/a", source: "a", size: 0,
    sha256: sha256([])}]};
assert.equal(validateSdcardManifest(short).files[0].path, "/a");

console.log("SD install manifest tests passed");
