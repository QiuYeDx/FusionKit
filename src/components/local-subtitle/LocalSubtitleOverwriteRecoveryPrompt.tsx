import { useCallback, useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { AlertCircle, FileText, FolderOpen, Loader2, RefreshCw } from "lucide-react";
import {
  DialogDescription,
  DialogTitle,
  ScrollableDialog,
  ScrollableDialogContent,
  ScrollableDialogHeader,
} from "@/components/qiuye-ui/scrollable-dialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import type { LocalSubtitleOverwriteRecoveryItem } from "@/services/local-subtitle/localSubtitleOverwriteRecoveryService";
import type { LocalSubtitleTaskEventEnvelope } from "@/type/localSubtitle";
import { toast } from "@/utils/toast";
import { OVERWRITE_RECOVERY_TOAST_ID, unannouncedRecoveries, useOverwriteRecoveryDialog, useOverwriteRecoveryState } from "./overwrite-recovery-view";

/**
 * Subtitle files whose replacement was cut off (a crash, a lost drive) and that need the user to finish.
 *
 * Only real work shows up: a toast once, and a row in the notification center until it is done. Whether the
 * recovery component itself loaded is not the user's business here; the transcriber says so beside its
 * "overwrite" option, the one place where it matters.
 */
export default function LocalSubtitleOverwriteRecoveryPrompt() {
  const { t, i18n } = useTranslation("subtitle");
  const { service, state } = useOverwriteRecoveryState();
  const { open, setOpen } = useOverwriteRecoveryDialog();
  const announced = useRef(new Set<string>());
  const dialogTitleRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    void service.refresh();
    const refreshWhenActive = () => {
      if (document.visibilityState === "visible") void service.refresh();
    };
    window.addEventListener("focus", refreshWhenActive);
    document.addEventListener("visibilitychange", refreshWhenActive);
    return () => {
      window.removeEventListener("focus", refreshWhenActive);
      document.removeEventListener("visibilitychange", refreshWhenActive);
    };
  }, [service]);

  useEffect(() => {
    try {
      return window.localSubtitleApi?.onTaskEvent((event) => {
        if (isOverwriteRecoveryCandidateEvent(event)) void service.refreshAfterCurrent();
      });
    } catch {
      return undefined;
    }
  }, [service]);

  useEffect(() => {
    const fresh = unannouncedRecoveries(state.items, announced.current);
    for (const id of fresh) announced.current.add(id);
    if (open || state.items.length === 0) toast.dismiss(OVERWRITE_RECOVERY_TOAST_ID);
    else if (fresh.length > 0) {
      toast.warning(t("local_transcriber.overwrite_recovery.notice_title", { count: state.items.length }), {
        id: OVERWRITE_RECOVERY_TOAST_ID,
        description: t("local_transcriber.overwrite_recovery.notice_description"),
        duration: 12_000,
        // The notification center keeps a row of its own until the files are done.
        inbox: false,
        action: { label: t("local_transcriber.overwrite_recovery.handle"), onClick: () => setOpen(true) },
      });
    }
  }, [state.items, open, setOpen, t]);

  useEffect(() => {
    if (!open) return;
    service.clearFeedback();
    void service.refresh();
  }, [open, service]);

  const recover = useCallback(async (recoveryId: string) => {
    const result = await service.recover(recoveryId);
    if (result.kind !== "recovered") return;
    toast.success(t(`local_transcriber.overwrite_recovery.settled.${result.outcome}`));
    const latest = service.getState();
    if (latest.availability === "ready" && !latest.queryErrorCode && !latest.items.length) setOpen(false);
  }, [service, setOpen, t]);

  const stale = !!state.queryErrorCode || state.availability === "unavailable" || state.availability === "blocked";
  const checking = state.refreshing || !!state.actionRecoveryId;
  return (
    <ScrollableDialog
      open={open}
      onOpenChange={setOpen}
      maxWidth="sm:max-w-lg"
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        dialogTitleRef.current?.focus();
      }}
    >
      <ScrollableDialogHeader>
        <DialogTitle ref={dialogTitleRef} tabIndex={-1} className="outline-none">
          {t("local_transcriber.overwrite_recovery.title")}
        </DialogTitle>
        <DialogDescription>{t("local_transcriber.overwrite_recovery.description")}</DialogDescription>
      </ScrollableDialogHeader>

      <ScrollableDialogContent
        fadeMasks
        className="min-w-0 max-w-full [&_[data-slot=scroll-area-viewport]>div]:!block [&_[data-slot=scroll-area-viewport]>div]:!min-w-0 [&_[data-slot=scroll-area-viewport]>div]:!w-full [&_[data-slot=scroll-area-viewport]>div]:!max-w-full"
      >
        <div data-testid="overwrite-recovery-dialog" className="min-w-0 max-w-full space-y-3">
          {state.feedback?.kind === "error" && <RecoveryError code={state.feedback.code} />}
          {state.feedback?.kind === "cancelled" && <p role="status" className="text-xs leading-5 text-muted-foreground">
            {t("local_transcriber.overwrite_recovery.cancelled")}
          </p>}
          {stale && <div className="flex flex-wrap items-center gap-2 rounded-smooth-lg border bg-muted/30 p-3" data-testid="overwrite-recovery-stale">
            <p role="status" className="min-w-0 flex-1 basis-48 text-xs leading-5">
              {t(state.items.length ? "local_transcriber.overwrite_recovery.stale" : "local_transcriber.overwrite_recovery.unverified")}
            </p>
            <Button type="button" size="sm" variant="outline" disabled={checking} onClick={() => { service.clearFeedback(); void service.refresh(); }}
              data-testid="overwrite-recovery-refresh"><RefreshCw className={state.refreshing ? "animate-spin" : undefined} />
              {t("local_transcriber.overwrite_recovery.refresh")}</Button>
          </div>}
          {state.items.length > 0 ? (
            <LocalSubtitleOverwriteRecoveryList
              items={state.items}
              actionRecoveryId={state.actionRecoveryId}
              stale={stale}
              locale={i18n.resolvedLanguage ?? i18n.language}
              labels={{
                itemTitle: (format) => t("local_transcriber.overwrite_recovery.item_title", { format }),
                chooseDirectory: t("local_transcriber.overwrite_recovery.choose_original_directory"),
                retry: t("local_transcriber.overwrite_recovery.retry"),
                working: t("local_transcriber.overwrite_recovery.working"),
                failedBefore: t("local_transcriber.overwrite_recovery.failed_before"),
                directions: {
                  finalize: t("local_transcriber.overwrite_recovery.direction.finalize"),
                  rollback: t("local_transcriber.overwrite_recovery.direction.rollback"),
                },
              }}
              onRecover={(recoveryId) => void recover(recoveryId)}
            />
          ) : stale || checking ? null : (
            <p className="py-6 text-center text-sm text-muted-foreground">{t("local_transcriber.overwrite_recovery.empty_title")}</p>
          )}
        </div>
      </ScrollableDialogContent>
    </ScrollableDialog>
  );
}

