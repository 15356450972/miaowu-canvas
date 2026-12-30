import { memo } from "react";
import { Download, RefreshCw } from "lucide-react";
import { Button, Modal, Progress, Tag, Timeline } from "antd";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { parseChangelog } from "@/lib/release";
import { useVersionCheck } from "@/hooks/use-version-check";

function getTagColor(type: string) {
    if (type === "新增" || type === "Added") return "green";
    if (type === "修复" || type === "Fixed") return "red";
    if (type === "调整" || type === "Changed") return "blue";
    if (type === "文档" || type === "Docs") return "purple";
    return "default";
}

function releaseTypeLabel(type: string, t: TFunction) {
    const key = ({ 新增: "added", 修复: "fixed", 调整: "changed", 优化: "optimized", 文档: "docs" } as Record<string, string>)[type];
    return key ? t(`version.types.${key}`) : type;
}

export function VersionReleaseModal({ settings = false }: { settings?: boolean }) {
    const { t } = useTranslation();
    const { state, open, close, show, check, install, saving } = useVersionCheck();
    if (!state) return null;
    const { current, status, version, notes, percent, error } = state;
    const mac = state.platform === "darwin";
    const ready = status === "ready";
    const loading = status === "checking" || status === "downloading";
    const installing = saving || status === "installing";
    const label = ready ? "更新就绪" : status === "downloading" ? `下载中 ${percent}%` : settings ? t("version.checkUpdates") : `v${current}`;

    return (
        <>
            <Button
                size={settings ? "middle" : "small"}
                type={settings ? "default" : "text"}
                title={t("version.viewUpdates")}
                className={ready ? "!text-primary" : "text-muted-foreground"}
                onClick={settings && !ready && !loading ? check : show}
                icon={ready ? <Download className="size-4" /> : settings ? <RefreshCw className="size-4" /> : null}
            >
                {label}
            </Button>
            <Modal
                title={ready ? `新版本 v${version} 已下载` : t("version.title")}
                open={open}
                width={560}
                centered
                closable={!installing}
                keyboard={!installing}
                mask={{ closable: !installing }}
                onCancel={close}
                footer={<div className="flex justify-end gap-2">
                    <Button onClick={close} disabled={installing}>{ready ? "稍后更新" : loading ? "后台继续" : "关闭"}</Button>
                    {ready || installing ? (
                        <Button type="primary" loading={installing} onClick={install}>
                            {saving ? "正在保存" : mac ? "打开安装包并退出" : "重启并安装"}
                        </Button>
                    ) : (
                        <Button type="primary" loading={loading} onClick={check}>{error ? "重试" : t("version.checkUpdates")}</Button>
                    )}
                </div>}
            >
                <div className="mb-3 flex flex-wrap items-center gap-x-5 gap-y-1 text-sm text-muted-foreground">
                    <span>{t("version.currentVersion")} v{current}</span>
                    {version && <span>最新正式版 v{version}</span>}
                </div>
                <div aria-live="polite" className="mb-4 text-sm text-foreground">
                    {status === "checking" && t("version.checking")}
                    {status === "current" && "暂时没有更新的正式版。"}
                    {status === "downloading" && <><span>正在后台下载 v{version}</span><Progress percent={percent} /></>}
                    {error && <span role="alert" className="text-destructive">{error}</span>}
                    {(ready || installing) && (mac
                        ? "保存完成后将打开安装包并退出。请把喵呜漫剧拖入「应用程序」，选择替换，再重新打开。"
                        : "保存完成后将退出喵呜漫剧，安装新版并自动重启。")}
                </div>
                <ReleaseHistory current={current} version={version} notes={notes} />
            </Modal>
        </>
    );
}

const ReleaseHistory = memo(function ReleaseHistory({ current, version, notes }: { current: string; version?: string; notes?: string }) {
    const { t } = useTranslation();
    const remote = notes ? parseChangelog(`## v${version}\n${notes}`) : [];
    const releases = [...remote, ...__APP_RELEASES__.filter((release) => !notes || release.version !== `v${version}`)];
    return (
        <div className="max-h-[48vh] overflow-y-auto border-t border-border pt-4">
            {notes && !remote.length && <div className="mb-5 whitespace-pre-wrap break-words text-sm leading-6 text-foreground">{notes}</div>}
            <Timeline
                items={releases.map((release) => ({
                    content: (
                        <div>
                            <div className="flex flex-wrap items-center gap-2">
                                <span className="text-sm font-semibold text-foreground">{release.version === "Unreleased" ? t("version.unreleased") : release.version}</span>
                                <span className="text-xs text-muted-foreground">{release.date}</span>
                                <div className="flex min-w-0 items-center gap-1.5">
                                    {release.version === `v${version}` ? <Tag color="green">{t("version.latest")}</Tag> : null}
                                    {release.version === `v${current}` ? <Tag>{t("version.current")}</Tag> : null}
                                </div>
                            </div>
                            <div className="mt-2 space-y-1.5">
                                {release.items.map((item, index) => (
                                    <div key={`${release.version}-${index}`} className="flex items-start gap-2 text-sm leading-6 text-foreground">
                                        <Tag color={getTagColor(item.type)} className="m-0 mt-0.5 shrink-0 whitespace-nowrap">
                                            {releaseTypeLabel(item.type, t)}
                                        </Tag>
                                        <span className="min-w-0 flex-1">{item.content}</span>
                                    </div>
                                ))}
                            </div>
                        </div>
                    ),
                }))}
            />
        </div>
    );
});
