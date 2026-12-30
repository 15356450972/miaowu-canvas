import { inferVideoRatio, videoResolutionName } from "@/lib/media-size";
import { miaowuDreamSize } from "@/services/api/image";
import type { ModelPricing } from "@/services/api/model-pricing";
import type { AiConfig } from "@/stores/use-config-store";
import { getGenerationCount } from "./canvas-generation-helpers";

const priceFormat = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 6 });
const money = (price: number) => `¥${priceFormat.format(price)}`;
const units = { per_call: "次", per_image: "张", per_second: "秒" };

export type ModelCost = { label: string; detail: string; estimated?: boolean; amount?: number };

function videoMismatch(api: NonNullable<ModelPricing["video_api"]>, size: string, seconds: number, ratio: string) {
    if (api.sizes?.length && !api.sizes.includes(size)) return `支持 ${api.sizes.join(" / ")}`;
    if (api.ratios?.length && !api.ratios.includes(ratio)) return `不支持 ${ratio}`;
    if (api.seconds_options?.length && !api.seconds_options.some((item) => Number(item) === seconds)) return `支持 ${api.seconds_options.join(" / ")} 秒`;
    const max = api.size_seconds_max?.[size] ?? api.seconds_max;
    if (max && seconds > max) return `${size} 最长 ${max} 秒`;
    if (api.seconds_min && seconds < api.seconds_min) return `最短 ${api.seconds_min} 秒`;
}

export function estimateModelCost(item: ModelPricing, config: AiConfig, hasVideo: boolean): ModelCost | undefined {
    const pricing = item.cny_pricing;
    if (!pricing || pricing.currency !== "CNY" || !Object.hasOwn(units, pricing.unit)) return;
    const { unit, min_price: minimum } = pricing;
    const seconds = Number(config.videoSeconds) || 6;
    const video = item.video_api;
    const size = video ? videoResolutionName(config.vquality) : miaowuDreamSize(config.quality, config.size, item.image_api?.sizes);
    const ratio = inferVideoRatio(config.size);
    const mismatch = video && videoMismatch(video, size, seconds, ratio === "auto" ? "16:9" : ratio);
    const startingPrice = (detail: string) => ({
        label: typeof minimum === "number" && minimum >= 0 ? `${money(minimum)}/${units[unit]}起` : "待确认",
        detail,
    });
    if (video?.video_upscale) return startingPrice("按源视频规格计费");
    if (mismatch) return startingPrice(mismatch);
    if (hasVideo && pricing.video_input?.length) return startingPrice("含参考视频，按实际用量计费");
    const rule = pricing.rules?.filter((item) => item.size === size && (!video || !item.seconds_max || seconds <= item.seconds_max))
        .sort((a, b) => (a.seconds_max ?? Infinity) - (b.seconds_max ?? Infinity))[0];
    if (!rule || !Number.isFinite(rule.price) || rule.price < 0) return startingPrice("以渠道实际结算为准");
    const quantity = !video ? getGenerationCount(config.count) : unit === "per_second" ? seconds : 1;
    const detail = `${money(rule.price)}/${units[unit]}${unit === "per_call" && quantity === 1 ? "" : ` × ${quantity}`}`;
    return { label: `≈ ${money(rule.price * quantity)}`, detail, estimated: true, amount: rule.price * quantity };
}
