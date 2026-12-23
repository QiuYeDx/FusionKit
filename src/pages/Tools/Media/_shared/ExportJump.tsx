import { useTranslation } from "react-i18next";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useReducedMotionPreference } from "@/hooks/use-reduced-motion";

export const EXPORT_PANEL = "media-export";

/** Saving is the last panel, below everything that can be done first: this leads there from the top. */
export function ExportJump({ disabled }: { disabled: boolean }) {
  const { t } = useTranslation("recorder");
  const reduce = useReducedMotionPreference();
  return <Button size="sm" data-testid="export-jump" disabled={disabled} onClick={() => {
    const panel = document.getElementById(EXPORT_PANEL);
    panel?.scrollIntoView({ block: "center", behavior: reduce ? "auto" : "smooth" });
    panel?.querySelector<HTMLElement>("[data-testid$='-export']")?.focus({ preventScroll: true });
  }}><Download />{t("editor.export_jump")}</Button>;
}
