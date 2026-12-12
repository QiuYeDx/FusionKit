import { ArrowRight, Bot, Settings2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { toolLabel } from "@/agent/external/activity-text";
import { externalActivityPath } from "@/pages/ExternalAgentActivity/route";
import { cn } from "@/lib/utils";
import NoticeEmpty from "./NoticeEmpty";
import { StatusDot, useAgentState } from "./agent-state";

const SESSIONS_SHOWN = 3;

/** Connected external agents, what they last did, and the way to the activity page. */
export default function AgentView({ now, onGo }: { now: number; onGo: (path: string) => void }) {
  const { t } = useTranslation("setting");
  const { t: tc } = useTranslation("common");
  const { status, activity, running, waitingCount, unseen, total, sessions, count, waiting } = useAgentState();

  const target = Object.entries(unseen).find(([, value]) => value > 0)?.[0] ?? (count === 1 ? sessions[0].id : undefined);
  const off = status?.enabled === false;
  const stateKey = waiting ? "state_waiting" : running ? "state_running" : count ? "state_connected" : "state_idle";
  const stateLabel = off ? tc("notification_center.agent_state_off") : t(`external_agent.activity.titlebar.${stateKey}`);

  return (
    <div className="text-[13px]">
      <div className="flex min-w-0 items-center gap-1.5 px-3.5 pb-2 pt-3 text-[12px] text-muted-foreground">
        <StatusDot waiting={waiting} running={running} connected={count > 0} />
        <span className={cn("shrink-0 font-medium text-foreground", waiting && "text-amber-600 dark:text-amber-400")}>{stateLabel}</span>
        {status && !off && <span className="min-w-0 truncate">· {t("external_agent.activity.trust_now", { trust: t(`external_agent.trust.${status.trust}.name`) })}</span>}
      </div>

      {waiting && (
        <div className="mx-3.5 mb-2 rounded-smooth-md bg-amber-500/10 px-2.5 py-1.5 text-[12px] text-amber-700 dark:text-amber-300" data-testid="titlebar-external-waiting">
          {t("external_agent.activity.titlebar.waiting", { count: waitingCount })}
        </div>
      )}

      {count > 0 ? (
        <div className="mx-2 space-y-0.5 border-t py-1.5">
          {sessions.slice(0, SESSIONS_SHOWN).map((session) => {
            const last = activity[session.id]?.at(-1);
            const minutes = Math.max(0, Math.floor((now - session.connectedAt) / 60_000));
            return (
              <button key={session.id} type="button" className="flex w-full min-w-0 items-start gap-2.5 rounded-smooth-md px-1.5 py-1.5 text-left outline-none transition-colors hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                data-testid="titlebar-external-session" onClick={() => onGo(externalActivityPath(session.id))}>
                <span aria-hidden className="mt-[7px] size-1.5 shrink-0 rounded-full bg-emerald-500" />
                <span className="min-w-0 flex-1">
                  <span className="flex min-w-0 items-baseline gap-1.5">
                    <span className="truncate font-mono text-[12.5px]">{session.client.name}</span>
                    {session.client.version && <span className="shrink-0 text-[11px] text-muted-foreground">{session.client.version}</span>}
                    <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">
                      {minutes ? t("external_agent.sessions.connected_minutes", { count: minutes }) : t("external_agent.sessions.connected_now")}
                    </span>
                  </span>
                  <span className="block truncate text-[11.5px] text-muted-foreground">
                    {last ? <>{t("external_agent.sessions.last", { tool: toolLabel(t, last.tool) })} <span className={last.ok ? "" : "text-destructive"}>
                      {last.ok ? t("external_agent.sessions.ok") : t("external_agent.sessions.failed", { error: last.error ?? "" })}</span></> : t("external_agent.activity.titlebar.no_calls")}
                  </span>
                </span>
              </button>
            );
          })}
          {count > SESSIONS_SHOWN && <div className="px-1.5 pb-1 text-[11.5px] text-muted-foreground">{t("external_agent.activity.titlebar.more", { count: count - SESSIONS_SHOWN })}</div>}
        </div>
      ) : (
        <div className="border-t">
          <NoticeEmpty icon={Bot} testId="titlebar-external-empty"
            title={off ? tc("notification_center.agent_off_title") : tc("notification_center.agent_empty_title")}
            hint={off ? tc("notification_center.agent_off_hint") : tc("notification_center.agent_empty_hint")} />
        </div>
      )}

      <div className="flex items-center gap-1.5 border-t p-2">
        <Button type="button" size="sm" className="h-8 flex-1 justify-between gap-2" data-testid="titlebar-external-open" onClick={() => onGo(externalActivityPath(target))}>
          <span className="flex min-w-0 items-center gap-1.5">
            {t("external_agent.activity.titlebar.view_activity")}
            {total > 0 && <span className="rounded-full bg-primary-foreground/20 px-1.5 text-[10.5px] tabular-nums">{t("external_agent.activity.titlebar.unseen", { count: total })}</span>}
          </span>
          <ArrowRight className="size-3.5" />
        </Button>
        <Button type="button" variant="outline" size="icon-sm" className="size-8 text-muted-foreground hover:text-foreground" aria-label={t("external_agent.activity.titlebar.settings")} title={t("external_agent.activity.titlebar.settings")}
          data-testid="titlebar-external-settings" onClick={() => onGo("/setting?tab=external")}><Settings2 /></Button>
      </div>
    </div>
  );
}
