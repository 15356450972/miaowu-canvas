import { useEffect, useMemo, useRef } from "react";
import { App, Button, Input, InputNumber, Segmented, Select } from "antd";
import { CircleCheck, CircleX, Clock3, FileUp, LoaderCircle, Play, Plus, RotateCcw, Square, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import { useCanvasModelPricing } from "@/components/canvas/use-canvas-model-pricing";
import { nearestValue } from "@/lib/canvas/canvas-video-options";
import { CanvasVideoSettingsPopover } from "@/components/canvas/canvas-video-settings-popover";
import { ModelPicker } from "@/components/model-picker";
import { canvasThemes } from "@/lib/canvas-theme";
import { batchImageRefs, parseBatchShots, resolveBatchPrompt } from "@/lib/canvas/canvas-batch-prompt";
import { VIDEO_SECONDS_MAX, VIDEO_SECONDS_MIN } from "@/lib/media-size";
import { CanvasNodeType } from "@/types/canvas";
import { batchConfig, emptyCanvasBatchState, hasTaskPrefix, useCanvasBatchStore, type BatchTaskStatus, type BatchVideoSettings } from "@/stores/canvas/use-canvas-batch-store";
import { useAgentStore } from "@/stores/use-agent-store";
import { useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";
import { useThemeStore } from "@/stores/use-theme-store";

const STATUS_ICON: Record<BatchTaskStatus, typeof Clock3> = { pending: Clock3, running: LoaderCircle, success: CircleCheck, error: CircleX };
const STATUS_LABEL: Record<BatchTaskStatus, string> = { pending: "待生成", running: "生成中", success: "已完成", error: "失败" };
const STATUS_COLOR: Partial<Record<BatchTaskStatus, string>> = { success: "#16a34a", error: "#dc2626" };

export function AgentBatchView({ onChat }: { onChat?: () => void }) {
    const { t } = useTranslation();
    const { message, modal } = App.useApp();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const globalConfig = useEffectiveConfig();
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);
    const isAiConfigReady = useConfigStore((state) => state.isAiConfigReady);
    const snapshot = useAgentStore((state) => state.canvasContext?.snapshot);
    const focusNode = useAgentStore((state) => state.canvasContext?.focusNode);
    const connected = useAgentStore((state) => state.connected);
    const projectId = snapshot?.projectId || "";
    const hydrated = useCanvasBatchStore((state) => state.hydrated);
    const hasCanvas = Boolean(projectId) && hydrated;
    const { text, settings, concurrency, tasks, running, run, bindings, shotSeconds } = useCanvasBatchStore((state) => state.projects[projectId] || emptyCanvasBatchState);
    const { setBatchState, prepare, start, stop, clear, retry, retryFailed, applySettings, reconcile } = useCanvasBatchStore.getState();
    const fileRef = useRef<HTMLInputElement>(null);
    const rawConfig = batchConfig(globalConfig, settings);
    const { videoOptions, getCost } = useCanvasModelPricing(rawConfig, "video", false);
    const config = { ...rawConfig, ...videoOptions?.settings };
    const durations = videoOptions?.durations || [];
    const minSeconds = durations[0] ?? VIDEO_SECONDS_MIN;
    const maxSeconds = durations.at(-1) ?? VIDEO_SECONDS_MAX;
    const secondsSource = settings.secondsSource || "shot";
    const preview = useMemo(
        () => parseBatchShots(text).map((shot, index) => {
            const task = tasks[index]?.line === shot.line ? tasks[index] : undefined;
            const resolved = resolveBatchPrompt(shot.line, snapshot?.nodes || [], task?.selectedNodeIds || snapshot?.selectedNodeIds || [], bindings);
            if (snapshot && task?.nodeId) {
                const incoming = snapshot.connections.filter((link) => link.toNodeId === task.nodeId);
                resolved.refIds = batchImageRefs(resolved.refIds, task.refIds, incoming.map((link) => link.fromNodeId), snapshot.nodes);
            }
            return { ...shot, seconds: shotSeconds?.[shot.sequence] ?? shot.seconds, resolved };
        }),
        [text, snapshot?.nodes, snapshot?.connections, snapshot?.selectedNodeIds, bindings, shotSeconds, tasks],
    );
    const images = snapshot?.nodes.filter((node) => node.type === CanvasNodeType.Image && node.metadata?.content) || [];
    const unresolved = [...new Set(preview.flatMap((shot) => [...shot.resolved.missing, ...shot.resolved.ambiguous]))];
    const lineCount = preview.length;
    const keep = hasTaskPrefix(tasks, preview);
    const sameBatch = Boolean(lineCount && run?.projectId === projectId && tasks.length === lineCount && keep);
    const nodeIds = useMemo(() => new Set(snapshot?.nodes.map((node) => node.id)), [snapshot?.nodes]);
    const missingNodeCount = tasks.filter((task) => !task.nodeId || !nodeIds.has(task.nodeId)).length;
    const prepared = sameBatch && !missingNodeCount;
    const busy = running || tasks.some((task) => task.status === "running");
    const pendingCount = tasks.filter((task) => task.status === "pending").length;
    const canImport = hasCanvas && lineCount > 0 && !unresolved.length && !prepared && (!pendingCount || keep);
    const addCount = keep ? lineCount - tasks.length + missingNodeCount : lineCount;
    const failedCount = tasks.filter((task) => task.status === "error").length;
    const count = (status: BatchTaskStatus) => tasks.filter((task) => task.status === status).length;
    const canGenerate = prepared && Boolean(videoOptions) && !unresolved.length;

    useEffect(() => {
        if (projectId && hydrated) reconcile(projectId);
    }, [projectId, snapshot?.nodes, hydrated, reconcile]);

    useEffect(() => {
        if (!projectId || !hydrated || !hasCanvas || busy || !videoOptions?.durations.length) return;
        const next = { ...shotSeconds };
        let changed = 0;
        if (secondsSource === "shot") {
            for (const shot of preview) {
                if (!shot.seconds || durations.includes(Number(shot.seconds))) continue;
                next[shot.sequence] = String(nearestValue(Number(shot.seconds), durations));
                changed++;
            }
        }
        if (!changed && !videoOptions.notice) return;
        setBatchState(projectId, { settings: videoOptions.settings, shotSeconds: next });
        applySettings(projectId, config);
        message.info([videoOptions.notice, changed ? `已将 ${changed} 个分镜调整到最接近的可用时长` : ""].filter(Boolean).join("，"));
    }, [applySettings, busy, config, durations, hasCanvas, hydrated, message, preview, projectId, secondsSource, setBatchState, shotSeconds, videoOptions]);

    // The panel emits resolution and dimensions consecutively. Merge against the latest
    // store state rather than this render's settings, or the second update loses the first.
    const changeSettings = (patch: BatchVideoSettings) => {
        if (!projectId || !hydrated) return;
        setBatchState(projectId, { settings: patch.videoSeconds !== undefined ? { ...patch, secondsSource: "uniform" } : patch });
        applySettings(projectId, batchConfig(globalConfig, useCanvasBatchStore.getState().projects[projectId].settings));
    };
    const updateShotSeconds = (sequence: string, value: number | null) => {
        if (!projectId || !hydrated) return;
        const next = { ...shotSeconds };
        if (value) next[sequence] = String(Math.max(minSeconds, Math.min(maxSeconds, Math.round(value))));
        else delete next[sequence];
        setBatchState(projectId, { shotSeconds: next });
        applySettings(projectId, config);
    };
    const confirmGeneration = (mode: "pending" | "failed", taskId?: string) => {
        if (!isAiConfigReady(config, config.model)) return openConfigDialog(true);
        const targetProjectId = projectId;
        const total = taskId ? 1 : mode === "failed" ? failedCount + pendingCount : pendingCount;
        modal.confirm({
            title: `确认${mode === "failed" ? "重试" : "生成"} ${total} 个视频？`,
            content: `使用当前显示的模型和参数，可能消耗渠道额度。${mode === "failed" && !taskId && pendingCount ? "本次同时继续待生成任务和重试失败项。" : ""}已完成和正在生成的任务不会改变。${secondsSource === "uniform" ? `所有镜头统一 ${config.videoSeconds || VIDEO_SECONDS_MIN} 秒。` : "各镜头沿用分镜标注的时长。"}`,
            okText: "确认生成", cancelText: "取消",
            onOk: () => {
                if (useAgentStore.getState().canvasContext?.snapshot.projectId !== targetProjectId) return;
                if (useCanvasBatchStore.getState().projects[targetProjectId]?.tasks !== tasks) {
                    message.warning("任务已变化，请重新确认");
                    return;
                }
                if (taskId) retry(targetProjectId, taskId, config);
                else if (mode === "failed") retryFailed(targetProjectId, config);
                else start(targetProjectId, config);
            },
        });
    };
    const clearBatch = () => {
        const targetProjectId = projectId;
        modal.confirm({
            title: "清空当前画布的批量内容？",
            content: "将清空提示词、资产匹配和任务记录，保留当前生成参数及并发设置。不会删除画布上的图片或视频，也不会影响其他画布。此操作不可撤销。",
            okText: "清空批量", okButtonProps: { danger: true }, cancelText: "取消",
            onOk: () => {
                if (useAgentStore.getState().canvasContext?.snapshot.projectId !== targetProjectId) return;
                const current = useCanvasBatchStore.getState().projects[targetProjectId];
                if (current?.tasks !== tasks || current.text !== text) {
                    message.warning("任务已变化，请重新确认");
                    return;
                }
                if (!clear(targetProjectId)) message.warning("请先停止排队，等待进行中的任务结束后再清空");
            },
        });
    };
    const importFile = async (file?: File) => {
        if (!file || !projectId) return;
        const targetProjectId = projectId;
        try {
            const content = await file.text();
            const current = useCanvasBatchStore.getState().projects[targetProjectId] || emptyCanvasBatchState;
            if (useAgentStore.getState().canvasContext?.snapshot.projectId !== targetProjectId || current.running || current.tasks.some((task) => task.status === "running")) return;
            setBatchState(targetProjectId, { text: [current.text.trim(), content.trim()].filter(Boolean).join("\n") });
            message.success(t("agent.batch.imported", { count: parseBatchShots(content).length }));
        } catch {
            message.error("提示词文件读取失败，请重试");
        }
    };

    return (
        <div className="thin-scrollbar min-h-0 flex-1 overflow-y-auto p-3" style={{ color: theme.node.text }}>
            <div className="space-y-3">
                <div className="border-b pb-3" style={{ borderColor: theme.node.stroke }}>
                    <div className="flex items-center justify-between gap-2">
                        <div className="truncate text-sm font-medium">视频任务 · {snapshot?.title || "未打开画布"}</div>
                        <Button type="text" size="small" icon={<Trash2 className="size-3.5" />} disabled={!hasCanvas || busy || (!text && !tasks.length && !Object.keys(bindings).length)} onClick={clearBatch}>清空批量</Button>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center justify-between gap-1 text-xs" style={{ color: theme.node.muted }}>
                        <span>添加到当前画布后，确认生成才会消耗额度。</span>
                        <Button size="small" type="link" onClick={onChat ?? (() => useAgentStore.getState().setAgentState({ activeTab: connected ? "chat" : "setup" }))}>{onChat || connected ? "用对话添加" : "连接 Agent"}</Button>
                    </div>
                </div>
                <fieldset disabled={!hasCanvas} className="min-w-0 space-y-2 border-0 p-0">
                    <div className="text-xs font-medium">生成参数</div>
                    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_148px] items-center gap-2">
                        <ModelPicker getCost={getCost} className="canvas-compact-control h-10" config={config} value={config.model} capability="video" fullWidth onChange={(model) => changeSettings({ model })} onMissingConfig={() => openConfigDialog(true)} />
                        <CanvasVideoSettingsPopover options={videoOptions} key={projectId} config={config} placement="bottomRight" secondsLabel={secondsSource === "shot" ? "分镜时长" : undefined} buttonClassName="canvas-compact-control !h-10 !w-full !justify-start !rounded-lg !px-2" onConfigChange={(key, value) => changeSettings({ [key]: value })} />
                    </div>
                    <div className="flex items-center justify-between gap-2 text-sm">
                        <span style={{ color: theme.node.muted }}>分镜时长</span>
                        <div className="flex min-w-0 items-center gap-1.5">
                            <Segmented
                                size="small"
                                value={secondsSource}
                                disabled={!hasCanvas}
                                onChange={(value) => changeSettings(value === "uniform" ? { secondsSource: "uniform", videoSeconds: config.videoSeconds || String(VIDEO_SECONDS_MIN) } : { secondsSource: "shot" })}
                                options={[
                                    { label: "按分镜标注", value: "shot" },
                                    { label: "统一", value: "uniform" },
                                ]}
                            />
                            {secondsSource === "uniform" ? (
                                <>
                                    <InputNumber size="small" className="w-[70px]" min={minSeconds} max={maxSeconds} precision={0} value={Number(config.videoSeconds) || VIDEO_SECONDS_MIN} onChange={(value) => changeSettings({ videoSeconds: String(Math.max(minSeconds, Math.min(maxSeconds, Math.round(value || minSeconds)))) })} />
                                    <span style={{ color: theme.node.muted }}>秒</span>
                                </>
                            ) : null}
                        </div>
                    </div>
                    <div className="flex items-center justify-between gap-2 text-sm">
                        <span style={{ color: theme.node.muted }}>{t("agent.batch.concurrency")}</span>
                        <InputNumber size="small" min={1} max={32} precision={0} value={concurrency} disabled={!hasCanvas} onChange={(value) => setBatchState(projectId, { concurrency: value || 1 })} />
                    </div>
                    <div className="text-xs leading-5" style={{ color: theme.node.muted }}>
                        {secondsSource === "uniform"
                            ? `待生成和重试的任务统一使用 ${config.videoSeconds} 秒。`
                            : `支持 [场景] - [镜头1/6s] 格式。未标注时长时使用 ${config.videoSeconds} 秒。`}
                    </div>
                </fieldset>
                <Input.TextArea aria-label="视频任务内容" value={text} autoSize={{ minRows: 4, maxRows: 14 }} placeholder="每行一个视频任务，可用 @图片名 引用画布图片，也可以粘贴完整分镜。" disabled={!hasCanvas || busy} onChange={(event) => setBatchState(projectId, { text: event.target.value })} />
                <div className="flex items-center justify-between gap-2 text-xs" style={{ color: theme.node.muted }}>
                    <span>{t("agent.batch.lineCount", { count: lineCount })}</span>
                    <Button size="small" type="text" icon={<FileUp className="size-3.5" />} disabled={!hasCanvas || busy} onClick={() => fileRef.current?.click()}>{t("agent.batch.import")}</Button>
                    <input ref={fileRef} type="file" accept=".txt,.csv,text/plain" className="hidden" onChange={(event) => { void importFile(event.target.files?.[0]); event.target.value = ""; }} />
                </div>
                <div className="text-xs leading-5" style={{ color: theme.node.muted }}>
                    {pendingCount > 0 && !keep ? (
                        <>已有任务的内容已更改，请保留原文并在末尾追加。<Button type="link" size="small" onClick={() => setBatchState(projectId, { text: tasks.map((task) => task.line).join("\n") })}>恢复任务原文</Button></>
                    ) : unresolved.length
                        ? `还有 ${unresolved.length} 个 @参考未匹配，请在下方指定图片。`
                        : tasks.length ? "在末尾另起一行，可以继续追加任务。" : null}
                </div>
                <div className="flex flex-wrap gap-2">
                    {busy ? (
                        <Button block danger icon={<Square className="size-3.5 fill-current" />} disabled={!running} onClick={() => stop(projectId)}>{running ? t("agent.batch.stop") : t("agent.batch.finishing")}</Button>
                    ) : (
                        <>
                            <Button
                                type="text"
                                icon={<Plus className="size-4" />}
                                disabled={!canImport}
                                onClick={() => {
                                    const result = prepare(projectId, config);
                                    if (result === "ok") message.success(`已添加 ${addCount} 个视频任务到画布`);
                                    else if (result === "unresolved") message.warning("还有未匹配的 @参考，请先在下方指定图片");
                                    else if (result === "empty") message.warning("没有可导入的分镜");
                                    else if (result === "busy") message.warning("请先等待进行中的任务结束");
                                    else if (result === "stale-pending") message.warning("请保留已有任务并在末尾追加");
                                    else if (result === "no-canvas") message.warning(t("agent.batch.openCanvas"));
                                }}
                            >
                                {prepared ? "已添加到画布" : sameBatch ? `补回缺失任务（${missingNodeCount}）` : `${tasks.length && keep ? "追加" : "添加"}任务（${addCount}）`}
                            </Button>
                            <Button type="primary" icon={<Play className="size-4" />} disabled={!canGenerate || !pendingCount} onClick={() => confirmGeneration("pending")}>
                                {pendingCount ? `开始批量生成（${pendingCount} 条）` : "开始批量生成"}
                            </Button>
                            {failedCount ? <Button type="text" icon={<RotateCcw className="size-4" />} disabled={!canGenerate} onClick={() => confirmGeneration("failed")}>{pendingCount ? "继续并重试失败项" : "按当前参数重试失败项"}（{failedCount + pendingCount}）</Button> : null}
                        </>
                    )}
                </div>
                {sameBatch && missingNodeCount ? <div className="text-xs leading-5" style={{ color: theme.node.muted }}>有 {missingNodeCount} 个视频节点已删除，可补回缺失任务。</div> : null}
                {preview.length ? (
                    <details className="space-y-2" open={!prepared || !!unresolved.length}>
                        <summary className="cursor-pointer text-xs" style={{ color: theme.node.muted }}>{prepared ? "分镜时长与参考图" : "添加预览"} · {preview.length} 个镜头</summary>
                        {preview.map((shot, index) => (
                            <details key={index} className="border-b py-1.5 text-xs" style={{ borderColor: theme.node.stroke }}>
                                <summary className="cursor-pointer leading-5">{shot.sequence.padStart(3, "0")} · {shot.title}{shot.seconds ? ` · ${shot.seconds} 秒` : " · 未标注时长"} · {shot.resolved.refIds.length} 个参考{shot.resolved.missing.length || shot.resolved.ambiguous.length ? " · 待匹配" : ""}</summary>
                                <div className="mt-1 flex items-center gap-2 leading-5" style={{ color: theme.node.muted }}>
                                    <span>时长</span>
                                    <InputNumber size="small" className="w-[76px]" min={minSeconds} max={maxSeconds} precision={0} value={shot.seconds ? Number(shot.seconds) : null} placeholder={String(config.videoSeconds || VIDEO_SECONDS_MIN)} disabled={secondsSource === "uniform"} onChange={(value) => updateShotSeconds(shot.sequence, value)} />
                                    <span>秒{secondsSource === "uniform" ? "（当前被统一时长覆盖）" : ""}</span>
                                </div>
                                <div className="mt-1 leading-5" style={{ color: theme.node.muted }}>参考：{shot.resolved.refIds.map((id) => images.find((node) => node.id === id)?.title).join("、") || "无"}</div>
                                <div className="mt-2 whitespace-pre-wrap break-words leading-5" style={{ color: theme.node.muted }}>{shot.line}</div>
                            </details>
                        ))}
                        {[...new Set([...unresolved, ...Object.keys(bindings)])].map((name) => (
                            <div key={name} className="space-y-1">
                                <div className="break-words text-xs" style={{ color: theme.node.muted }}>@{name} · {unresolved.includes(name) ? "未找到或存在同名，请指定参考图" : "已手动匹配"}</div>
                                <Select className="w-full" size="small" showSearch optionFilterProp="label" allowClear placeholder="选择已导入画布的图片" value={bindings[name]} disabled={busy} options={images.map((node) => ({ value: node.id, label: `${node.title} · ${node.id.slice(0, 6)}` }))} onChange={(id) => { const next = { ...bindings }; if (id) next[name] = id; else delete next[name]; setBatchState(projectId, { bindings: next }); }} />
                            </div>
                        ))}
                    </details>
                ) : null}
                {!hasCanvas ? <div className="text-xs" style={{ color: theme.node.muted }}>{!hydrated ? "正在读取当前画布的批量记录…" : t("agent.batch.openCanvas")}</div> : null}
                {tasks.length ? (
                    <div className="space-y-1.5">
                        <div className="text-xs" style={{ color: theme.node.muted }}>{t("agent.batch.summary", { total: tasks.length, running: count("running"), pending: count("pending"), success: count("success"), error: count("error") })}</div>
                        {tasks.map((task) => {
                            const Icon = STATUS_ICON[task.status];
                            const exists = task.nodeId && nodeIds.has(task.nodeId);
                            return (
                                <div key={task.id} className="flex items-start gap-2 border-b py-2" style={{ borderColor: theme.node.stroke }}>
                                    <Icon className={`mt-0.5 size-3.5 shrink-0 ${task.status === "running" ? "animate-spin" : ""}`} style={{ color: STATUS_COLOR[task.status] || theme.node.muted }} />
                                    <div className="min-w-0 flex-1">
                                        <button type="button" className="line-clamp-2 w-full text-left text-xs leading-5 enabled:hover:underline" title={t("canvas.sidePanel.focusNode")} disabled={!exists} onClick={() => task.nodeId && focusNode?.(task.nodeId)}>{task.title}</button>
                                        {task.error ? <div className="mt-0.5 line-clamp-2 text-[11px] leading-4 text-red-600" title={task.error}>{task.error}</div> : null}
                                    </div>
                                    <span className="shrink-0 text-xs leading-5" style={{ color: STATUS_COLOR[task.status] || theme.node.muted }}>{STATUS_LABEL[task.status]}</span>
                                    {task.status === "error" ? <Button size="small" type="text" className="!h-6 !w-6 !min-w-6 !p-0" title="按当前参数重试" icon={<RotateCcw className="size-3.5" />} disabled={!canGenerate || busy || !exists} onClick={() => confirmGeneration("failed", task.id)} /> : null}
                                </div>
                            );
                        })}
                    </div>
                ) : null}
            </div>
        </div>
    );
}
