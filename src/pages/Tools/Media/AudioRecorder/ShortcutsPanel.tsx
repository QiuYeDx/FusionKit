import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { Keyboard, RotateCcw, TriangleAlert, X } from "lucide-react";
import { SHORTCUT_ACTIONS, type RecorderSnapshot, type ShortcutAction, type ShortcutBinding } from "@/audio-recorder/contract";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { recorderErrorCodeOf, type RecorderController } from "@/services/audio-recorder/controller";
import { showToast } from "@/utils/toast";
import { ToolConfigPanel } from "../../_shared/ui/ToolConfigPanel";
import { ToolSwitchRow } from "../../_shared/ui/ToolSwitchRow";
import { acceleratorFromKeyPress, formatAccelerator } from "./accelerator";
import { ERROR_LABELS, isMacRecorder, SHORTCUT_LABELS } from "./labels";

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
          <Tooltip delayDuration={350}>
            <TooltipTrigger asChild>
              <Button data-testid="recorder-shortcuts-reset" type="button" variant="ghost" size="icon-sm" className="-my-1.5 size-6" aria-label={t("shortcuts.reset")} onClick={() => controller.resetShortcuts().catch(failed)}>
                <RotateCcw className="size-3" />
              </Button>
            </TooltipTrigger>
            <TooltipContent sideOffset={6}>{t("shortcuts.reset")}</TooltipContent>
          </Tooltip>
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
            <ShortcutRow
              key={action}
              action={action}
              binding={shortcuts?.bindings[action] ?? null}
              enabled={shortcuts?.enabled ?? false}
              controller={controller}
              onError={failed}
            />
          ))}
        </ul>
        <p className={HINT}>{t("input.shortcut")} {t("shortcuts.discard_hint")}</p>
      </ToolConfigPanel>
    </div>
  );
}

function ShortcutRow({ action, binding, enabled, controller, onError }: {
  action: ShortcutAction; binding: ShortcutBinding | null; enabled: boolean; controller: RecorderController; onError: (error: unknown) => void;
}) {
  const { t } = useTranslation("recorder");
  const [capturing, setCapturing] = useState(false);
  const holding = useRef(false);
  const label = t(SHORTCUT_LABELS[action]);

  const hold = (value: boolean) => {
    if (holding.current === value) return;
    holding.current = value;
    controller.holdShortcuts(value).catch(() => undefined);
  };
  const finish = () => { setCapturing(false); hold(false); };
  // Leaving the page in the middle of typing a key gives the shortcuts back.
  useEffect(() => () => { if (holding.current) { holding.current = false; controller.holdShortcuts(false).catch(() => undefined); } }, [controller]);

  const begin = () => { setCapturing(true); hold(true); };
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!capturing) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") { finish(); return; }
    if (event.repeat) return;
    const result = acceleratorFromKeyPress(event.nativeEvent);
    if ("rejected" in result) return;
    finish();
    controller.setShortcut(action, result.accelerator).catch(onError);
  };

  const unavailable = enabled && binding?.status === "unavailable";
  return (
    <li data-testid={`recorder-shortcut-${action}`} data-status={binding?.status} className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 truncate text-xs">{label}</span>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            data-testid={`recorder-shortcut-${action}-key`}
            data-capturing={capturing || undefined}
            aria-label={t("shortcuts.change", { action: label })}
            disabled={!binding}
            onClick={begin}
            onKeyDown={onKeyDown}
            onBlur={() => { if (capturing) finish(); }}
            className={cn(
              "flex h-7 min-w-[108px] items-center justify-center rounded-smooth-lg border bg-muted/30 px-2 text-[11px] font-medium tabular-nums outline-none transition-colors",
              "hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50",
              capturing && "border-ring bg-background text-muted-foreground",
              !capturing && !binding?.accelerator && "text-muted-foreground",
              !capturing && binding?.accelerator && !enabled && "text-muted-foreground",
            )}
          >
            {capturing ? t("shortcuts.capture") : binding?.accelerator ? formatAccelerator(binding.accelerator) : t("shortcuts.none")}
          </button>
          <Tooltip delayDuration={350}>
            <TooltipTrigger asChild>
              <Button
                data-testid={`recorder-shortcut-${action}-clear`}
                type="button"
                variant="ghost"
                size="icon-sm"
                className={cn("size-6", !binding?.accelerator && "invisible")}
                aria-label={t("shortcuts.clear")}
                tabIndex={binding?.accelerator ? 0 : -1}
                onClick={() => controller.setShortcut(action, null).catch(onError)}
              >
                <X className="size-3" />
              </Button>
            </TooltipTrigger>
            <TooltipContent sideOffset={6}>{t("shortcuts.clear")}</TooltipContent>
          </Tooltip>
        </div>
      </div>
      {capturing ? <p data-testid="recorder-shortcut-capture-hint" className={HINT}>{isMacRecorder() ? t("shortcuts.capture_hint_mac") : t("shortcuts.capture_hint")}</p> : null}
      {unavailable && !capturing ? (
        <p data-testid={`recorder-shortcut-${action}-unavailable`} role="alert" className="flex items-start gap-1.5 text-[11px] leading-relaxed text-amber-700 dark:text-amber-400">
          <TriangleAlert aria-hidden className="mt-0.5 size-3 shrink-0" />{t("shortcuts.unavailable")}
        </p>
      ) : null}
    </li>
  );
}
