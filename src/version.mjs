// CivSwitchFS-kaihen payload version.
//
// Bump this whenever the chain's SD contract changes (manifest shape,
// file list, staging protocol) or behavior a kaiHEN release must
// distinguish. kaiHEN releases declare which payload versions they
// support in /kaihen/kaihen-civswitch.json, keyed "v" + this number
// ({"latest_version": "v5", "support": {"v5": {...}},
// "skip_version_check": false}) — the chain reads that file at startup,
// refuses to run against a kaiHEN release that does not list its
// version, and prints an update notice after a successful run when
// latest_version is newer.
//
// v5: kaiHEN 20261128.1. The release moved to an sdcard/ tree, added
// /kaihen/lib (libounce, libstdc++, OunceVK + Linux-named GL libraries)
// and /kaihen/system.json, and changed every binary's size. Earlier
// payloads do not know those files and would run the release without
// the libraries hbmenu and OunceShell need.
//
// v6: kaiHEN 20261201. Same sdcard/ tree, but ro/main and hen/main were
// rebuilt (game/main, bootstrap.bin, the libraries and the homebrew are
// byte-identical), system.json only changed its release stamp, and the
// release added /kaihen/bin/attach/subsdk, the HEN's process-attach
// module. A v5 payload does not know that file and would boot the 20261201
// HEN without it, so the release descriptor carries both a v6 entry (with
// attach) and a v5 entry (without it) — v5 payloads keep working, they
// just do not manage the new file.
//
// v7: kaiHEN 1.0.0. bootstrap.bin, ro/main, hen/main, attach/subsdk,
// system.json and hbmenu.nro changed size; the release added
// /kaihen/bin/creport/rtld (LayeredFS crash reports) and
// /switch/hpak.nro. The bootstrap argument block is unchanged, but an
// older payload would verify the 20261201 sizes and reject the 1.0.0 tree.
export const PAYLOAD_VERSION = 7;

export const PACK_ROOT = "user0:/games/com.mojang/resource_packs/payload";
export const SDCARD_MANIFEST_FILENAME = "bedropfs-sdcard.json";
export const SDCARD_MANIFEST_SCHEMA = 1;
export const SDCARD_MANIFEST_MAX_FILES = 512;
export const SDCARD_FILE_MAX_BYTES = 0x8000000;
export const SDCARD_PATH_MAX_LENGTH = 300;
