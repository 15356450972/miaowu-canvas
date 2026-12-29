import { computeVideoSize, videoResolutionName, inferVideoRatio, parseVideoResolution, VIDEO_SECONDS_MAX, VIDEO_SECONDS_MIN, videoRatioOptions } from "@/lib/media-size";
import type { ModelPricing } from "@/services/api/model-pricing";
import { findChannelModel, isBuiltInChannel, isNewtakeRequest, NEWTAKE_MAX_DURATION_SECONDS, resolveModelRequestConfig, resolveModelScript, type AiConfig } from "@/stores/use-config-store";

export function pricedModel(config: AiConfig, value: string) {
    const entry = findChannelModel(config, value);
    return entry && isBuiltInChannel(entry.channel) && !entry.model.script?.trim() ? entry.model.name : undefined;
}

export function nearestValue(target: number, choices: number[]) {
    return choices.reduce((best, value) => Math.abs(value - target) < Math.abs(best - target) ? value : best);
}

export function canvasVideoOptions(config: AiConfig, api?: ModelPricing["video_api"]) {
    const request = resolveModelRequestConfig(config, config.model);
    const custom = Boolean(resolveModelScript(config, config.model));
    const newtake = !custom && isNewtakeRequest(request);
    const adjustments: string[] = [];
    const current = videoResolutionName(config.vquality);
    const sizes = api?.sizes?.filter((value) => /^(\d+p|[24]K)$/.test(value));
    const available = sizes?.length ? sizes : !custom && /K$/.test(current) ? ["480p", "720p", "1080p"] : [];
    const height = (label: string) => Number(parseVideoResolution(label));
    const quality = available.length && !available.includes(current)
        ? available.reduce((a, b) => Math.abs(height(a) - height(current)) <= Math.abs(height(b) - height(current)) ? a : b)
        : current;
    if (quality !== current) adjustments.push(`${current} → ${quality}`);
    const input = inferVideoRatio(config.size);
    const ratio = videoRatioOptions.find((item) => item.value === input && item.value !== "auto") || { value: "16:9", width: 16, height: 9 };
    const ratios = videoRatioOptions.filter((item) => item.value !== "auto" && api?.ratios?.includes(item.value));
    const distance = (item: typeof ratios[number]) => Math.abs(item.width / item.height - ratio.width / ratio.height);
    const selected = ratios.length ? ratios.reduce((a, b) => distance(a) <= distance(b) ? a : b).value : ratio.value;
    if (selected !== ratio.value) adjustments.push(`${ratio.value} → ${selected}`);

    const min = api?.seconds_min || VIDEO_SECONDS_MIN;
    const max = newtake ? NEWTAKE_MAX_DURATION_SECONDS : api?.size_seconds_max?.[quality] ?? api?.seconds_max ?? VIDEO_SECONDS_MAX;
    const durations = api?.seconds_options?.length
        ? api.seconds_options.map(Number).filter((value) => Number.isInteger(value) && value >= min && value <= max).sort((a, b) => a - b)
        : Array.from({ length: max - min + 1 }, (_, i) => i + min);
    const seconds = Number(config.videoSeconds) || 6;
    const next = durations.length ? nearestValue(seconds, durations) : seconds;
    if (String(next) !== config.videoSeconds) adjustments.push(`${config.videoSeconds} 秒 → ${next} 秒`);
    return {
        durations, newtake, custom, frames: !newtake && (custom || request.apiFormat === "gemini"),
        sizes, ratios: api?.ratios,
        notice: adjustments.length ? `已按模型调整为可用参数（${adjustments.join("，")}）` : "",
        settings: {
            videoSeconds: String(next),
            vquality: quality === current ? config.vquality : quality.replace(/p$/, ""),
            size: custom ? config.size : computeVideoSize(quality, selected),
        },
    };
}

export type CanvasVideoOptions = ReturnType<typeof canvasVideoOptions>;
