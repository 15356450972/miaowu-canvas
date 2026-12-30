import { lazy, Suspense, useState, type PointerEvent as ReactPointerEvent } from "react";
import { motion } from "motion/react";
import { useTranslation } from "react-i18next";

import { App, Button, Dropdown } from "antd";
import { ChevronDown, PlugZap, RadioTower } from "lucide-react";
import { useLocation, useParams } from "react-router-dom";

import { ApiAgentPanel } from "./api-agent-panel";
import { hasAgentUrlBootstrap } from "@/lib/agent/agent-url-bootstrap";
import { canvasThemes } from "@/lib/canvas-theme";
import { CANVAS_AGENT_PANEL_MOTION_MS, useAgentStore } from "@/stores/use-agent-store";
import { useThemeStore } from "@/stores/use-theme-store";

const LocalAgentPanel = lazy(() => import("./local-agent-panel").then((module) => ({ default: module.LocalAgentPanel })));
const modeKey = "canvas-agent-mode";
const PANEL_MOTION_SECONDS = CANVAS_AGENT_PANEL_MOTION_MS / 1000;

export function AgentPanel() {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { id } = useParams();
    const location = useLocation();
    const { message } = App.useApp();
    const [local, setLocal] = useState(() => useAgentStore.getState().enabled || hasAgentUrlBootstrap(location.hash) || new URLSearchParams(location.search).has("agentUrl") || localStorage.getItem(modeKey) === "local");
    const modePicker = (
        <Dropdown trigger={["click"]} menu={{
            selectedKeys: [local ? "local" : "api"],
            items: [{ key: "api", label: "API 直连", icon: <RadioTower className="size-4" /> }, { key: "local", label: "本地 Agent", icon: <PlugZap className="size-4" /> }],
            onClick: ({ key }) => {
                if ((key === "local") === local) return;
                const agent = useAgentStore.getState();
                if (local && (agent.sending || agent.waiting || agent.pendingTool || agent.pendingApprovals.length)) {
                    message.info("请先结束本地 Agent 当前操作");
                    return;
                }
                if (local && agent.enabled) agent.disconnectAgent();
                if (!local) agent.setAgentState({ activeTab: "setup" });
                localStorage.setItem(modeKey, key);
                setLocal(key === "local");
            },
        }}>
            <Button type="text" size="small" aria-label="切换 Agent 模式" className="!gap-1 !px-1">
                {local ? "本地" : "API 直连"}<ChevronDown className="size-3.5" />
            </Button>
        </Dropdown>
    );
    const width = useAgentStore((state) => state.width);
    const [resizing, setResizing] = useState(false);
    const panelOpen = useAgentStore((state) => state.panelOpen);
    const panelClosing = useAgentStore((state) => state.panelClosing);
    const setAgentState = useAgentStore((state) => state.setAgentState);
    const startResize = (event: ReactPointerEvent<HTMLButtonElement>) => {
        event.preventDefault();
        const startX = event.clientX;
        const startWidth = width;
        let nextWidth = startWidth;
        const onMove = (moveEvent: PointerEvent) => {
            nextWidth = Math.min(760, Math.max(360, startWidth + startX - moveEvent.clientX));
            setAgentState({ width: nextWidth });
        };
        const onUp = () => {
            localStorage.setItem("canvas-agent-panel-width", String(nextWidth));
            window.removeEventListener("pointermove", onMove);
            window.removeEventListener("pointerup", onUp);
            setResizing(false);
        };
        setResizing(true);
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
    };

    return (
        <motion.div
            className="absolute inset-y-0 right-0 z-[70] flex h-full max-w-full shrink-0 xl:relative xl:max-w-[45vw]"
            inert={!panelOpen}
            initial={{ width: 0, opacity: 0 }}
            animate={{ width: panelOpen ? width + 1 : 0, opacity: panelOpen ? 1 : 0 }}
            transition={{ duration: resizing ? 0 : PANEL_MOTION_SECONDS, ease: [0.22, 1, 0.36, 1] }}
            style={{ overflow: "clip", pointerEvents: panelOpen && !panelClosing ? undefined : "none" }}
        >
            <motion.aside
                className="relative flex h-full max-w-screen shrink-0 flex-col border-l xl:max-w-[45vw]"
                data-canvas-shortcuts-ignore
                initial={{ x: 48 }}
                animate={{ x: panelClosing ? 28 : 0 }}
                transition={{ duration: resizing ? 0 : PANEL_MOTION_SECONDS, ease: [0.22, 1, 0.36, 1] }}
                aria-label="Agent"
                style={{ width, background: theme.node.panel, borderColor: theme.node.stroke, color: theme.node.text }}
            >
                <button type="button" className="absolute inset-y-0 left-0 z-40 w-4 -translate-x-1/2 cursor-col-resize" onPointerDown={startResize} aria-label={t("agent.panel.resize")} />
                {local ? (
                    <Suspense fallback={null}><LocalAgentPanel embedded modePicker={modePicker} headless={!panelOpen && !panelClosing} /></Suspense>
                ) : (
                    <ApiAgentPanel key={id} modePicker={modePicker} hidden={!panelOpen && !panelClosing} />
                )}
            </motion.aside>
        </motion.div>
    );
}
