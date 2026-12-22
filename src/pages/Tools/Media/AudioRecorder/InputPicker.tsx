import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AudioLines, Mic, Monitor, RefreshCw } from "lucide-react";
import type { InputDevice } from "@/audio-recorder/contract";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import type { RecorderController } from "@/services/audio-recorder/controller";
import { useAudioRecorderPreferences } from "@/store/tools/media/useAudioRecorderPreferences";
import { DialogTransition } from "@/components/qiuye-ui/dialog-motion";
import { ToolRadioButtonGroup } from "../../_shared/ui/ToolRadioButtonGroup";

export function InputPicker({ input, dual, locked, label, controller, onListing }: {
  input: boolean; dual: boolean; locked: boolean; label?: string; controller: RecorderController; onListing: (busy: boolean) => void;
}) {
  const { t } = useTranslation("recorder");
  const { inputId, setInputMode, setInputId } = useAudioRecorderPreferences();
  const [devices, setDevices] = useState<InputDevice[]>([]);
  const [generation, refresh] = useState(0);
  const [state, setState] = useState<"loading" | "ready" | "error">("ready");
  useEffect(() => {
    if (!input || locked) { onListing(false); return; }
    let live = true;
    setState("loading");
    onListing(true);
    controller.listInputs().then(result => {
      if (live) { setDevices(result); setState("ready"); }
    }, () => {
      if (live) { setDevices([]); setState("error"); }
    }).finally(() => { if (live) onListing(false); });
    return () => { live = false; };
  }, [controller, generation, input, locked, onListing]);

  const missing = inputId !== "default" && !devices.some(item => item.id === inputId);
  return <div className="min-w-0 border-b pb-3">
    <ToolRadioButtonGroup value={dual ? "dual" : input ? "input" : "system"} ariaLabel={t("input.title")} disabled={locked || (input && state === "loading")}
      options={[
        { value: "system", label: <span className="flex items-center gap-1.5"><Monitor className="size-3.5" />{t("input.system")}</span>, testId: "recorder-source-system" },
        { value: "input", label: <span className="flex items-center gap-1.5"><Mic className="size-3.5" />{t("input.source")}</span>, testId: "recorder-source-input" },
        { value: "dual", label: <span className="flex items-center gap-1.5"><AudioLines className="size-3.5" />{t("dual.title")}</span>, testId: "recorder-source-dual" },
      ]} onValueChange={next => setInputMode(next !== "system", next === "dual")} />
    <DialogTransition transitionKey={locked ? "device" : "devices"} className="-mx-1" stageClassName="px-1 pt-2.5 pb-1">
      {!input ? null : locked ? <p data-testid="recorder-active-device" className="flex h-8 items-center gap-1.5 text-xs text-muted-foreground" title={label}>
        <Mic aria-hidden className="size-3.5 shrink-0" /><span className="truncate">{label || t("input.connecting")}</span></p>
      : <>
        <div className="flex min-w-0 items-center gap-2">
          <Select value={inputId} onValueChange={setInputId} disabled={state === "loading"}>
            <SelectTrigger aria-label={t("input.source")} data-testid="recorder-device" className="h-8 min-w-0 flex-1 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="default">{t("input.default")}</SelectItem>
              {missing && <SelectItem value={inputId} disabled>{t("input.missing")}</SelectItem>}
              {devices.map(({ id, label }, i) => <SelectItem key={id} value={id}>{label || t("input.number", { number: i + 1 })}</SelectItem>)}
            </SelectContent>
          </Select>
          <Button type="button" variant="outline" size="icon-sm" data-testid="recorder-refresh" title={t("input.refresh")}
            aria-label={t("input.refresh")} disabled={state === "loading"} onClick={() => refresh(n => n + 1)}>
            <RefreshCw className={state === "loading" ? "animate-spin motion-reduce:animate-none" : ""} />
          </Button>
        </div>
        {state !== "loading" && (state === "error" || missing || !devices.length) &&
          <p className="pt-2 text-xs text-amber-700 dark:text-amber-400" role="status">
            {t(state === "error" ? "errors.input_failed" : missing ? "errors.input_missing" : "input.unknown")}
          </p>}
      </>}
    </DialogTransition>
  </div>;
}