interface RecoveryListLabels {
  readonly itemTitle: (format: string) => string;
  readonly chooseDirectory: string;
  readonly retry: string;
  readonly working: string;
  readonly failedBefore: string;
  /** What finishing will do to the file. */
  readonly directions: Readonly<Record<"finalize" | "rollback", string>>;
}

export function LocalSubtitleOverwriteRecoveryList({ items, actionRecoveryId, locale, labels, onRecover, stale }: {
  readonly items: readonly LocalSubtitleOverwriteRecoveryItem[];
  readonly actionRecoveryId: string | null;
  readonly stale?: boolean;
  readonly locale: string;
  readonly labels: RecoveryListLabels;
  readonly onRecover: (recoveryId: string) => void;
}) {
  const dateFormatter = useMemo(() => new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }), [locale]);
  const formatCreatedAt = (createdAt: number) => {
    const date = new Date(createdAt);
    return Number.isNaN(date.getTime()) ? String(createdAt) : dateFormatter.format(date);
  };

  return (
    <ul className="min-w-0 max-w-full divide-y overflow-hidden rounded-smooth-lg border">
      {items.map((item) => {
        const working = actionRecoveryId === item.recoveryId;
        const actionLabel = working ? labels.working : item.requiresDirectorySelection ? labels.chooseDirectory : labels.retry;
        return (
          <li key={item.recoveryId} data-testid="overwrite-recovery-item" className="flex min-w-0 max-w-full items-center gap-3 p-3">
            <FileText aria-hidden className="mt-0.5 size-4 shrink-0 self-start text-muted-foreground" />
            <div className="min-w-0 flex-1 text-xs leading-5 text-muted-foreground">
              {/* The code is only for support: the app keeps no file name to show here. */}
              <p title={item.displayCode} className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                <span className="text-sm font-medium text-foreground">{labels.itemTitle(item.format)}</span>
                <span className="tabular-nums">{formatCreatedAt(item.createdAt)}</span>
              </p>
              <p className="break-words">{labels.directions[item.direction]}</p>
              {item.state === "retry_failed" ? <p className="break-words text-amber-700 dark:text-amber-400">{labels.failedBefore}</p> : null}
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="shrink-0"
              disabled={stale || Boolean(actionRecoveryId)}
              aria-label={`${actionLabel}, ${item.displayCode}`}
              onClick={() => onRecover(item.recoveryId)}
            >
              {working ? <Loader2 className="animate-spin" /> : item.requiresDirectorySelection ? <FolderOpen /> : <RefreshCw />}
              {actionLabel}
            </Button>
          </li>
        );
      })}
    </ul>
  );
}

export function RecoveryError({ code }: { code: string }) {
  const { t } = useTranslation("subtitle");
  let message: string;
  switch (code) {
    case "recovery_pending":
    case "output_write_failed":
      message = t(
        "local_transcriber.overwrite_recovery.error.recovery_pending",
      );
      break;
    case "directory_authorization_required":
    case "authorization_expired":
      message = t(
        "local_transcriber.overwrite_recovery.error.directory_authorization_required",
      );
      break;
    case "persistence_failed":
      message = t(
        "local_transcriber.overwrite_recovery.error.persistence_failed",
      );
      break;
    case "invalid_request":
    case "invalid_ipc_request":
      message = t(
        "local_transcriber.overwrite_recovery.error.invalid_request",
      );
      break;
    case "invalid_state":
    case "resource_busy":
      message = t(
        "local_transcriber.overwrite_recovery.error.invalid_state",
      );
      break;
    case "invalid_result":
    case "invalid_content":
      message = t(
        "local_transcriber.overwrite_recovery.error.invalid_result",
      );
      break;
    default:
      message = t("local_transcriber.overwrite_recovery.error.generic");
  }
  return (
    <Alert variant="destructive">
      <AlertCircle />
      <AlertDescription className="text-destructive">
        {message}
      </AlertDescription>
    </Alert>
  );
}

export function isOverwriteRecoveryCandidateEvent(
  envelope: LocalSubtitleTaskEventEnvelope,
): boolean {
  if (envelope.event.type !== "task-updated") return false;
  const task = envelope.event.task;
  return (
    task.error?.code === "output_write_failed" ||
    task.artifactResults.some(
      (artifact) =>
        artifact.status !== "committed" &&
        artifact.errorCode === "output_write_failed",
    )
  );
}
