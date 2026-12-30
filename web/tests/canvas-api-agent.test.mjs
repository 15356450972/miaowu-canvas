import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { z } from "zod/v4";

function load(path, imports = {}, globals = {}) {
    const source = readFileSync(new URL(`../src/${path}.ts`, import.meta.url), "utf8");
    const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
    const exports = {};
    vm.runInNewContext(outputText, { exports, require: (name) => imports[name], ...globals });
    return exports;
}

const config = { model: "test", baseUrl: "https://example.invalid", apiKey: "test-key", systemPrompt: "private-value", size: "16:9", vquality: "720", videoSeconds: "6" };
const media = load("lib/media-size");
const tools = load("lib/agent/canvas-api-tools", { "zod/v4": { z }, "@/lib/media-size": media });
const prompts = load("lib/canvas/canvas-batch-prompt", {
    "@/types/canvas": { CanvasNodeType: { Image: "image" } },
    "@/lib/image-reference-prompt": { imageReferenceLabel: (i) => String(i + 1) },
});
const channels = {
    resolveModelRequestConfig: (value) => value, resolveModelScript: () => undefined,
    isNewtakeRequest: () => false, buildApiUrl: (base, path) => base + path, withLocalProxy: (url) => url,
    useConfigStore: { getState: () => ({ config }) },
};
const call = (name, args = {}) => ({ type: "function", function: { name, arguments: JSON.stringify(args) } });
const add = (text, fields) => call("canvas_add_video_tasks", { text, ...fields });
const image = (id) => ({ id, title: id, type: "image", metadata: { content: "private-image", publicUrl: "private-url" } });
const snapshot = {
    projectId: "p", title: "测试", selectedNodeIds: ["a", "flower"], connections: [],
    nodes: [image("flower"), { id: "a", type: "text", metadata: { content: "selected", prompt: "private-prompt" } },
        { id: "b", type: "text", metadata: { content: "private-text" } }, { id: "v", type: "video", title: "远景", metadata: { videoRequest: config } }],
};

test("画布摘要只在勾选后带上选中文本，不附带媒体、请求或任务正文", () => {
    const batch = { tasks: [{ status: "pending", nodeId: "v", prompt: "private-task" }] };
    for (const include of [false, true]) {
        const summary = tools.canvasSummary(snapshot, batch, include);
        assert.doesNotMatch(JSON.stringify(summary), /private-|test-key/);
        assert.equal(summary.nodes[1].text, include ? "selected" : undefined);
        assert.equal(summary.videoTasks[0].nodeId, "v");
    }
});

test("可合并同一队列的追加和参数设置，拒绝冲突、错误格式及越权操作", () => {
    const settings = call("canvas_set_video_settings", { seconds: 8, ratio: "9:16" });
    const parsed = tools.parseCanvasCalls([add("一"), add("二"), settings]);
    assert.equal(parsed.text, "一\n二");
    assert.equal(parsed.settings.seconds, 8);
    for (const invalid of [call("run_generation"), call("delete_node"), add("三", { autoStart: true }),
        add("三", { seconds: 9 }), add("三", { ratio: "bad" }), add(" "), call("canvas_set_video_settings"),
        { type: "function", function: { name: "canvas_add_video_tasks", arguments: "{" } }]) {
        assert.throws(() => tools.parseCanvasCalls([add("一"), settings, invalid]));
    }
});

function harness() {
    const batch = { text: "", tasks: [], settings: {}, shotSeconds: {}, bindings: {} };
    const writes = [];
    const context = { snapshot, applyOps: (ops) => writes.push(...ops) };
    const store = { hydrated: true, projects: { p: batch }, applySettings: () => writes.push("settings") };
    const { planCanvasCalls, taskSummary } = load("lib/agent/canvas-api-plan", {
        "./canvas-api-tools": tools, "@/lib/media-size": media, "@/lib/canvas/canvas-batch-prompt": prompts,
        "@/lib/canvas/canvas-video-options": load("lib/canvas/canvas-video-options", { "@/lib/media-size": media, "@/stores/use-config-store": channels }),
        "@/lib/canvas/canvas-model-cost": load("lib/canvas/canvas-model-cost", { "@/lib/media-size": media }),
        "@/stores/use-config-store": channels, "@/stores/use-agent-store": { useAgentStore: { getState: () => ({ canvasContext: context }) } },
        "@/stores/canvas/use-canvas-batch-store": {
            useCanvasBatchStore: { getState: () => store }, batchConfig: () => config,
            hasTaskPrefix: (tasks, shots) => tasks.every((task, i) => task.line === shots[i]?.line),
            addCanvasVideoTasks: (input, settings) => writes.push({ input, settings }),
        },
    });
    return { writePlan: (calls, price) => planCanvasCalls(calls, snapshot, batch, config, price).proposal, taskSummary, writes, batch, context, store };
}

