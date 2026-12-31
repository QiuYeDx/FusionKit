import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { TriangleAlert, X } from "lucide-react";
import type { ShortcutBinding } from "@/audio-recorder/contract";
import { Button } from "@/components/ui/button";
import { MorphTooltip } from "@/components/qiuye-ui/morph-tooltip";
import { cn } from "@/lib/utils";
import { acceleratorFromKeyPress, formatAccelerator } from "./accelerator";
import { isMacRecorder } from "./labels";

const HINT = "text-[11px] leading-relaxed text-muted-foreground";

/**
 * One global shortcut: its key is changed by pressing the new combination. `hold` is called with true while that goes
 * on, because a key that is still registered would act instead of being typed.
 */
export function ShortcutField({ testId, label, binding, enabled = true, hold: onHold, change }: {
  testId: string; label: string; binding: ShortcutBinding | null; enabled?: boolean; hold: (value: boolean) => void; change: (accelerator: string | null) => void;
}) {
  const { t } = useTranslation("recorder");
  const [capturing, setCapturing] = useState(false);
  const holding = useRef(false);
  const release = useRef(onHold);
  release.current = onHold;

  const hold = (value: boolean) => {
    if (holding.current === value) return;
    holding.current = value;
    onHold(value);
  };
  const finish = () => { setCapturing(false); hold(false); };
  // Leaving the page in the middle of typing a key gives the shortcuts back.
  useEffect(() => () => { if (holding.current) { holding.current = false; release.current(false); } }, []);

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
    change(result.accelerator);
  };

  const unavailable = enabled && binding?.status === "unavailable";
  return (
    <div data-testid={testId} data-status={binding?.status} className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 truncate text-xs">{label}</span>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            data-testid={`${testId}-key`}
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
          <MorphTooltip content={t("shortcuts.clear")}>
            <Button
              data-testid={`${testId}-clear`}
              type="button"
              variant="ghost"
              size="icon-sm"
              className={cn("size-6", !binding?.accelerator && "invisible")}
              aria-label={t("shortcuts.clear")}
              tabIndex={binding?.accelerator ? 0 : -1}
              onClick={() => change(null)}
            >
              <X className="size-3" />
            </Button>
          </MorphTooltip>
        </div>
      </div>
      {capturing ? <p data-testid="recorder-shortcut-capture-hint" className={HINT}>{isMacRecorder() ? t("shortcuts.capture_hint_mac") : t("shortcuts.capture_hint")}</p> : null}
      {unavailable && !capturing ? (
        <p data-testid={`${testId}-unavailable`} role="alert" className="flex items-start gap-1.5 text-[11px] leading-relaxed text-amber-700 dark:text-amber-400">
          <TriangleAlert aria-hidden className="mt-0.5 size-3 shrink-0" />{t("shortcuts.unavailable")}
        </p>
      ) : null}
    </div>
  );
}
