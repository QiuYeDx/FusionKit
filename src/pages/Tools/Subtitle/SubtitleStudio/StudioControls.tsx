import { type ComponentProps, type ReactNode, useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { getI18n, useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { SmoothCorners } from '@/components/qiuye-ui/smooth-corners';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { LIMITS } from '@/subtitle-studio/domain';

/** A track's language in the language of the interface; whatever is not a language code stays as it was written. */
export function studioLanguageName(language: string): string {
  try { return new Intl.DisplayNames([getI18n().resolvedLanguage ?? getI18n().language], { type: 'language' }).of(language === 'zh' ? 'zh-Hans' : language) ?? language; } catch { return language; }
}

/** Match record identity in selectors and destructive confirmations. */
export function formatStudioTrackName(language: string, index: number, unknownLanguage: string, name?: string): string {
  return name?.trim() || `${language === 'und' ? unknownLanguage : studioLanguageName(language)} · ${index + 1}`;
}

export function StudioFileName({ name, focusable = false }: { name: string; focusable?: boolean }) {
  const characters = Array.from(name);
  const tailLength = Math.min(12, Math.ceil(characters.length / 2));
  return <Tooltip delayDuration={350}>
    <TooltipTrigger asChild>
      <span className="studio-file-name" tabIndex={focusable ? 0 : undefined}>
        <span className="sr-only">{name}</span>
        <span aria-hidden="true" className="studio-file-name-start">{characters.slice(0, -tailLength).join('')}</span>
        <span aria-hidden="true" className="studio-file-name-end">{characters.slice(-tailLength).join('')}</span>
      </span>
    </TooltipTrigger>
    <TooltipContent sideOffset={6} className="w-max max-w-[min(20rem,calc(100vw-2rem))] whitespace-normal break-normal text-wrap [overflow-wrap:anywhere]">{name}</TooltipContent>
  </Tooltip>;
}

export function StudioIconButton({ label, children, ...props }: ComponentProps<typeof Button> & { label: string; children: ReactNode }) {
  return <Tooltip delayDuration={350}>
    <TooltipTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={label} {...props}>{children}</Button></TooltipTrigger>
    <TooltipContent sideOffset={6}>{label}</TooltipContent>
  </Tooltip>;
}

/** A status or error strip above the Studio panels, with the same smooth corners as the panels around it. */
export function StudioNotice({ className, ...props }: ComponentProps<typeof SmoothCorners>) {
  return <SmoothCorners radius={16} smoothing={0.72} className={className ? `studio-notice ${className}` : 'studio-notice'} {...props} />;
}

export function StudioPagination({ offset, total, busy, onChange, compact = false, pageSize = LIMITS.pageSize }: {
  offset: number; total: number; busy: boolean; onChange: (offset: number) => void; compact?: boolean; pageSize?: number;
}) {
  const { t } = useTranslation();
  const current = Math.floor(offset / pageSize) + 1;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const [draft, setDraft] = useState(String(current));
  useEffect(() => setDraft(String(current)), [current]);
  const commit = () => {
    const requested = Number(draft);
    if (!busy && Number.isInteger(requested) && requested >= 1 && requested <= pages && requested !== current) {
      onChange((requested - 1) * pageSize);
    }
    setDraft(String(current));
  };
  return <div className="studio-pagination">
    {!compact && <span className="studio-range">{total ? offset + 1 : 0}–{Math.min(offset + pageSize, total)} <span>/ {total.toLocaleString()}</span></span>}
    <div className="studio-page-controls">
      <StudioIconButton label={t('studio:previous')} disabled={busy || offset === 0} onClick={() => onChange(Math.max(0, offset - pageSize))}><ChevronLeft /></StudioIconButton>
      {pages > 1 && <form onSubmit={event => { event.preventDefault(); commit(); }} className="studio-page-jump">
        <input aria-label={t('studio:page_number')} type="number" min={1} max={pages} value={draft} disabled={busy} onChange={event => setDraft(event.target.value)} onBlur={() => setDraft(String(current))} />
        <span>/ {pages}</span>
      </form>}
      <StudioIconButton label={t('studio:next')} disabled={busy || offset + pageSize >= total} onClick={() => onChange(offset + pageSize)}><ChevronRight /></StudioIconButton>
    </div>
  </div>;
}

export function formatStudioTime(ms: number): string {
  const value = Math.abs(ms);
  return `${ms < 0 ? '-' : ''}${String(Math.floor(value / 3600000)).padStart(2, '0')}:${String(Math.floor(value / 60000) % 60).padStart(2, '0')}:${String(Math.floor(value / 1000) % 60).padStart(2, '0')}.${String(value % 1000).padStart(3, '0')}`;
}
