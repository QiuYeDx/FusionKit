const formatters = new Map<string, Intl.RelativeTimeFormat>();

function relativeFormatter(language: string): Intl.RelativeTimeFormat {
  let formatter = formatters.get(language);
  if (!formatter) {
    formatter = new Intl.RelativeTimeFormat(language, { numeric: "always", style: "narrow" });
    formatters.set(language, formatter);
  }
  return formatter;
}

/** "Just now", "5 min. ago", "3 h ago", "2 d ago", then a short date. */
export function relativeTime(at: number, now: number, language: string, justNow: string): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 45) return justNow;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return relativeFormatter(language).format(-minutes, "minute");
  const hours = Math.round(minutes / 60);
  if (hours < 24) return relativeFormatter(language).format(-hours, "hour");
  const days = Math.round(hours / 24);
  if (days < 7) return relativeFormatter(language).format(-days, "day");
  return new Intl.DateTimeFormat(language, { month: "short", day: "numeric" }).format(at);
}
