import { parseCanvasCalls } from "./canvas-api-tools";
import type { CanvasAgentSnapshot } from "@/lib/canvas/canvas-agent-ops";
import { parseBatchShots, resolveBatchPrompt } from "@/lib/canvas/canvas-batch-prompt";
import { estimateModelCost } from "@/lib/canvas/canvas-model-cost";
import { canvasVideoOptions } from "@/lib/canvas/canvas-video-options";
import { computeVideoSize, inferVideoRatio, videoResolutionName } from "@/lib/media-size";
import type { ModelPricing } from "@/services/api/model-pricing";
import { addCanvasVideoTasks, batchConfig, emptyCanvasBatchState, hasTaskPrefix, useCanvasBatchStore, type BatchVideoSettings, type CanvasBatchState } from "@/stores/canvas/use-canvas-batch-store";
import { useAgentStore } from "@/stores/use-agent-store";
import { useConfigStore, type AiConfig } from "@/stores/use-config-store";

function videoSummary(settings: Pick<AiConfig, "videoSeconds" | "size" | "vquality">, uniform: boolean) {
    const duration = uniform ? `统一 ${settings.videoSeconds} 秒` : `按分镜时长，未标注时 ${settings.videoSeconds} 秒`;
    return `${inferVideoRatio(settings.size)} · ${videoResolutionName(settings.vquality)} · ${duration}`;
}

export function taskSummary(batch: CanvasBatchState, config: AiConfig, price?: ModelPricing) {
    const count = (status: string) => batch.tasks.filter((task) => task.status === status).length;
    const pending = batch.tasks.filter((task) => task.status === "pending");
    let total = 0;
    let known = Boolean(price?.video_api && pending.length);
    for (const task of pending) {
        const annotation = batch.shotSeconds[task.sequence] || task.seconds;
        const seconds = batch.settings.secondsSource === "uniform" || !annotation ? config.videoSeconds : String(Math.round(Number(annotation)));
        const cost = price && estimateModelCost(price, { ...config, videoSeconds: seconds }, false);
        if (cost?.amount === undefined) known = false;
        else total += cost.amount;
    }
    const estimate = known ? `待生成任务预估 ¥${Number(total.toFixed(6))}` : "暂无准确报价";
    return [
        `待生成 ${pending.length} · 生成中 ${count("running")} · 已完成 ${count("success")} · 失败 ${count("error")}`,
        videoSummary(config, batch.settings.secondsSource === "uniform"),
        ...(pending.length ? [estimate] : []),
    ].join("\n");
}

