/*
 * Host-side checks for the kaiHEN payload version and SD file manifest.
 */

import assert from "node:assert/strict";

globalThis.__BEDROPFS_CORE_API__ = {};

const {PAYLOAD_VERSION} = await import("../src/version.mjs");
const {SD_MANIFEST} = await import("../src/kaihen/state.mjs");

assert.equal(PAYLOAD_VERSION, 7);

const expectedSizes = new Map([
    ["/kaihen/bin/bootstrap.bin", 35016],
    ["/kaihen/bin/ro/main", 44297],
    ["/kaihen/bin/hen/main", 284448],
    ["/kaihen/bin/game/main", 71915],
    ["/kaihen/bin/attach/subsdk", 1247],
    ["/kaihen/bin/creport/rtld", 31270],
    ["/kaihen/system.json", 1362],
    ["/kaihen/lib/libounce.so.1", 2355200],
    ["/kaihen/lib/libstdc++.so.6", 2756608],
    ["/kaihen/lib/libouncevk.so.1", 9277440],
    ["/kaihen/lib/libouncevk-gl.so.1", 12644352],
    ["/kaihen/lib/libvulkan.so.1", 12288],
    ["/kaihen/lib/libEGL.so.1", 12288],
    ["/kaihen/lib/libGLESv2.so.2", 12288],
    ["/kaihen/lib/libGL.so.1", 12288],
    ["/hbmenu.nro", 11881086],
    ["/switch/ounceshell/ounceshell.nro", 22352203],
    ["/switch/hpak.nro", 1054601]
]);
const manifestByPath = new Map(Object.values(SD_MANIFEST)
    .map(item => [item.path, item]));

assert.deepEqual([...manifestByPath.keys()].sort(), [...expectedSizes.keys()].sort(),
                 "SD manifest paths match kaiHEN 1.0.0");

for (const [path, size] of expectedSizes) {
    assert.equal(manifestByPath.get(path).size, size, path + " size matches kaiHEN 1.0.0");
}

for (const name of ["creport", "system", "hbmenu", "programs", "hpak"]) {
    assert.equal(SD_MANIFEST[name].optional, true, name + " is optional");
}

for (const name of ["bootstrap", "ro", "hen", "game", "attach"]) {
    assert.equal(SD_MANIFEST[name].optional, undefined, name + " is required");
}

console.log("kaiHEN manifest tests passed");
