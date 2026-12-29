import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { App } from "antd";

import { estimateModelCost, type ModelCost } from "@/lib/canvas/canvas-model-cost";
import { canvasVideoOptions, pricedModel, type CanvasVideoOptions } from "@/lib/canvas/canvas-video-options";
import { modelPricingQuery } from "@/services/api/model-pricing";
import { isBuiltInChannel, type AiConfig, type ModelCapability } from "@/stores/use-config-store";

export function useCanvasModelPricing(config: AiConfig, mode: ModelCapability, hasVideo: boolean, onAdjust?: (settings: CanvasVideoOptions["settings"]) => void) {
    const { message } = App.useApp();
    const visual = mode === "image" || mode === "video";
    const { data, isLoading, isError } = useQuery({
        ...modelPricingQuery,
        enabled: visual && config.channels.some((channel) => isBuiltInChannel(channel) && channel.models.some((model) => model.capability === mode)),
    });
    const name = pricedModel(config, config.model);
    const videoOptions = mode === "video" && !(name && isLoading) ? canvasVideoOptions(config, name ? data?.get(name)?.video_api : undefined) : undefined;
    useEffect(() => {
        if (!videoOptions?.notice || !onAdjust) return;
        onAdjust(videoOptions.settings);
        message.info({ key: videoOptions.notice, content: videoOptions.notice });
    }, [message, onAdjust, videoOptions]);

    const getCost = (value: string): ModelCost | undefined => {
        const name = pricedModel(config, value);
        if (!name) return;
        if (isLoading) return { label: "查询中", detail: "" };
        if (isError) return { label: "价格暂不可用", detail: "" };
        const item = data?.get(name);
        if (!item || !(mode === "video" ? item.video_api : item.image_api)) return;
        const options = mode === "video" ? canvasVideoOptions({ ...config, model: value }, item.video_api) : undefined;
        const cost = estimateModelCost(item, { ...config, ...options?.settings }, hasVideo);
        return cost && options?.notice ? { ...cost, detail: `${cost.detail} · ${options.notice}` } : cost;
    };
    return { getCost: visual ? getCost : undefined, videoOptions };
}
