import { useRef } from "react";
import { App, Button, Segmented } from "antd";
import { X } from "lucide-react";
import { STORYBOARD_PRESET_OPTIONS, useLocalStoryboardFiles, type StoryboardPreset } from "@/stores/use-comic-drama-store";

type Props = {
    projectId: string;
    value: StoryboardPreset;
    onChange: (preset: StoryboardPreset) => void;
    disabled: boolean;
    block?: boolean;
};

export function StoryboardPresetPicker({ projectId, value, onChange, disabled, block }: Props) {
    const { message } = App.useApp();
    const input = useRef<HTMLInputElement>(null);
    const file = useLocalStoryboardFiles((state) => state[projectId]);

    async function selectFile(source: File) {
        try {
            const text = (await source.text()).trim();
            if (!text) return message.warning("指令文件为空，请重新选择");
            useLocalStoryboardFiles.setState({ [projectId]: { name: source.name, text } });
        } catch {
            message.error("无法读取指令文件，请重新选择");
        }
    }

    return (
        <div className={block ? "space-y-1.5" : "flex flex-wrap items-center gap-1"}>
            <Segmented<StoryboardPreset> aria-label="分镜指令" block={block} size={block ? undefined : "small"} disabled={disabled} options={STORYBOARD_PRESET_OPTIONS} value={value} onChange={onChange} />
            {value === "quiet" && (
                <div className="flex items-center gap-1" title="文件仅在当前页面有效，拆镜时将发送给所选文本模型">
                    <input ref={input} type="file" hidden accept=".md,.txt" onChange={(event) => {
                        const source = event.target.files?.[0];
                        event.target.value = "";
                        if (source) void selectFile(source);
                    }} />
                    <Button type="link" size="small" disabled={disabled} onClick={() => input.current?.click()}>
                        <span className="max-w-36 truncate">{file?.name || "选择本地指令文件"}</span>
                    </Button>
                    {file && <Button type="text" size="small" aria-label="移除本地指令" disabled={disabled} icon={<X size={14} />} onClick={() => useLocalStoryboardFiles.setState({ [projectId]: undefined })} />}
                    {block && <span className="text-xs text-muted-foreground">仅本页有效，拆镜时发送给所选模型</span>}
                </div>
            )}
        </div>
    );
}