export function planCanvasCalls(calls: unknown, snapshot: CanvasAgentSnapshot, batch: CanvasBatchState, config: AiConfig, price?: ModelPricing) {
    const { queries, text, settings, links } = parseCanvasCalls(calls);
    const { projectId, nodes, connections, selectedNodeIds } = snapshot;
    const read: string[] = [];
    const preview: string[] = [];
    if (queries.has("canvas_get_state")) {
        const images = new Set(nodes.filter((node) => node.type === "image" && node.metadata?.content).map((node) => node.id));
        const linked = new Set(connections.filter((edge) => images.has(edge.fromNodeId)).map((edge) => edge.toNodeId));
        const missing = nodes.filter((node) => node.type === "video" && !node.metadata?.content && !linked.has(node.id));
        read.push(`${snapshot.title} · ${nodes.length} 个节点 · ${connections.length} 条连线 · 选中 ${selectedNodeIds.length} 个`);
        if (missing.length) read.push("未直接连接参考图的视频节点 · " + missing.map((node) => node.title).join("、"));
    }
    if (queries.has("generation_get_status")) read.push(taskSummary(batch, config, price));
    const setVideo = Boolean(Object.keys(settings).length);
    if (!text && !links.length && !setVideo) return { read };
    if (!useCanvasBatchStore.getState().hydrated || batch.running || batch.tasks.some((task) => task.status === "running")) throw new Error("请等任务加载或生成结束后再操作");
    const pending = batch.tasks.filter((task) => task.status === "pending" || task.status === "error");
    const quality = settings.resolution?.replace(/p$/, "") || config.vquality;
    const next = {
        ...config,
        vquality: quality,
        videoSeconds: String(settings.seconds ?? config.videoSeconds),
        size: settings.ratio || settings.resolution ? computeVideoSize(quality, settings.ratio || inferVideoRatio(config.size)) : config.size,
    };
    const options = canvasVideoOptions(next, price?.video_api);
    const patch: BatchVideoSettings = { ...options.settings, ...(settings.seconds !== undefined && { secondsSource: "uniform" }) };
    if (setVideo || text) {
        const summary = videoSummary(options.settings, settings.seconds !== undefined || batch.settings.secondsSource === "uniform");
        const scope = setVideo && pending.length ? `影响现有 ${pending.length} 个待生成或失败任务及后续新增任务` : "用于新增任务";
        preview.push(`队列参数 · ${summary}\n${scope}`);
        if (options.notice) preview.push(options.notice);
    }
    const byId = new Map(nodes.map((node) => [node.id, node]));
    if (text) {
        const original = parseBatchShots(batch.text);
        if (original.length !== batch.tasks.length || !hasTaskPrefix(batch.tasks, original)) throw new Error("任务面板里有草稿，请先添加或处理草稿");
        const shots = parseBatchShots([batch.text.trim(), text].filter(Boolean).join("\n"));
        if (!hasTaskPrefix(batch.tasks, shots) || shots.length === batch.tasks.length) throw new Error("追加内容与已有分镜格式不一致，请沿用原有格式");
        const added = shots.slice(batch.tasks.length);
        const references: string[] = [];
        for (const shot of added) {
            const refs = resolveBatchPrompt(shot.line, nodes, selectedNodeIds, batch.bindings);
            const missing = [...refs.missing, ...refs.ambiguous];
            if (missing.length) throw new Error(`未匹配或重名的参考图 · ${missing.join("、")}`);
            if (refs.refIds.length) references.push(`镜头 ${shot.sequence} · ${refs.refIds.map((id) => byId.get(id)?.title).join("、")}`);
        }
        preview.push(`追加 ${added.length} 个视频任务\n${text}`);
        if (references.length) preview.push(`将连接参考图\n${references.join("\n")}`);
    }
    const edges = new Set(connections.map((edge) => JSON.stringify([edge.fromNodeId, edge.toNodeId])));
    const ops = links.map(({ fromNodeId, toNodeId }) => {
        const from = byId.get(fromNodeId);
        const to = byId.get(toNodeId);
        if (from?.type !== "image" || !from.metadata?.content || to?.type !== "video" || to.metadata?.content || to.metadata?.status === "loading") {
            throw new Error("只能从已有图片连接到当前画布中的待生成视频");
        }
        const key = JSON.stringify([fromNodeId, toNodeId]);
        if (edges.has(key)) throw new Error("这条参考连线已经存在");
        edges.add(key);
        preview.push(`参考图连线 · ${from.title} → ${to.title}`);
        return { type: "connect_nodes" as const, fromNodeId, toNodeId };
    });

    const apply = () => {
        const store = useCanvasBatchStore.getState();
        const context = useAgentStore.getState().canvasContext;
        const live = context?.snapshot;
        if (!context || !live || live.projectId !== projectId || live.nodes !== nodes || live.connections !== connections ||
            JSON.stringify(live.selectedNodeIds) !== JSON.stringify(selectedNodeIds) || (store.projects[projectId] || emptyCanvasBatchState) !== batch || !store.hydrated) {
            throw new Error("画布、选区或任务已变化，请重新发送");
        }
        const current = batchConfig(useConfigStore.getState().config, batch.settings);
        if (current.model !== config.model || current.size !== config.size || current.vquality !== config.vquality || current.videoSeconds !== config.videoSeconds) throw new Error("生成设置已变化，请重新发送");
        if (text) addCanvasVideoTasks({ projectId, text }, patch);
        else if (setVideo) store.setBatchState(projectId, { settings: patch });
        if (setVideo) store.applySettings(projectId, { ...current, ...options.settings });
        if (ops.length) context.applyOps(ops);
    };
    return { read, proposal: { preview: preview.join("\n\n"), apply } };
}
