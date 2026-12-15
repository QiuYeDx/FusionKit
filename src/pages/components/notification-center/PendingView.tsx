import { ChevronRight, TriangleAlert } from "lucide-react";
import { useTranslation } from "react-i18next";

/** What waits for the user, above everything else: it stays until it is done, and clearing the notices leaves it. */
export default function PendingView({ count, onOpen }: { count: number; onOpen: () => void }) {
  const { t } = useTranslation("subtitle");
  return (
    <div className="mx-2 mb-1.5">
      <button type="button" data-testid="notification-pending" onClick={onOpen}
        className="flex w-full min-w-0 items-center gap-2.5 rounded-smooth-lg bg-amber-500/10 px-3 py-2 text-left outline-none transition-colors hover:bg-amber-500/15 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
        <span aria-hidden className="flex h-[18px] shrink-0 items-center self-start text-amber-600 dark:text-amber-400"><TriangleAlert className="size-4" /></span>
        <span className="min-w-0 flex-1">
          <span className="block text-[13px] font-medium leading-[18px]">{t("local_transcriber.overwrite_recovery.notice_title", { count })}</span>
          <span className="mt-0.5 block text-[12px] leading-4 text-muted-foreground">{t("local_transcriber.overwrite_recovery.notice_description")}</span>
        </span>
        <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      </button>
    </div>
  );
}
