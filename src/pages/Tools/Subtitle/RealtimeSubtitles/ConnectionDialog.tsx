import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { CircleCheck, CircleX, ExternalLink, LoaderCircle } from "lucide-react";
import { DialogTransition } from "@/components/qiuye-ui/dialog-motion";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { workspaceIdSchema, type RealtimeStatus, type RealtimeValues } from "@/realtime-subtitles/contract";
import { REGIONS } from "@/realtime-subtitles/pricing";
import { realtimeErrorCodeOf, type RealtimeController } from "@/services/realtime-subtitles/controller";
import { useRealtimeSubtitlesPreferences } from "@/store/tools/realtime-subtitles/useRealtimeSubtitlesPreferences";
import { ToolField } from "../../_shared/ui/ToolField";
import { ToolRadioButtonGroup } from "../../_shared/ui/ToolRadioButtonGroup";
import { ERROR_LABELS, REGION_LABELS } from "./labels";

/** The official page that shows where the key and the workspace are. */
const KEY_HELP = "https://help.aliyun.com/zh/model-studio/get-api-key";

/** Region, workspace and key of the speech service. The key goes to the main process once and is never shown again. */
export function ConnectionDialog({ open, onOpenChange, status, controller }: { open: boolean; onOpenChange: (open: boolean) => void; status: RealtimeStatus; controller: RealtimeController }) {
  const { t } = useTranslation("realtime");
  const { region, engine, display, set } = useRealtimeSubtitlesPreferences();
  const connection = status.connections.find(item => item.region === region);
  const [apiKey, setApiKey] = useState("");
  const [workspaceId, setWorkspaceId] = useState("");
  const [working, setWorking] = useState<"save" | "test" | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [result, setResult] = useState<RealtimeValues["testConnection"] | null>(null);
  const saved = connection?.key === "saved" || connection?.key === "session";
  const savedWorkspace = connection?.workspaceId ?? "";
  useEffect(() => { if (open) { setApiKey(""); setWorkspaceId(savedWorkspace); setFailure(null); setResult(null); } }, [open, region, savedWorkspace]);

  const validWorkspace = workspaceIdSchema.safeParse(workspaceId).success;
  const changed = apiKey.trim() !== "" || workspaceId.trim() !== savedWorkspace;
  const usable = validWorkspace && (saved || apiKey.trim().length >= 8);
  const save = async () => {
    if (changed) await controller.call("saveConnection", { region, workspaceId: workspaceId.trim(), apiKey: apiKey.trim() || null });
    setApiKey("");
  };
  const run = async (kind: "save" | "test", work: () => Promise<void>) => {
    setWorking(kind);
    setFailure(null);
    setResult(null);
    try { await work(); } catch (error) { setFailure(t(ERROR_LABELS[realtimeErrorCodeOf(error)])); } finally { setWorking(null); }
  };
  const model = display === "source" || engine === "task-model" ? null : engine;

  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent className="sm:max-w-md" data-testid="realtime-connection">
      <DialogHeader>
        <DialogTitle>{t("connection.title")}</DialogTitle>
        <DialogDescription>{t("connection.description")}</DialogDescription>
      </DialogHeader>
      <div className="space-y-4">
        <ToolField label={t("connection.region")} hint={t("connection.region_hint")}>
          <ToolRadioButtonGroup value={region} ariaLabel={t("connection.region")} disabled={working !== null} onValueChange={value => set({ region: value })}
            options={REGIONS.map(value => ({ value, label: t(REGION_LABELS[value]), testId: "realtime-region-" + value }))} />
        </ToolField>
        <ToolField label="API Key" htmlFor="realtime-key" action={<a href={KEY_HELP} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 rounded-sm text-[11px] font-medium underline-offset-3 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
          {t("connection.get_key")}<ExternalLink aria-hidden className="size-3" /></a>}>
          <Input id="realtime-key" data-testid="realtime-key" type="password" autoComplete="off" spellCheck={false} value={apiKey} disabled={working !== null} onChange={event => setApiKey(event.target.value)}
            placeholder={saved ? t("connection.key_saved", { hint: connection!.hint ? `…${connection!.hint}` : "••••" }) : "sk-…"} />
          <p className="text-[11px] leading-relaxed text-muted-foreground">{t(status.canSaveKey ? "connection.key_note" : "connection.key_note_session")}</p>
        </ToolField>
        <ToolField label={t("connection.workspace")} hint={t("connection.workspace_hint")} htmlFor="realtime-workspace">
          <Input id="realtime-workspace" data-testid="realtime-workspace" autoComplete="off" spellCheck={false} value={workspaceId} disabled={working !== null} aria-invalid={!validWorkspace || undefined}
            onChange={event => setWorkspaceId(event.target.value)} placeholder={t("connection.workspace_placeholder")} />
        </ToolField>
        <DialogTransition transitionKey={failure ? "failure" : result ? "result" : working === "test" ? "testing" : ""}>
          {failure ? <p role="alert" className="text-xs leading-5 text-destructive">{failure}</p>
            : result ? <ul data-testid="realtime-test-result" className="space-y-1 text-xs leading-5">
              <TestLine name={t("connection.speech")} code={result.speech} />
              {model && <TestLine name={t("connection.translation")} code={result.translation} />}
            </ul>
            : working === "test" ? <p role="status" className="flex items-center gap-1.5 text-xs text-muted-foreground"><LoaderCircle aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" />{t("connection.testing")}</p> : null}
        </DialogTransition>
      </div>
      <DialogFooter>
        {saved && <Button type="button" variant="ghost" className="sm:mr-auto" data-testid="realtime-forget" disabled={working !== null || status.phase !== "idle"} onClick={() => void run("save", async () => { await controller.call("forgetKey", { region }); })}>{t("connection.forget")}</Button>}
        <Button type="button" variant="outline" data-testid="realtime-test" title={t(model ? "connection.test_hint" : "connection.test_asr")} disabled={!usable || working !== null || status.phase !== "idle"}
          onClick={() => void run("test", async () => { await save(); setResult(await controller.call("testConnection", { region, model })); })}>{t("connection.test")}</Button>
        <Button type="button" data-testid="realtime-save" disabled={!usable || working !== null} onClick={() => void run("save", async () => { await save(); onOpenChange(false); })}>{t("common:action.save")}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

function TestLine({ name, code }: { name: string; code: RealtimeValues["testConnection"]["speech"] }) {
  const { t } = useTranslation("realtime");
  return <li className="flex items-start gap-1.5">
    {code ? <CircleX aria-hidden className="mt-0.5 size-3.5 shrink-0 text-destructive" /> : <CircleCheck aria-hidden className="mt-0.5 size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />}
    <span><span className="font-medium">{name}</span> · {code ? t(ERROR_LABELS[code]) : t("connection.works")}</span>
  </li>;
}
