import { useMemo, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { UserRoundPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DialogTransition } from "@/components/qiuye-ui/dialog-motion";
import { MorphTooltip } from "@/components/qiuye-ui/morph-tooltip";
import { speakerNameSchema, type RealtimeStatus, type SpeakerEdit } from "@/realtime-subtitles/contract";
import type { CueUnit } from "@/realtime-subtitles/cues";
import { speakerLabel, speakerLetter, speakerPalette, type Attribution, type Speaker } from "@/realtime-subtitles/speakers";
import { ToolField } from "../../_shared/ui/ToolField";

export function SpeakerStatus({ state }: { state: RealtimeStatus["speakers"] }) {
  const { t } = useTranslation("realtime");
  if (state === "off") return null;
  const labels = { pending: "speakers.pending", active: "speakers.active", unavailable: "speakers.unavailable", unassigned: "speakers.unassigned" } as const;
  return <p data-testid="realtime-speaker-status" data-state={state} className="text-pretty text-[11px] leading-5 text-muted-foreground">{t(labels[state])}</p>;
}

export function SpeakerTag({ unit }: { unit: Attribution }) {
  const label = speakerLabel(unit);
  if (!label) return null;
  const { dark, light } = speakerPalette(unit);
  return <span className="inline-flex max-w-full items-center gap-1 text-xs font-medium text-[var(--light-ink)] dark:text-[var(--dark-ink)]"
    style={{ "--light-ink": dark, "--dark-ink": light } as CSSProperties}>
    <span className="size-1.5 shrink-0 rounded-full bg-current" aria-hidden />
    <span className="truncate">{label}</span>
  </span>;
}

/** An exact filter keeps A distinct from AA or an occurrence of 'a' in the transcript. */
export function useSpeakerFilter(lines: readonly Attribution[]) {
  const { t } = useTranslation("realtime");
  const [selected, choose] = useState("all");
  const { people, unknown, channels } = useMemo(() => {
    const ids = new Map<number, Speaker>();
    const channels = new Set<NonNullable<Attribution["channel"]>>();
    let unknown = false;
    for (const { speaker, channel } of lines) {
      if (channel) channels.add(channel);
      if (speaker) ids.set(speaker.id, speaker);
      else unknown = true;
    }
    return { people: [...ids.values()].sort((a, b) => a.id - b.id), unknown, channels: [...channels].sort() };
  }, [lines]);
  const picked = selected === "none" ? unknown : channels.some(c => c === selected) || people.some(s => String(s.id) === selected);
  const matches = (line: Attribution) => !picked || (selected === "none" ? !line.speaker
    : line.channel === selected || String(line.speaker?.id) === selected);
  const filter = people.length + Number(unknown) > 1 || channels.length > 1 ? (
    <Select value={picked ? selected : "all"} onValueChange={choose}>
      <SelectTrigger className="h-8! max-w-[40%] shrink-0 gap-1 text-xs" data-testid="realtime-speaker-filter" aria-label={t("speakers.filter")}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="all">{t("speakers.all")}</SelectItem>
        {channels.length > 1 && channels.map(channel => <SelectItem value={channel} key={channel}>{channel}</SelectItem>)}
        {people.map(s => <SelectItem value={String(s.id)} key={s.id}><SpeakerTag unit={{ speaker: s }} /></SelectItem>)}
        {unknown && !!people.length && <SelectItem value="none">{t("speakers.anonymous")}</SelectItem>}
      </SelectContent>
    </Select>
  ) : null;
  return { filter, picked, matches, people, choose };
}

export function SpeakerButton({ unit, edit }: { unit: CueUnit; edit: (unit: CueUnit) => void }) {
  const { t } = useTranslation("realtime");
  const label = speakerLabel(unit);
  if (unit.status === "partial") return <SpeakerTag unit={unit} />;
  return <MorphTooltip content={label ? label + " · " + t("speakers.edit") : t("speakers.edit")}>
    <button type="button" className="inline-flex min-h-5 max-w-full items-center rounded-smooth-sm text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      aria-label={t("speakers.edit")} data-testid="realtime-edit-speaker" onClick={() => edit(unit)}>
      {label ? <SpeakerTag unit={unit} /> : <UserRoundPlus className="size-3.5 opacity-60 group-hover:opacity-100" />}
    </button>
  </MorphTooltip>;
}

/** A separate control for one-line reassignment and a clearly scoped name change. */
export function SpeakerDialog({ unit, people, close, save }: {
  unit: CueUnit; people: Speaker[]; close: () => void; save: (edit: SpeakerEdit["edit"]) => Promise<void>;
}) {
  const { t } = useTranslation("realtime");
  const previous = unit.speaker;
  const [choice, setChoice] = useState(previous ? "rename" : "create");
  const [name, setName] = useState(previous?.name ?? "");
  const [busy, setBusy] = useState(false);
  const naming = choice === "rename" || choice === "create";
  const valid = !naming || speakerNameSchema.safeParse(name).success;
  const submit = async () => {
    if (!valid || busy) return;
    setBusy(true);
    try {
      const edit: SpeakerEdit["edit"] = choice === "rename" && previous ? { action: "rename", id: previous.id, name: name.trim() }
        : choice === "create" ? { action: "create", unit: unit.id, name: name.trim() }
        : { action: "assign", unit: unit.id, id: choice === "none" ? null : Number(choice) };
      await save(edit);
    } finally { setBusy(false); }
  };
  return <Dialog open onOpenChange={open => { if (!open && !busy) close(); }}>
    <DialogContent className="sm:max-w-sm" data-testid="realtime-speaker-editor">
      <DialogHeader><DialogTitle>{t("speakers.edit")}</DialogTitle><DialogDescription>{t("speakers.edit_hint")}</DialogDescription></DialogHeader>
      <p className="line-clamp-3 break-words text-[13px]">{unit.source}</p>
      <ToolField label={t("speakers.this_line")} htmlFor="speaker-choice">
        <Select disabled={busy} value={choice} onValueChange={value => { setChoice(value); setName(value === "rename" ? previous?.name ?? "" : ""); }}>
          <SelectTrigger id="speaker-choice" className="w-full"><SelectValue /></SelectTrigger>
          <SelectContent>
            {previous && <SelectItem value="rename">{t("speakers.rename")}</SelectItem>}
            {people.filter(s => s.id !== previous?.id).map(s => <SelectItem key={s.id} value={String(s.id)}><SpeakerTag unit={{ speaker: s }} /></SelectItem>)}
            <SelectItem value="create">{t("speakers.create")}</SelectItem>
            <SelectItem value="none">{t("speakers.anonymous")}</SelectItem>
          </SelectContent>
        </Select>
      </ToolField>
      <DialogTransition transitionKey={naming ? "name" : ""}>{naming && <ToolField label={t("speakers.new_name")} htmlFor="speaker-name">
        <Input id="speaker-name" data-testid="realtime-speaker-name" value={name} disabled={busy} maxLength={32} autoComplete="off"
          placeholder={choice === "rename" && previous ? speakerLetter(previous.id) : t("speakers.create")} aria-invalid={!valid} onChange={event => setName(event.target.value)}
          onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing) void submit(); }} />
        {!valid && <p role="alert" className="text-xs text-destructive">{t("speakers.invalid")}</p>}
      </ToolField>}</DialogTransition>
      <DialogFooter><Button variant="outline" disabled={busy} onClick={close}>{t("common:action.cancel")}</Button>
        <Button disabled={busy || !valid} data-testid="realtime-speaker-save" onClick={() => void submit()}>{t("common:action.save")}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
