type PriceRule = { size: string; seconds_max?: number; price: number };

export type ModelPricing = {
    model_name: string;
    cny_pricing?: {
        currency: string;
        unit: "per_call" | "per_image" | "per_second";
        rules?: PriceRule[];
        min_price?: number;
        video_input?: { price: number; size?: string }[];
    };
    image_api?: { sizes: string[] };
    video_api?: {
        sizes: string[];
        ratios: string[];
        seconds_min?: number;
        seconds_max?: number;
        size_seconds_max?: Record<string, number>;
        seconds_options?: string[];
        video_upscale?: boolean;
    };
};

/** 只读取喵呜公开价目表，不发送渠道密钥或画布内容。 */
export async function fetchMiaowuPricing({ signal }: { signal: AbortSignal }) {
    const response = await fetch("/__miaowu/api/pricing", { signal, credentials: "omit" });
    if (!response.ok) throw new Error("无法获取模型价格");
    const result: { success: boolean; data: ModelPricing[] } = await response.json();
    if (!result.success || !Array.isArray(result.data)) throw new Error("模型价格数据无效");
    return new Map(result.data.map((item) => [item.model_name, item]));
}

export const modelPricingQuery = { queryKey: ["miaowu-pricing"], queryFn: fetchMiaowuPricing };