test("确认前只生成方案，确认后使用可用秒数，全程不启动视频生成", () => {
    const { writePlan, writes } = harness();
    const plan = writePlan([add("@flower 远景", { seconds: 20 })], { video_api: { seconds_options: ["6", "12"] } });
    assert.match(plan.preview, /12 秒/);
    assert.match(plan.preview, /镜头 1 · flower/);
    assert.equal(writes.length, 0);
    plan.apply();
    assert.equal(writes[0].input.projectId, "p");
    assert.equal(writes[0].settings.videoSeconds, "12");
    assert.equal(writes[0].settings.secondsSource, "uniform");
    assert.deepEqual(writes.slice(1), ["settings"]);
});

test("已切换画布、选区或队列时不写入，拒绝无效连线及缺失的图片", () => {
    const { writePlan, writes, context, store } = harness();
    const link = call("canvas_connect_nodes", { fromNodeId: "flower", toNodeId: "v" });
    assert.throws(() => writePlan([add("@missing 远景")]));
    assert.throws(() => writePlan([call("canvas_connect_nodes", { fromNodeId: "a", toNodeId: "v" })]));
    assert.throws(() => writePlan([link, link]));
    const plan = writePlan([link]);
    for (const change of [{ projectId: "new" }, { selectedNodeIds: [] }, { connections: [] }]) {
        context.snapshot = { ...snapshot, ...change };
        assert.throws(plan.apply, /已变化/);
    }
    context.snapshot = snapshot;
    store.projects.p = { ...store.projects.p };
    assert.throws(plan.apply, /已变化/);
    assert.equal(writes.length, 0);
});

test("重新匹配 @ 引用后，保留单独连接的参考图并去重", () => {
    const refs = prompts.batchImageRefs(["b", "a"], ["old"], ["old", "b", "c", "v"], [image("old"), image("b"), image("c"), { id: "v", type: "video" }]);
    assert.deepEqual([...refs], ["b", "a", "c"]);
});

test("消耗估算仅包含待生成任务，并遵循每镜或统一时长", () => {
    const { taskSummary, batch } = harness();
    batch.tasks = [{ status: "pending", seconds: "7" }, { status: "success" }, { status: "pending" }];
    const price = { video_api: {}, cny_pricing: { currency: "CNY", unit: "per_second", rules: [{ size: "720p", price: 0.1 }] } };
    assert.match(taskSummary(batch, config, price), /¥1\.3/);
    batch.settings.secondsSource = "uniform";
    assert.match(taskSummary(batch, config, price), /¥1\.2/);
    assert.match(taskSummary(batch, config), /暂无准确报价/);
});

test("三种协议仅发送所选对话和工具定义，传递同一个取消信号", async () => {
    const controller = new AbortController();
    const messages = [{ role: "user", content: "test-message" }];
    const { requestCanvasAgent } = load("services/api/image", { "@/stores/use-config-store": channels }, {
        fetch: async (url, options) => {
            assert.equal(options.signal, controller.signal);
            assert.doesNotMatch(options.body, /private-value|test-key/);
            assert.match(options.body, /test-message/);
            const data = JSON.parse(options.body);
            if (url.endsWith("/chat/completions")) {
                assert.equal(data.tools, undefined);
                return Response.json({ choices: [{ message: { content: "chat" }, finish_reason: "stop" }] });
            }
            if (url.endsWith("/responses")) {
                assert.equal(data.tools[0].name, "canvas_get_state");
                return Response.json({ output_text: "responses" });
            }
            assert.match(url, /streamGenerateContent/);
            assert.equal(data.tools[0].functionDeclarations[0].parameters, undefined);
            return Response.json({ candidates: [{ content: { parts: [{ text: "gemini" }] } }] });
        },
    });
    for (const protocol of ["chat", "responses", "gemini"]) {
        const gemini = protocol === "gemini";
        const result = await requestCanvasAgent({ ...config, apiFormat: gemini ? "gemini" : "openai" }, gemini ? "responses" : protocol,
            messages, protocol === "chat" ? [] : tools.canvasApiTools, controller.signal, () => {});
        assert.equal(result.content, protocol);
    }
});
