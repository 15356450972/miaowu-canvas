import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createUpdates, selectRelease } from "./updates.js";

const version = "1.2.3";
const payload = Buffer.from("mock installer");
const current = "1.2.3-rc.4";
const base = "https://github.com/15356450972/miaowu-canvas/releases/download/desktop-v1.2.3/";
const release = {
    tag_name: "desktop-v" + version,
    body: "更新说明",
    assets: ["Miaowu-Drama-1.2.3-macOS-arm64.dmg", "Miaowu-Drama-1.2.3-Windows-x64.exe", "latest.yml"].map((name) => ({
        name, browser_download_url: base + name, size: payload.length, digest: "sha256:" + createHash("sha256").update(payload).digest("hex"),
    })),
};

async function fixture(t, params = {}) {
    const directory = await mkdtemp(join(tmpdir(), "miaowu-test-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const events = [];
    const opened = [];
    const requests = [];
    const api = createUpdates({
        platform: "darwin", arch: "arm64", current, directory,
        fetch: async (url) => {
            requests.push(url);
            if (url === "https://api.github.com/repos/15356450972/miaowu-canvas/releases/latest") return Response.json(release);
            assert.equal(url, release.assets[0].browser_download_url);
            return new Response(payload);
        },
        notify: (state) => events.push(state),
        openDmg: async (path) => opened.push(path),
        ...params,
    });
    return { ...api, directory, events, opened, requests };
}

test("only a newer desktop stable release for this OS and architecture is eligible", () => {
    const select = (data, ver = current) => selectRelease(data, ver, "darwin", "arm64");
    assert.equal(select(release).version, version);
    assert.equal(select(release).file.name, release.assets[0].name);
    assert.equal(select(release, version).file, undefined);
    assert.equal(select(release, "1.3.0-rc.1").file, undefined);
    for (const patch of [{ draft: true }, { prerelease: true }, { tag_name: "desktop-v1.2.4-rc.1" }, { tag_name: "v1.2.4" }, { assets: [] }]) {
        assert.throws(() => select({ ...release, ...patch }));
    }
    for (const patch of [{ digest: null }, { browser_download_url: "https://example.invalid/file" }]) {
        assert.throws(() => select({ ...release, assets: [{ ...release.assets[0], ...patch }] }));
    }
    assert.throws(() => selectRelease(release, current, "win32", "arm64"));
    assert.throws(() => selectRelease({ ...release, assets: release.assets.slice(0, 2) }, current, "win32", "x64"));
});

test("Mac downloads once, reuses a verified DMG, and opens only on request", async (t) => {
    const api = await fixture(t);
    await writeFile(join(api.directory, release.assets[0].name + ".part"), "partial");
    await Promise.all([api.check(), api.check()]);
    assert.equal(api.getState().status, "ready");
    assert.equal(api.getState().notes, "更新说明");
    assert.equal(api.requests.length, 2);
    assert.ok(api.events.some((s) => s.status === "downloading" && s.percent === 100));
    await api.check();
    assert.equal(api.requests.length, 3);
    assert.deepEqual(api.opened, []);
    await Promise.all([api.install(), api.install()]);
    assert.equal(api.opened.length, 1);
    assert.deepEqual(await readFile(api.opened[0]), payload);
});

test("Mac keeps the app open when the DMG cannot be opened, then reuses the download", async (t) => {
    let attempts = 0;
    const api = await fixture(t, { openDmg: async () => {
        if (++attempts === 1) throw new Error("could not mount");
    } });
    await api.check();
    await api.install();
    assert.equal(api.getState().status, "error");
    await api.check();
    await api.install();
    assert.equal(attempts, 2);
    assert.equal(api.requests.filter((url) => url.startsWith(base)).length, 1);
});

test("network and corrupt downloads leave the running application alone, retry is explicit", async (t) => {
    const api = await fixture(t, { fetch: async (url) => url.startsWith(base) ? new Response("wrong") : Response.json(release) });
    await api.check();
    assert.equal(api.getState().status, "error");
    assert.deepEqual(await readdir(api.directory), []);
    await api.install();
    assert.deepEqual(api.opened, []);
    let offline = true;
    const other = await fixture(t, { current: version, fetch: async () => offline ? new Response("", { status: 503 }) : Response.json(release) });
    await other.check();
    assert.equal(other.getState().status, "error");
    offline = false;
    await other.check();
    assert.equal(other.getState().status, "current");
});

test("revalidate the file before opening, including an already downloaded package", async (t) => {
    const api = await fixture(t);
    await api.check();
    await writeFile(join(api.directory, release.assets[0].name), Buffer.alloc(payload.length));
    await api.install();
    assert.equal(api.getState().status, "error");
    assert.deepEqual(api.opened, []);
});

test("Windows uses a matching stable manifest and only installs on confirmation", async (t) => {
    const updater = new EventEmitter();
    const installs = [];
    const info = { version, files: [{ url: release.assets[1].name, sha512: createHash("sha512").update(payload).digest("base64") }] };
    const api = await fixture(t, {
        platform: "win32", arch: "x64",
        createWindowsUpdater: (options) => {
            assert.equal(options.url, base);
            assert.equal(options.channel, "latest");
            return updater;
        },
    });
    updater.checkForUpdates = async () => ({ isUpdateAvailable: true, updateInfo: info });
    updater.downloadUpdate = async () => {
        const path = join(api.directory, release.assets[1].name);
        await writeFile(path, payload);
        updater.emit("download-progress", { percent: 42 });
        return [path];
    };
    updater.quitAndInstall = (...args) => installs.push(args);
    info.version = "2.0.0";
    await api.check();
    assert.equal(api.getState().status, "error");
    info.version = version;
    await api.check();
    assert.equal(api.getState().status, "ready");
    assert.equal(updater.autoInstallOnAppQuit, false);
    assert.equal(updater.allowDowngrade, false);
    assert.equal(updater.allowPrerelease, false);
    assert.ok(api.events.some((s) => s.percent === 42));
    assert.deepEqual(installs, []);
    await api.install();
    assert.deepEqual(installs, [[true, true]]);
    updater.emit("error", new Error("installer not available"));
    assert.equal(api.getState().status, "error");
});
