(async function () {
    var PACK = "user0:/games/com.mojang/resource_packs/payload";
    var DELETE = ["hbui/bedropfs-runner.js","hbui/bedropfs-persist.js","hbui/index.before-bedropfs.html","bedropfs-persist.json"];
    var ORIGINAL_INDEX = "PCFkb2N0eXBlIGh0bWw+DQo8aHRtbD4NCiAgPGhlYWQ+DQogICAgPG1ldGEgaHR0cC1lcXVpdj0iQ29udGVudC10eXBlIiBjb250ZW50PSJ0ZXh0L2h0bWw7IGNoYXJzZXQ9dXRmLTgiIC8+DQogICAgPG1ldGENCiAgICAgIG5hbWU9InZpZXdwb3J0Ig0KICAgICAgY29udGVudD0id2lkdGg9ZGV2aWNlLXdpZHRoLGluaXRpYWwtc2NhbGU9MSxzaHJpbmstdG8tZml0PW5vLHZpZXdwb3J0LWZpdD1jb3ZlciINCiAgICAvPg0KICAgIDxtZXRhIG5hbWU9ImFwcGxlLW1vYmlsZS13ZWItYXBwLWNhcGFibGUiIGNvbnRlbnQ9InllcyIgLz4NCiAgICA8c2NyaXB0IGRlZmVyPSJkZWZlciIgc3JjPSIvaGJ1aS9pbmRleC0xOTYzNjJkNzMyMTBkNWE4MDMzOS5qcyI+PC9zY3JpcHQ+DQogICAgPGxpbmsgaHJlZj0iL2hidWkvaW5kZXgtOGE2MmM1NDFlZDVmMzQ0YmUwMGYuY3NzIiByZWw9InN0eWxlc2hlZXQiIC8+DQogICAgPGxpbmsgaHJlZj0iL2hidWkvbWVudXMtdGhlbWUtZWQxZTkwNjViMDE5ZDVmNDQyN2YuY3NzIiByZWw9InN0eWxlc2hlZXQiIC8+DQogICAgPGxpbmsNCiAgICAgIGhyZWY9Ii9oYnVpL2dhbWVwbGF5LXRoZW1lLTkyMmU3YzE1Y2QzNTMyNmQ0YTZhLmNzcyINCiAgICAgIHJlbD0ic3R5bGVzaGVldCINCiAgICAvPg0KICAgIDxzY3JpcHQgZGVmZXI9ImRlZmVyIiBzcmM9Ii9oYnVpL21haW4uanMiPjwvc2NyaXB0Pg0KICA8L2hlYWQ+DQogIDxib2R5IHN0eWxlPSJiYWNrZ3JvdW5kLWNvbG9yOiBibHVlIj4NCiAgICA8ZGl2IGlkPSJyb290Ij48L2Rpdj4NCiAgPC9ib2R5Pg0KPC9odG1sPg0K";
    var B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    function persistCString(text) {
        if (typeof alloc_string === "function") return alloc_string(text);
        var addr = malloc(text.length + 1);
        for (var i = 0; i < text.length; i++) write8(addr + BigInt(i), BigInt(text.charCodeAt(i)));
        write8(addr + BigInt(text.length), 0n);
        return addr;
    }
    function persistFopen(name, mode) {
        if (typeof fopen === "function") return fopen(name, mode);
        var a = persistCString(name), b = persistCString(mode);
        var h = call_rop(sdk_base + 0x56de90n, a, b);
        free(a); free(b);
        return h;
    }
    function persistFwrite(ptr, size, count, handle) {
        if (typeof fwrite === "function") return fwrite(ptr, size, count, handle);
        return call_rop(sdk_base + 0x646770n, ptr, BigInt(size), BigInt(count), handle);
    }
    function persistFclose(handle) {
        if (typeof fclose === "function") return fclose(handle);
        return call_rop(sdk_base + 0x595b00n, handle);
    }
    function persistDelete(path) {
        if (typeof delete_file === "function") return delete_file(path);
        var a = persistCString(path);
        var r = BigInt.asIntN(32, call_rop(sdk_base + 0x094c00n, a));
        free(a);
        return r;
    }
    function persistCommit(mount) {
        if (typeof commitSaveData === "function") return commitSaveData(mount);
        var a = persistCString(mount);
        var r = call_rop(sdk_base + 0xab580n, a);
        free(a);
        return r;
    }
    function decodeBase64(text) {
        var out = [];
        var acc = 0;
        var bits = 0;
        for (var i = 0; i < text.length; i++) {
            var c = text.charAt(i);
            if (c === "=") break;
            var v = B64.indexOf(c);
            if (v < 0) continue;
            acc = (acc << 6) | v;
            bits += 6;
            if (bits >= 8) {
                bits -= 8;
                out.push((acc >> bits) & 255);
            }
        }
        return out;
    }
    function writeFile(target, b64) {
        var bytes = decodeBase64(b64);
        var handle = persistFopen(target, "wb");
        if (!handle) throw new Error("open failed: " + target);
        try {
            var chunk = 65536;
            var buffer = malloc(chunk);
            if (!buffer) throw new Error("malloc failed");
            try {
                for (var at = 0; at < bytes.length; at += chunk) {
                    var len = Math.min(chunk, bytes.length - at);
                    for (var i = 0; i < len; i++) {
                        write8(buffer + BigInt(i), BigInt(bytes[at + i]));
                    }
                    var wrote = persistFwrite(buffer, 1, len, handle);
                    if (Number(wrote) !== len) {
                        throw new Error("short write " + target + ": " + wrote + "/" + len);
                    }
                }
            } finally {
                free(buffer);
            }
        } finally {
            persistFclose(handle);
        }
    }
    try {
        var probe = persistFopen(PACK + "/hbui/main.js", "rb");
        if (!probe) throw new Error("bedROP Payload runner pack not found at " + PACK);
        persistFclose(probe);
        writeFile(PACK + "/hbui/index.html", ORIGINAL_INDEX);
        await log("persist uninstall: restored hbui/index.html");
        for (var d = 0; d < DELETE.length; d++) {
            try {
                var removed = persistDelete(PACK + "/" + DELETE[d]);
                await log("persist uninstall: removed " + DELETE[d] + " (" + String(removed) + ")");
            } catch (error) {
                await log("persist uninstall: delete failed " + DELETE[d] + ": " +
                    String(error && error.message ? error.message : error));
            }
        }
        var committed = persistCommit("user0");
        await log("persist uninstall: committed user0 (" + String(committed) + ")");
        await log("persist uninstall: OK - restart Minecraft");
    } catch (error) {
        await log("persist uninstall failed: " + String(error && error.message ? error.message : error));
        throw error;
    }
})()
