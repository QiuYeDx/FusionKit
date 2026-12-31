import { useTranslation } from "react-i18next";
import { Keyboard, RotateCcw } from "lucide-react";
import { SHORTCUT_ACTIONS, type RecorderSnapshot } from "@/audio-recorder/contract";
import { Button } from "@/components/ui/button";
import { MorphTooltip } from "@/components/qiuye-ui/morph-tooltip";
import { recorderErrorCodeOf, type RecorderController } from "@/services/audio-recorder/controller";
import { showToast } from "@/utils/toast";
import { ToolConfigPanel } from "../../_shared/ui/ToolConfigPanel";
import { ToolSwitchRow } from "../../_shared/ui/ToolSwitchRow";
import { ERROR_LABELS, SHORTCUT_LABELS } from "./labels";
import { ShortcutField } from "./ShortcutField";

const HINT = "text-[11px] leading-relaxed text-muted-foreground";

/**
 * The global shortcuts: one switch, and a key per action. A key is changed by pressing the new
 * combination; while that is going on the main process lets go of every shortcut (a registered one
 * would act instead of being typed).
 */
export function ShortcutsPanel({ snapshot, controller }: { snapshot: RecorderSnapshot | null; controller: RecorderController }) {
  const { t } = useTranslation("recorder");
  const shortcuts = snapshot?.shortcuts;
  const failed = (error: unknown) => showToast(t(ERROR_LABELS[recorderErrorCodeOf(error)]), "error");

  return (
    <div data-testid="recorder-shortcuts">
      <ToolConfigPanel
        icon={Keyboard}
        title={t("shortcuts.title")}
        action={shortcuts ? (
          <MorphTooltip content={t("shortcuts.reset")}>
            <Button data-testid="recorder-shortcuts-reset" type="button" variant="ghost" size="icon-sm" className="-my-1.5 size-6" aria-label={t("shortcuts.reset")} onClick={() => controller.resetShortcuts().catch(failed)}>
              <RotateCcw className="size-3" />
            </Button>
          </MorphTooltip>
        ) : undefined}
      >
        <ToolSwitchRow
          id="recorder-shortcuts-enabled"
          testId="recorder-shortcuts-enabled"
          label={t("shortcuts.enabled")}
          hint={t("shortcuts.enabled_hint")}
          checked={shortcuts?.enabled ?? false}
          disabled={!shortcuts}
          onCheckedChange={enabled => { controller.setShortcutsEnabled(enabled).catch(failed); }}
        />
        <ul className="flex flex-col gap-2" aria-label={t("shortcuts.title")}>
          {SHORTCUT_ACTIONS.map(action => (
            <li key={action}>
              <ShortcutField
                testId={`recorder-shortcut-${action}`}
                label={t(SHORTCUT_LABELS[action])}
                binding={shortcuts?.bindings[action] ?? null}
                enabled={shortcuts?.enabled ?? false}
                hold={value => { controller.holdShortcuts(value).catch(() => undefined); }}
                change={accelerator => { controller.setShortcut(action, accelerator).catch(failed); }}
              />
            </li>
          ))}
        </ul>
        <p className={HINT}>{t("input.shortcut")} {t("shortcuts.discard_hint")}</p>
      </ToolConfigPanel>
    </div>
  );
}
