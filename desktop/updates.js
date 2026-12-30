import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import semver from "semver";

const repo = "15356450972/miaowu-canvas";
const releaseApi = `https://api.github.com/repos/${repo}/releases/latest`;
class ReleaseError extends Error {}

export function selectRelease(release, current, platform, arch) {
    const tag = release.tag_name;
    const version = /^desktop-v(\d+\.\d+\.\d+)$/.exec(tag)?.[1];
    if (release.draft || release.prerelease || !semver.valid(version)) throw new ReleaseError("暂未找到桌面正式版");
    if (!semver.gt(version, current)) return { version };

    const windows = platform === "win32" && arch === "x64";
    if (!windows && !(platform === "darwin" && arch === "arm64")) throw new ReleaseError("当前系统暂无匹配的安装包");
    const name = `Miaowu-Drama-${version}-${windows ? "Windows-x64.exe" : "macOS-arm64.dmg"}`;
    const base = `https://github.com/${repo}/releases/download/${tag}/`;
    const asset = release.assets.find((item) => item.name === name && item.browser_download_url === base + name);
    if (!asset || !/^sha256:[a-f0-9]{64}$/.test(asset.digest) || !Number.isSafeInteger(asset.size) || asset.size <= 0) {
        throw new ReleaseError("缺少对应安装包或校验信息");
    }
    if (windows && !release.assets.some((item) => item.name === "latest.yml")) throw new ReleaseError("缺少 Windows 更新清单");
    return { version, notes: release.body?.trim() || "", file: { name, base, size: asset.size, digest: asset.digest } };
}

async function verify(path, file) {
    const hash = createHash("sha256");
    let size = 0;
    for await (const chunk of createReadStream(path)) {
        hash.update(chunk);
        size += chunk.length;
    }
    if (size !== file.size || `sha256:${hash.digest("hex")}` !== file.digest) throw new Error("更新文件校验失败");
}

async function downloadDmg(fetch, directory, file, progress) {
    await mkdir(directory, { recursive: true });
    const path = join(directory, file.name);
    try {
        await verify(path, file);
        return path;
    } catch {
        // The cached DMG may have been removed or moved by the user.
    }
    const temp = path + ".part";
    await rm(temp, { force: true });
    try {
        const response = await fetch(file.base + file.name, { credentials: "omit" });
        if (!response.ok || !response.body) throw new Error("下载失败");
        const input = Readable.fromWeb(response.body);
        let bytes = 0;
        input.on("data", (chunk) => {
            bytes += chunk.length;
            if (bytes > file.size) input.destroy(new Error("下载文件大小不符"));
            else progress(bytes * 100 / file.size);
        });
        await pipeline(input, createWriteStream(temp, { flags: "wx" }));
        await verify(temp, file);
        await rename(temp, path);
        return path;
    } finally {
        await rm(temp, { force: true });
    }
}

export function createUpdates({ current, platform, arch, directory, fetch, createWindowsUpdater, openDmg, notify }) {
    const initial = { platform, current, status: "idle" };
    let state = initial;
    let ready;
    const set = (next) => {
        state = next;
        notify(state);
    };
    const progress = (percent) => {
        const value = Math.floor(percent);
        if (state.status === "downloading" && value !== state.percent) set({ ...state, percent: value });
    };

    async function check() {
        if (["checking", "downloading", "installing"].includes(state.status)) return;
        set({ ...initial, status: "checking" });
        ready = undefined;
        try {
            const response = await fetch(releaseApi, { credentials: "omit", cache: "no-store", headers: { Accept: "application/vnd.github+json" } });
            if (!response.ok) throw new Error("检查失败");
            const { version, notes, file } = selectRelease(await response.json(), current, platform, arch);
            if (!file) return set({ ...initial, version, notes, status: "current" });
            set({ ...initial, version, notes, status: "downloading", percent: 0 });
            if (platform === "win32") {
                const updater = createWindowsUpdater({ provider: "generic", url: file.base, channel: "latest" });
                updater.autoDownload = false;
                updater.autoInstallOnAppQuit = false;
                updater.allowPrerelease = false;
                updater.allowDowngrade = false;
                updater.disableWebInstaller = true;
                updater.disableDifferentialDownload = true;
                updater.on("download-progress", ({ percent }) => progress(percent));
                updater.on("error", () => {
                    if (state.status === "installing" && ready?.updater === updater) fail();
                });
                const result = await updater.checkForUpdates();
                const info = result?.updateInfo;
                if (!result?.isUpdateAvailable || info.version !== version || info.files?.length !== 1 ||
                    info.files[0].url !== file.name || !info.files[0].sha512 || info.packages) throw new Error("更新清单不匹配");
                const [path] = await updater.downloadUpdate();
                await verify(path, file);
                ready = { path, file, updater };
            } else {
                ready = { path: await downloadDmg(fetch, directory, file, progress), file };
            }
            set({ ...state, status: "ready", percent: 100 });
        } catch (error) {
            fail(error);
        }
    }

    function fail(cause) {
        ready = undefined;
        const error = cause instanceof ReleaseError ? cause.message :
            state.status === "checking" ? "检查更新失败，请检查网络后重试" :
            state.status === "installing" ? "安装包校验或打开失败，请重新检查更新" : "下载或校验失败，可继续使用当前版本";
        set({ ...state, status: "error", error });
    }

    async function install() {
        if (state.status !== "ready" || !ready) return;
        set({ ...state, status: "installing" });
        try {
            await verify(ready.path, ready.file);
            if (ready.updater) ready.updater.quitAndInstall(true, true);
            else await openDmg(ready.path);
        } catch {
            fail();
        }
    }

    return { check, install, getState: () => state };
}
