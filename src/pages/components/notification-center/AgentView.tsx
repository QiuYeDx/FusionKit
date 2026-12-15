import { History, Settings2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { toolLabel } from "@/agent/external/activity-text";
import { externalActivityPath } from "@/pages/ExternalAgentActivity/route";
import { cn } from "@/lib/utils";
import { AgentGlyph, useAgentState } from "./agent-state";
import { relativeTime } from "./relative-time";

const SESSIONS_SHOWN = 3;
const ROW = "flex w-full min-w-0 items-start gap-2.5 rounded-smooth-md px-2 py-1.5 text-left outline-none transition-colors hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

/** The card for what is live right now, above the notices: who is connected, what they last did, and the ways to the activity page and the settings. */
export default function AgentView({ now, onGo }: { now: number; onGo: (path: string) => void }) {
  const { t, i18n } = useTranslation("setting");
  const { t: tc } = useTranslation("common");
  const { status, activity, running, waitingCount, unseen, total, sessions, count, waiting } = useAgentState();

  const target = Object.entries(unseen).find(([, value]) => value > 0)?.[0] ?? (count === 1 ? sessions[0].id : undefined);
  // Changes left by connections that have no row of their own: ended ones, or those past the shown few.
  const shown = sessions.slice(0, SESSIONS_SHOWN);
  const elsewhere = Object.entries(unseen).filter(([id, value]) => value > 0 && !shown.some((session) => session.id === id));
  const elsewhereCount = elsewhere.reduce((sum, [, value]) => sum + value, 0);
  const note = waiting ? t("external_agent.activity.titlebar.waiting", { count: waitingCount })
    : running ? t("external_agent.activity.titlebar.running")
    : !count ? t("external_agent.activity.titlebar.state_idle")
    : status ? t(`external_agent.trust.${status.trust}.name`) : null;
  const noteTitle = status ? t("external_agent.activity.trust_now", { trust: t(`external_agent.trust.${status.trust}.name`) }) : undefined;
  const activityLabel = [t("external_agent.activity.titlebar.view_activity"), total ? t("external_agent.activity.titlebar.unseen", { count: total }) : null].filter(Boolean).join(" · ");

  return (
    <section aria-label={t("external_agent.activity.titlebar.panel_title")} className="mx-2 mb-1.5 rounded-smooth-lg bg-muted/60 pb-1" data-testid="titlebar-external-card">
      <div className="flex h-8 items-center gap-2 pl-3 pr-1 text-[11px] text-muted-foreground">
        <span className="shrink-0">{t("external_agent.activity.titlebar.panel_title")}</span>
        {note && <span title={noteTitle} data-testid={waiting ? "titlebar-external-waiting" : "titlebar-external-note"}
          className={cn("min-w-0 truncate", waiting ? "font-medium text-amber-600 dark:text-amber-400" : "opacity-80")}>{note}</span>}
        <span className="ml-auto flex shrink-0">
          <Button type="button" variant="ghost" size="icon-xs" className="size-6 text-muted-foreground hover:bg-foreground/5 hover:text-foreground" aria-label={activityLabel} title={activityLabel}
            data-testid="titlebar-external-open" onClick={() => onGo(externalActivityPath(target))}><History className="size-3.5" /></Button>
          <Button type="button" variant="ghost" size="icon-xs" className="size-6 text-muted-foreground hover:bg-foreground/5 hover:text-foreground" aria-label={t("external_agent.activity.titlebar.settings")} title={t("external_agent.activity.titlebar.settings")}
            data-testid="titlebar-external-settings" onClick={() => onGo("/setting?tab=external")}><Settings2 className="size-3.5" /></Button>
        </span>
      </div>

      {(count > 0 || elsewhereCount > 0) && (
        <div className="px-1">
          {shown.map((session) => {
            const last = activity[session.id]?.at(-1);
            const fresh = unseen[session.id] ?? 0;
            const minutes = Math.max(0, Math.floor((now - session.connectedAt) / 60_000));
            const connected = minutes ? t("external_agent.sessions.connected_minutes", { count: minutes }) : t("external_agent.sessions.connected_now");
            const at = last?.at ?? session.connectedAt;
            return (
              <button key={session.id} type="button" className={ROW} data-testid="titlebar-external-session"
                title={[`${session.client.name} ${session.client.version ?? ""}`.trim(), connected].join(" · ")} onClick={() => onGo(externalActivityPath(session.id))}>
                <span className="flex h-[18px] items-center text-foreground/80"><AgentGlyph className="size-4" connected waiting={false} running={false} /></span>
                <span className="min-w-0 flex-1">
                  <span className="flex min-w-0 items-center gap-3 leading-[18px]">
                    <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{session.client.name}</span>
                    <time dateTime={new Date(at).toISOString()} className="shrink-0 text-[11px] tabular-nums text-muted-foreground">{relativeTime(at, now, i18n.language, tc("notification_center.just_now"))}</time>
                  </span>
                  <span className={cn("block truncate text-[12px] leading-4", fresh ? "text-foreground/80" : "text-muted-foreground")}>
                    {fresh ? t("external_agent.activity.titlebar.unseen", { count: fresh })
                      : last ? <>{t("external_agent.sessions.last", { tool: toolLabel(t, last.tool) })}{!last.ok && <span className="text-destructive"> {t("external_agent.sessions.failed", { error: last.error ?? "" })}</span>}</>
                      : t("external_agent.activity.titlebar.no_calls")}
                  </span>
                </span>
              </button>
            );
          })}
          {(count > SESSIONS_SHOWN || elsewhereCount > 0) && (
            <button type="button" className={cn(ROW, "pl-[34px] text-[12px] leading-4 text-muted-foreground")} data-testid="titlebar-external-more"
              onClick={() => onGo(externalActivityPath(elsewhere.length === 1 ? elsewhere[0][0] : undefined))}>
              {[count > SESSIONS_SHOWN ? t("external_agent.activity.titlebar.more", { count: count - SESSIONS_SHOWN }) : null,
                elsewhereCount ? t("external_agent.activity.titlebar.unseen", { count: elsewhereCount }) : null].filter(Boolean).join(" · ")}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
