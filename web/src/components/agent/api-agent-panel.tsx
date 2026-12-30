import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { App, Button, Checkbox, Input, Select, Tooltip } from "antd";
import { ArrowUp, Bot, Clapperboard, MessageSquare, PanelRightClose, Plus, Settings2, Square } from "lucide-react";
import { nanoid } from "nanoid";

import { AgentBatchView } from "./agent-batch-view";
import { AgentPanelTabs } from "./agent-panel-tabs";
import { ModelPicker } from "@/components/model-picker";
import { planCanvasCalls, taskSummary } from "@/lib/agent/canvas-api-plan";
import { canvasApiTools, canvasSummary } from "@/lib/agent/canvas-api-tools";
import { pricedModel } from "@/lib/canvas/canvas-video-options";
import { canvasThemes } from "@/lib/canvas-theme";
import { requestCanvasAgent, type AgentProtocol, type AiTextMessage } from "@/services/api/image";
import { modelPricingQuery } from "@/services/api/model-pricing";
import { batchConfig, emptyCanvasBatchState, useCanvasBatchStore } from "@/stores/canvas/use-canvas-batch-store";
import { useAgentStore } from "@/stores/use-agent-store";
import { findChannelModel, selectableModelsByCapability, useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";
import { useThemeStore } from "@/stores/use-theme-store";

type Entry = { threadId: string; turnId: string; itemId: string; role: "user" | "assistant" | "error"; text: string };
type Proposal = NonNullable<ReturnType<typeof planCanvasCalls>["proposal"]> & { turnId: string };
const modelKey = "canvas-agent-api-model";
const protocols = [{ value: "responses", label: "Responses" }, { value: "chat", label: "Chat Completions" }];

export function ApiAgentPanel({ modePicker, hidden }: { modePicker: ReactNode; hidden: boolean }) {
    const theme = canvasThemes[useThemeStore((s) => s.theme)];
    const { message } = App.useApp();
    const client = useQueryClient();
    const config = useEffectiveConfig();
    const configure = useConfigStore((s) => s.openConfigDialog);
    const ready = useConfigStore((s) => s.isAiConfigReady);
    const close = useAgentStore((s) => s.closePanel);
    const [tab, setTab] = useState<"chat" | "batch">("chat");
    const [preferred, setPreferred] = useState(() => localStorage.getItem(modelKey) || "");
    const choices = selectableModelsByCapability(config, "text");
    const model = choices.includes(preferred) ? preferred : [config.textModel, ...choices].find((id) => choices.includes(id) && ready(config, id)) || choices[0] || "";
    const entry = findChannelModel(config, model);
    const channel = entry?.channel;
    const configured = !!entry && ready(config, model);
    const protocolKey = "canvas-agent-protocol:" + channel?.id;
    const [protocol, setProtocol] = useState<AgentProtocol>(() => localStorage.getItem(protocolKey) === "chat" ? "chat" : "responses");
    const [useCanvas, setUseCanvas] = useState(true);
    const withCanvas = !entry?.model.script?.trim() && useCanvas;
    const [includeText, setIncludeText] = useState(false);
    const selectedText = useAgentStore((s) => {
        const snap = s.canvasContext?.snapshot;
        if (!snap?.selectedNodeIds.length || hidden || !withCanvas) return "";
        const ids = new Set(snap.selectedNodeIds);
        return snap.nodes.filter((node) => node.type === "text" && ids.has(node.id)).map((node) => node.id).join();
    });
    useEffect(() => setIncludeText(false), [selectedText]);
    const [draft, setDraft] = useState("");
    const [messages, setMessages] = useState<Entry[]>([]);
    const [pending, setPending] = useState<Proposal>();
    const [stream, setStream] = useState<string>();
    const request = useRef<{ controller: AbortController; turnId: string } | null>(null);
    const thread = useRef("");
    const bottom = useRef<HTMLDivElement>(null);
    const busy = stream !== undefined;

    function reset() {
        request.current?.controller.abort();
        request.current = null;
        thread.current = nanoid();
        setMessages([]);
        setPending(undefined);
        setStream(undefined);
        setIncludeText(false);
    }
    useLayoutEffect(() => {
        setProtocol(localStorage.getItem(protocolKey) === "chat" ? "chat" : "responses");
    }, [protocolKey]);
    useLayoutEffect(() => {
        reset();
        return () => request.current?.controller.abort();
    }, [model, protocol, withCanvas, channel?.apiKey, channel?.baseUrl, channel?.apiFormat]);
    useEffect(() => {
        if (tab === "chat" && !hidden) bottom.current?.scrollIntoView({ block: "nearest" });
    }, [messages, stream, pending, tab, hidden]);

    const add = (turnId: string, role: Entry["role"], text: string) => {
        const item = { threadId: thread.current, turnId, itemId: nanoid(), role, text };
        setMessages((list) => [...list, item]);
    };

    const stop = () => {
        const current = request.current;
        if (!current) return;
        current.controller.abort();
        request.current = null;
        setStream(undefined);
        add(current.turnId, "error", "已停止请求");
    };

    const send = async () => {
        const text = draft.trim();
        if (!text || request.current || pending) return;
        if (!configured) return configure(false, "channels");
        const snapshot = useAgentStore.getState().canvasContext?.snapshot;
        const store = useCanvasBatchStore.getState();
        if (!snapshot || (withCanvas && !store.hydrated)) return void message.info("请等待画布和任务加载完成");
        const batch = store.projects[snapshot.projectId] || emptyCanvasBatchState;
        const video = batchConfig(config, batch.settings);
        const turnId = nanoid();
        const controller = new AbortController();
        request.current = { controller, turnId };
        const { signal } = controller;
        setDraft("");
        setIncludeText(false);
        setStream("");
        add(turnId, "user", text);
        try {
            const name = withCanvas && pricedModel(video, video.model);
            const prices = name ? await client.ensureQueryData(modelPricingQuery).catch(() => undefined) : undefined;
            if (signal.aborted) return;
            const price = name ? prices?.get(name) : undefined;
            const omitted = new Set(messages.filter((item) => item.role === "error").map((item) => item.turnId));
            const history: AiTextMessage[] = messages.flatMap((item) => item.role === "error" || omitted.has(item.turnId) ? [] : [{ role: item.role, content: item.text }]);
            const canvas = withCanvas ? { ...canvasSummary(snapshot, batch, includeText && !!selectedText), queue: taskSummary(batch, video, price) } : undefined;
            history.push({ role: "user", content: canvas ? JSON.stringify({ canvas, request: text }) : text });
            const result = await requestCanvasAgent({ ...config, model }, protocol, history, withCanvas ? canvasApiTools : [], signal, (value) => {
                if (!signal.aborted) setStream(value);
            });
            if (signal.aborted) return;
            if (!withCanvas && result.toolCalls.length) throw new Error("普通对话不允许修改画布");
            const plan = planCanvasCalls(result.toolCalls, snapshot, batch, video, price);
            const reply = [result.content.trim(), ...plan.read].filter(Boolean).join("\n\n");
            if (!reply && !plan.proposal) throw new Error("模型没有返回内容，请核对模型和接口类型");
            if (reply) add(turnId, "assistant", reply);
            if (plan.proposal) setPending({ ...plan.proposal, turnId });
        } catch (error) {
            if (signal.aborted) return;
            const reason = error instanceof Error ? error.message : "请求失败，请检查渠道和模型";
            add(turnId, "error", channel?.apiKey ? reason.replaceAll(channel.apiKey, "***") : reason);
        } finally {
            if (request.current?.controller === controller) {
                request.current = null;
                setStream(undefined);
            }
        }
    };

    const decide = (approve: boolean) => {
        if (!pending) return;
        setPending(undefined);
        if (!approve) return add(pending.turnId, "assistant", "已取消方案，画布未修改。");
        try {
            pending.apply();
            add(pending.turnId, "assistant", `已应用到画布，未启动生成。\n${pending.preview}`);
            setTab("batch");
        } catch (error) {
            add(pending.turnId, "error", error instanceof Error ? error.message : "未能应用方案");
        }
    };

    if (hidden) return null;
    return (
        <>
            <AgentPanelTabs<"chat" | "batch"> theme={theme} value={tab} onChange={setTab} leading={modePicker}
                items={[{ value: "chat", label: "对话", icon: <MessageSquare className="size-3.5" /> }, { value: "batch", label: "任务", icon: <Clapperboard className="size-3.5" /> }]}
                right={<>
                    <Tooltip title="新对话"><Button type="text" shape="circle" aria-label="新对话" disabled={busy} icon={<Plus className="size-4" />} onClick={() => { reset(); setDraft(""); setTab("chat"); }} /></Tooltip>
                    <Button type="text" shape="circle" aria-label="收起 Agent 面板" icon={<PanelRightClose className="size-4" />} onClick={close} />
                </>} />
            {tab === "batch" ? <AgentBatchView onChat={() => setTab("chat")} /> : (
                <div className="flex min-h-0 flex-1 flex-col gap-3 p-3">
                    <div className="flex items-center gap-1">
                        <div className="min-w-0 flex-1">
                            <ModelPicker config={config} value={model} capability="text" fullWidth placeholder="选择文本模型" onMissingConfig={() => configure(false, "channels")}
                                onChange={(value) => { localStorage.setItem(modelKey, value); setPreferred(value); }} />
                        </div>
                        {channel?.apiFormat === "gemini" ? <span className="text-xs">Gemini</span> : !entry?.model.script?.trim() && (
                            <Select<AgentProtocol> aria-label="API 接口" size="small" variant="borderless" options={protocols} value={protocol} onChange={(value) => { localStorage.setItem(protocolKey, value); setProtocol(value); }} />
                        )}
                        <Tooltip title="配置 API 渠道"><Button type="text" shape="circle" icon={<Settings2 className="size-4" />} aria-label="配置 API 渠道" onClick={() => configure(false, "channels")} /></Tooltip>
                    </div>
                    <div className="thin-scrollbar min-h-0 flex-1 space-y-4 overflow-y-auto px-1 text-sm leading-6" aria-live="polite">
                        {!messages.length && (
                            <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
                                <Bot className="size-7" style={{ color: theme.node.muted }} />
                                <strong className="font-medium">{configured ? "画布助手" : "连接文本模型"}</strong>
                                <p className="max-w-72 text-xs leading-5" style={{ color: theme.node.muted }}>
                                    {!configured ? "在渠道设置中填写 API 地址和密钥，选择文本模型后即可对话。" : withCanvas ? "可以查进度、添加分镜、调整视频参数和连接参考图。画布修改需确认，视频生成需另行启动。" : "仅发送本次对话，关闭画布工具。"}
                                </p>
                                {!configured && <Button type="link" onClick={() => configure(false, "channels")}>配置 API 渠道</Button>}
                            </div>
                        )}
                        {messages.map((item) => (
                            <div key={item.itemId} className="whitespace-pre-wrap break-words">
                                <div className="mb-1 text-xs" style={{ color: theme.node.muted }}>{item.role === "user" ? "你" : item.role === "error" ? "未完成" : "Agent"}</div>
                                <div>{item.text}</div>
                            </div>
                        ))}
                        {busy && <div className="whitespace-pre-wrap break-words">{stream || "正在思考…"}</div>}
                        {pending && (
                            <div className="space-y-2 border-y py-3" style={{ borderColor: theme.node.stroke }}>
                                <strong className="text-sm font-medium">待确认方案</strong>
                                <div className="whitespace-pre-wrap break-words text-xs leading-5">{pending.preview}</div>
                                <div className="flex items-center gap-2">
                                    <Button size="small" type="primary" onClick={() => decide(true)}>确认应用</Button>
                                    <Button size="small" type="text" onClick={() => decide(false)}>取消</Button>
                                    <span className="text-xs" style={{ color: theme.node.muted }}>不会启动生成</span>
                                </div>
                            </div>
                        )}
                        <div ref={bottom} />
                    </div>
                    <div className="space-y-2">
                        <div className="flex flex-wrap gap-3">
                            <Checkbox checked={withCanvas} disabled={busy || !!pending || !!entry?.model.script?.trim()} onChange={(event) => setUseCanvas(event.target.checked)}>画布工具</Checkbox>
                            {withCanvas && selectedText && <Checkbox checked={includeText} disabled={busy || !!pending} onChange={(event) => setIncludeText(event.target.checked)}>附带选中文本</Checkbox>}
                        </div>
                        <p className="text-xs leading-5" style={{ color: theme.node.muted }}>
                            {withCanvas ? "随对话发送画布和任务摘要，不含原图。" : "仅对话，不发送画布摘要。"}按渠道计费。切换模型、接口或工具会新建对话。
                        </p>
                        <div className="rounded-xl border p-2" style={{ borderColor: theme.node.stroke }}>
                            <Input.TextArea variant="borderless" aria-label="Agent 消息" autoSize={{ minRows: 2 }} style={{ maxHeight: "32vh", overflowY: "auto" }} placeholder={pending ? "请先处理待确认方案" : "描述你想做的事，Shift + Enter 换行"} disabled={!!pending} value={draft} onChange={(e) => setDraft(e.target.value)}
                                onPressEnter={(e) => { if (!e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }} />
                            <div className="flex justify-end">
                                {busy ? <Button type="text" shape="circle" aria-label="停止请求" icon={<Square className="size-4" />} onClick={stop} /> :
                                    <Button type="primary" shape="circle" aria-label="发送" disabled={!draft.trim() || !!pending} icon={<ArrowUp className="size-4" />} onClick={() => void send()} />}
                            </div>
                        </div>
                    </div>
                </div>
            )}
        </>
    );
}
