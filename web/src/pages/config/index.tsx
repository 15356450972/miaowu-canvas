import { useTranslation } from "react-i18next";

import { AppConfigPanel } from "@/components/layout/app-config-modal";
import { VersionReleaseModal } from "@/components/layout/version-release-modal";

export default function ConfigPage() {
    const { t } = useTranslation();

    return (
        <main className="h-full overflow-y-auto bg-background">
            <div className="mx-auto max-w-6xl px-6 py-6">
                <div className="mb-5">
                    <div className="flex items-center justify-between gap-3">
                        <h1 className="text-xl font-semibold text-foreground">{t("config.title")}</h1>
                        <VersionReleaseModal settings />
                    </div>
                    <p className="mt-1 text-sm text-stone-500">{t("config.description")}</p>
                </div>
                <AppConfigPanel />
            </div>
        </main>
    );
}
