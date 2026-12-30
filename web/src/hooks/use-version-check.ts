import { useCallback, useEffect, useState } from "react";
import { App } from "antd";
import { prepareDesktopUpdate, type UpdateState } from "@/services/desktop-updates";

let dismissed: string | undefined;

export function useVersionCheck() {
    const { message } = App.useApp();
    const bridge = window.canvasDesktop?.updates;
    const [state, setState] = useState<UpdateState | null>(null);
    const [open, setOpen] = useState(false);
    const [saving, setSaving] = useState(false);

    useEffect(() => {
        if (!bridge) return;
        let active = true;
        let received = false;
        const unsubscribe = bridge.subscribe((next) => {
            received = true;
            setState(next);
        });
        void bridge.getState().then((next) => {
            if (active && !received) setState(next);
        }).catch(() => { /* Older desktop builds may lack the update service. */ });
        return () => { active = false; unsubscribe(); };
    }, [bridge]);

    useEffect(() => {
        if (state?.status === "ready" && state.version !== dismissed) setOpen(true);
    }, [state]);

    const check = useCallback(() => {
        setOpen(true);
        void bridge?.check().catch(() => message.error("检查更新失败，请稍后重试"));
    }, [bridge, message]);

    const install = async () => {
        if (!bridge || saving || state?.status !== "ready") return;
        setSaving(true);
        try {
            await prepareDesktopUpdate();
            await bridge.install();
        } catch (error) {
            message.error(error instanceof Error ? error.message : "暂时无法安装更新");
        } finally {
            setSaving(false);
        }
    };

    const close = () => {
        if (state?.status === "ready") dismissed = state.version;
        setOpen(false);
    };
    return { state, open, close, show: () => setOpen(true), check, install, saving };
}
