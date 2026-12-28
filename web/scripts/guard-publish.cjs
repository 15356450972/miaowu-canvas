#!/usr/bin/env node
// Project upload guard. Installed copies also run when switching to an older branch.
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const git = (args, input) => execFileSync("git", ["--no-replace-objects", ...args], { input, maxBuffer: Infinity });
const localDir = path.join(os.homedir(), ".infinite-canvas");
const localTexts = [path.join(localDir, "agent-instructions.md"), path.join(localDir, "quiet-storyboard.md"), "AGENTS.md"].flatMap((source) => {
    if (!fs.existsSync(source)) return [];
    const text = fs.readFileSync(source, "utf8").trim();
    return text ? [text, JSON.stringify(text).slice(1, -1)] : [];
});

function reject(file) {
    throw new Error("禁止提交、推送或打包本地 Skill、指令及其副本。请移出发布范围后重试：" + JSON.stringify(file));
}

function checkPath(file) {
    const name = file.normalize("NFKC").toLowerCase().replaceAll("\\", "/");
    if (/^canvas-agent\/(src\/skills\/store(?:\.test)?\.ts|dist\/skills\/store\.(js|d\.ts))$/.test(name) || name === ".agents/plugins/marketplace.json") return;
    if (/(^|\/)(\.(git|agents|claude|codex|cursor|windsurf|gemini|clinerules)|skills?|instructions?|\.github\/(agents|prompts|instructions))\//.test(name)
        || /指令|技能|提示词|(^|\/)(agents?|claude|gemini)(\.[^/]*)?\.md$/.test(name)
        || /(^|\/)(skills?-lock\.json|quiet-storyboard\.md|\.(cursorrules|windsurfrules|clinerules))$/.test(name)
        || /(skill|instruction|prompt|quiet-storyboard)[^/]*\.(md|mdc|txt|markdown|yaml|yml|json|jsonc|toml|xml|rst)$/.test(name)
        || /\.(skill|mdc|zip|7z|rar|tgz|tar|tar\.gz|dmg|exe|asar|bundle)$/.test(name)) reject(file);
}

function checkContent(file, data) {
    const text = data.toString("utf8").trimStart();
    const header = /^---\r?\n([\s\S]*?)\r?\n---/m.exec(text)?.[1];
    if ((header && /^name\s*:/mi.test(header) && /^description\s*:/mi.test(header))
        || /^#\s*(AGENTS\.md|Infinite Canvas Agent|.*指令|SKILL\.md)/i.test(text)
        || localTexts.some((value) => text.includes(value))) reject(file);
}

function checkFiles(dir) {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, item.name);
        checkPath(path.relative(path.resolve(__dirname, "../.."), file));
        if (item.isDirectory()) checkFiles(file);
        else if (item.isFile()) checkContent(file, fs.readFileSync(file));
        else reject(file);
    }
}

function checkTrees(trees) {
    const seen = new Set();
    for (const tree of trees) {
        const blobs = new Map();
        for (const entry of git(["ls-tree", "-rz", tree]).toString().split("\0")) {
            if (!entry) continue;
            const tab = entry.indexOf("\t");
            const [, type, id] = entry.slice(0, tab).split(" ");
            const file = entry.slice(tab + 1);
            checkPath(file);
            if (type === "blob" && !seen.has(id)) blobs.set(id, file);
        }
        if (!blobs.size) continue;
        const batch = git(["cat-file", "--batch"], [...blobs.keys()].join("\n") + "\n");
        let offset = 0;
        for (const [id, file] of blobs) {
            const start = batch.indexOf(10, offset) + 1;
            const [hash, type, length] = batch.toString("ascii", offset, start - 1).split(" ");
            if (hash !== id || type !== "blob") reject(file);
            offset = start + Number(length) + 1;
            checkContent(file, batch.subarray(start, offset - 1));
            seen.add(id);
        }
    }
}

function install() {
    if (git(["config", "--name-only", "--list"]).toString().split("\n").includes("core.hookspath")) throw new Error("已有自定义 Git 钩子目录，未覆盖。");
    const dir = git(["rev-parse", "--git-path", "hooks"]).toString().trim();
    fs.mkdirSync(dir, { recursive: true });
    for (const hook of ["pre-commit", "pre-push"]) {
        const file = path.join(dir, hook);
        if (fs.existsSync(file) && !fs.readFileSync(file, "utf8").includes("// Project upload guard.")) throw new Error("已有其他 Git 钩子，未覆盖：" + file);
        fs.copyFileSync(__filename, file);
        fs.chmodSync(file, 0o755);
    }
}

try {
    if (path.basename(__filename) === "pre-push") {
        // 分支和标签都检查完整可达历史，避免先加入再删除的文件随中间提交上传。
        const tips = fs.readFileSync(0, "utf8").split("\n").filter(Boolean).map((line) => line.split(" ")[1]).filter((id) => !/^0+$/.test(id));
        if (tips.length) {
            if (git(["rev-parse", "--is-shallow-repository"]).toString().trim() === "true") throw new Error("浅克隆缺少完整历史，无法核对推送。");
            const refs = tips.map((id) => id + "^{commit}");
            const commits = git(["rev-list", ...refs]).toString().trim().split("\n");
            for (const message of git(["log", "--format=%B%x00", ...refs]).toString().split("\0")) checkContent("提交说明", message);
            for (const id of tips) if (!commits.includes(id)) checkContent("标签说明", git(["cat-file", "-p", id]));
            checkTrees(commits);
        }
    } else if (process.argv[2] === "--prepare") {
        process.chdir(path.resolve(__dirname, "../.."));
        if (fs.existsSync(".git") && !process.env.CI) install();
    } else if (process.argv[2] === "--install") install();
    else if (process.argv[2] === "--files") process.argv.slice(3).forEach(checkFiles);
    else checkTrees([git(["write-tree"]).toString().trim()]);
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
}
