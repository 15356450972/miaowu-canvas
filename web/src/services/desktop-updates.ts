import { flushCanvasBatchStorage, useCanvasBatchStore } from "@/stores/canvas/use-canvas-batch-store";
import { flushCanvasFolder } from "@/stores/canvas/use-canvas-folder-store";
import { flushCanvasStorage, useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { useAgentStore } from "@/stores/use-agent-store";
import { flushAssetStorage, useAssetStore } from "@/stores/use-asset-store";
import { flushComicDramaStorage, useComicDramaStore, type ComicDramaShot } from "@/stores/use-comic-drama-store";
import { useConfigStore } from "@/stores/use-config-store";
import { useStorageStatusStore } from "@/stores/use-storage-status-store";
import { flushVideoReverseStorage, useVideoReverseStore } from "@/stores/use-video-reverse-store";
import { useWorkbenchAgentStore } from "@/stores/use-workbench-agent-store";

export type UpdateState = {
    current: string;
    platform: "darwin" | "win32";
    status: "idle" | "checking" | "current" | "downloading" | "ready" | "installing" | "error";
    version?: string;
    notes?: string;
    percent?: number;
    error?: string;
};

export type UpdateBridge = {
    getState: () => Promise<UpdateState | null>;
    subscribe: (handler: (state: UpdateState) => void) => () => void;
    check: () => Promise<void>;
    install: () => Promise<void>;
};

const generating = (shot: ComicDramaShot) => shot.imageStatus === "loading" || shot.videoStatus === "loading";

function checkWork() {
    const agent = useAgentStore.getState();
    const batch = useCanvasBatchStore.getState();
    const drama = useComicDramaStore.getState();
    const reverse = useVideoReverseStore.getState();
    if (useConfigStore.getState().syncingWebdav) throw new Error("正在同步数据，请完成后再安装");
    if (!batch.hydrated || !drama.hydrated || !reverse.hydrated || !useCanvasStore.getState().hydrated || !useAssetStore.getState().hydrated ||
        Object.values(useStorageStatusStore.getState().issues).some((issue) => issue.operation === "write" || issue.severity === "error")) {
        throw new Error("本地数据尚未就绪或保存失败，请检查存储状态后再试");
    }
    if (agent.canvasContext || agent.sending || agent.waiting ||
        useWorkbenchAgentStore.getState().tasks.some((task) => task.status === "running" || task.status === "queued") ||
        Object.values(batch.projects).some((p) => p.running || p.tasks.some((task) => task.status === "running")) ||
        drama.projects.some((p) => p.assets.some((a) => a.status === "loading") || p.shots.some(generating) || p.episodes?.some((e) => e.shots.some(generating))) ||
        reverse.projects.some((p) => p.assets.some((a) => a.targetStatus === "loading") || p.episodes.some((e) => e.status === "analyzing" || e.storyboardShots?.some(generating)))) {
        throw new Error("仍有任务进行中，请完成或停止后再安装");
    }
}

export async function prepareDesktopUpdate() {
    checkWork();
    await Promise.all([flushCanvasStorage(), flushCanvasBatchStorage(), flushAssetStorage(), flushComicDramaStorage(), flushVideoReverseStorage()]);
    await flushCanvasFolder();
    checkWork();
}
