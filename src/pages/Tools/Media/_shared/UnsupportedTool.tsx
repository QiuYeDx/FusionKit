import { useTranslation } from "react-i18next";
import { MonitorX } from "lucide-react";
import { SmoothCorners } from "@/components/qiuye-ui/smooth-corners";

/** The editing tools need the bundled media tools, which not every platform has. */
export function UnsupportedTool() {
  const { t } = useTranslation("recorder");
  return <SmoothCorners radius={16} smoothing={0.72} className="flex flex-col items-center gap-3 border bg-card px-6 py-10 text-center text-card-foreground">
    <div className="flex size-10 items-center justify-center rounded-smooth-lg border bg-muted/40 text-foreground/70"><MonitorX aria-hidden className="size-5" /></div>
    <h2 className="text-sm font-semibold">{t("unsupported.title")}</h2>
  </SmoothCorners>;
}
