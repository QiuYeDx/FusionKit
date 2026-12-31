import { useState } from "react";
import { useTranslation } from "react-i18next";
import { BookOpenText } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { addLibraryTerms, type LibraryTerm } from "@/realtime-subtitles/glossary";
import { useRealtimeSubtitlesPreferences } from "@/store/tools/realtime-subtitles/useRealtimeSubtitlesPreferences";
import { showToast } from "@/utils/toast";

interface Choice { id: string; name: string; terms: LibraryTerm[] }

/** Copies the terms of one collection of the translation materials into the session's list. */
export function LibraryTerms({ disabled }: { disabled: boolean }) {
  const { t } = useTranslation("realtime");
  const { language, target, glossary, set } = useRealtimeSubtitlesPreferences();
  const [open, setOpen] = useState(false);
  /** Null: being read; `failed`: could not be. */
  const [choices, setChoices] = useState<Choice[] | "failed" | null>(null);
  const show = async (next: boolean) => {
    setOpen(next);
    if (!next) return;
    setChoices(null);
    try {
      const result = await window.translationKnowledge.read();
      if (!result.ok) throw new Error(result.error);
      const { collections, entries } = result.value.data;
      const spoken = language === "zh" ? ["zh", "zh-Hans", "zh-Hant"] : [language];
      setChoices(collections.filter(item => !item.archived && item.languagePair.target === target && (language === "auto" || spoken.includes(item.languagePair.source)))
        .map(({ id, name }) => ({ id, name, terms: entries.flatMap(entry => entry.kind === "term" && entry.enabled && entry.collectionId === id ? [entry.payload] : []) })).filter(item => item.terms.length));
    } catch { setChoices("failed"); }
  };
  const add = (choice: Choice) => {
    const { text, added } = addLibraryTerms(glossary, choice.terms);
    if (added) set({ glossary: text });
    showToast(added ? t("library.added", { count: added }) : t("library.nothing"), added ? "success" : "default");
    setOpen(false);
  };
  return <Popover open={open} onOpenChange={next => void show(next)}>
    <PopoverTrigger asChild><button type="button" data-testid="realtime-library" disabled={disabled} className="inline-flex items-center gap-1 rounded-sm text-[11px] font-medium text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50">
      <BookOpenText aria-hidden className="size-3" />{t("library.add")}</button></PopoverTrigger>
    <PopoverContent align="end" className="w-64 p-2">
      <p className="px-2 pt-1 text-xs font-semibold">{t("library.title")}</p>
      <p className="px-2 pb-1.5 pt-0.5 text-[11px] leading-relaxed text-muted-foreground">{t("library.hint")}</p>
      {choices === "failed" ? <p role="alert" className="px-2 py-2 text-xs text-destructive">{t("library.unreadable")}</p>
        : choices?.length === 0 ? <p className="px-2 py-2 text-xs text-muted-foreground">{t("library.empty")}</p>
        : <ul className="max-h-56 overflow-y-auto">{choices?.map(choice => <li key={choice.id}><button type="button" data-testid="realtime-library-choice" onClick={() => add(choice)}
          className="flex w-full items-center justify-between gap-2 rounded-smooth-md px-2 py-1.5 text-left text-xs outline-none transition-colors hover:bg-muted focus-visible:bg-muted">
          <span className="truncate">{choice.name}</span><span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">{t("library.terms", { count: choice.terms.length })}</span></button></li>)}</ul>}
    </PopoverContent>
  </Popover>;
}
