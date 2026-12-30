import { z } from "zod/v4";

import type { CanvasAgentSnapshot } from "@/lib/canvas/canvas-agent-ops";
import { videoRatioOptions } from "@/lib/media-size";
import type { ResponseFunctionTool } from "@/services/api/image";
import type { CanvasBatchState } from "@/stores/canvas/use-canvas-batch-store";

const videoFields = {
    seconds: z.number().int().optional(),
    ratio: z.enum(videoRatioOptions.filter((item) => item.value !== "auto").map((item) => item.value)).optional(),
    resolution: z.enum(["480p", "720p", "1080p", "2K", "4K"]).optional(),
};
const specs = {
    canvas_get_state: { label: "查看当前画布的节点、选区和连线", input: z.strictObject({}) },
    generation_get_status: { label: "查询当前画布视频任务状态和预估消耗", input: z.strictObject({}) },
    canvas_add_video_tasks: {
        label: "追加待生成视频任务，text 为每行一条或完整分镜，@图片名 自动连线。仅排队，附带的统一参数适用于整个队列。",
        input: z.strictObject({ text: z.string().trim().min(1), ...videoFields }),
    },
    canvas_set_video_settings: { label: "设置视频队列的统一秒数、画面比例或清晰度，作用于待生成和失败项", input: z.strictObject(videoFields) },
    canvas_connect_nodes: {
        label: "将现有参考图片节点 fromNodeId 连到待生成视频节点 toNodeId",
        input: z.strictObject({ fromNodeId: z.string().min(1), toNodeId: z.string().min(1) }),
    },
};

export const canvasApiTools: ResponseFunctionTool[] = Object.entries(specs).map(([name, spec]) => {
    const { properties, required } = z.toJSONSchema(spec.input, { target: "draft-7" });
    return { type: "function", function: { name, description: spec.label, parameters: { type: "object", properties, required }, strict: false } };
});

const callSchema = z.object({ type: z.literal("function"), function: z.object({ name: z.enum(Object.keys(specs) as (keyof typeof specs)[]), arguments: z.string() }) });
export type VideoFields = z.infer<typeof specs.canvas_set_video_settings.input>;
type Link = z.infer<typeof specs.canvas_connect_nodes.input>;

export function parseCanvasCalls(calls: unknown) {
    const parsed = z.array(callSchema).safeParse(calls);
    if (!parsed.success) throw new Error("模型返回了不支持的操作，未修改画布");
    const queries = new Set<"canvas_get_state" | "generation_get_status">();
    const texts: string[] = [];
    const settings: VideoFields = {};
    const links: Link[] = [];
    for (const { function: fn } of parsed.data) {
        const name = fn.name;
        let input: unknown;
        try { input = JSON.parse(fn.arguments); } catch { throw new Error("模型返回的工具参数不完整，请重新发送"); }
        const args = specs[name].input.safeParse(input);
        if (!args.success) throw new Error("模型返回的操作参数不符合要求，未修改画布");
        if (name === "canvas_get_state" || name === "generation_get_status") queries.add(name);
        else if ("fromNodeId" in args.data) links.push(args.data);
        else {
            if ("text" in args.data) texts.push(args.data.text);
            if (!Object.keys(args.data).length) throw new Error("没有提供视频参数");
            for (const key of ["seconds", "ratio", "resolution"] as const) {
                const value = (args.data as VideoFields)[key];
                if (value === undefined) continue;
                if (settings[key] !== undefined && settings[key] !== value) throw new Error("模型给出了冲突的统一参数，请分别设置");
                Object.assign(settings, { [key]: value });
            }
        }
    }
    return { queries, text: texts.join("\n"), settings, links };
}

// Explicit projection keeps credentials, generation requests, media URLs and unselected text out of the API payload.
export function canvasSummary(snapshot: CanvasAgentSnapshot, batch: CanvasBatchState, includeText: boolean) {
    const selected = new Set(snapshot.selectedNodeIds);
    return {
        title: snapshot.title,
        selectedNodeIds: snapshot.selectedNodeIds,
        nodes: snapshot.nodes.map(({ id, type, title, metadata }) => ({
            id, type, title, status: metadata?.status, hasContent: Boolean(metadata?.content),
            text: includeText && type === "text" && selected.has(id) ? metadata?.content || metadata?.prompt : undefined,
            ...(type === "video" && { seconds: metadata?.seconds, resolution: metadata?.vquality, size: metadata?.size }),
        })),
        connections: snapshot.connections.map(({ fromNodeId, toNodeId }) => ({ fromNodeId, toNodeId })),
        videoTasks: batch.tasks.map(({ nodeId, status }) => ({ nodeId, status })),
    };
}
