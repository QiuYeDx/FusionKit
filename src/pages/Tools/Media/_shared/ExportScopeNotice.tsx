import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import type { Scope as AudioScope } from "@/audio-editor/contract";
import type { Scope as VideoScope } from "@/media-editing/timeline";

// Only the active project's explicit choice survives switching pages. New inputs get new ids.
const choices = {
  audio: { id: "", value: "all" as AudioScope },
  video: { id: "", value: "all" as VideoScope },
};
export function useExportScope<T extends keyof typeof choices>(tool: T, id: string) {
  type Scope = (typeof choices)[T]["value"];
  const last = choices[tool];
  const [scope, setScope] = useState<Scope>(() => last.id === id ? last.value : "all");
  return [scope, (value: Scope) => {
    last.id = id;
    last.value = value;
    setScope(value);
  }] as const;
}

/** Called only after the main process verified that the replacement is the same source. */
export function relinkExportScope(tool: keyof typeof choices, from: string, to: string) {
  if (choices[tool].id === from) choices[tool].id = to;
}

export function focusEditorControl(selector: string) {
  const target = document.querySelector<HTMLElement>(selector);
  target?.scrollIntoView({ block: "center" });
  target?.focus({ preventScroll: true });
}

export function ExportScopeNotice({ issue, reset }: { issue: "selection" | "pieces" | "favorites"; reset: () => void }) {
  const { t } = useTranslation("recorder");
  return <div role="status" data-testid="export-scope-issue" className="flex flex-wrap items-center gap-2 pt-2 text-xs text-amber-700 dark:text-amber-400">
    <span>{issue === "selection" ? t("export.selectionLost") : issue === "favorites" ? t("favorites.empty") : t("export.piecesLost")}</span>
    <Button size="sm" variant="outline" className="text-foreground" onClick={() => focusEditorControl('[data-testid="editor-start"]')}>
      {issue === "selection" ? t("export.reselect") : t("editor.back_to_timeline")}
    </Button>
    <Button size="sm" variant="outline" className="text-foreground" data-testid="export-switch-all" onClick={reset}>{t("export.switchAll")}</Button>
  </div>;
}
