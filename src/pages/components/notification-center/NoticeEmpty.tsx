import type { LucideIcon } from "lucide-react";

/** A quiet empty state shared by both views: a soft icon tile, one line of what's missing, one line of what to expect. */
export default function NoticeEmpty({ icon: Icon, title, hint, testId }: { icon: LucideIcon; title: string; hint: string; testId?: string }) {
  return (
    <div className="flex flex-col items-center px-8 pb-7 pt-8 text-center" data-testid={testId}>
      <span className="flex size-10 items-center justify-center rounded-full border bg-muted/50 text-muted-foreground">
        <Icon className="size-[18px]" strokeWidth={1.75} />
      </span>
      <div className="mt-3 text-[13px] font-medium leading-5">{title}</div>
      <div className="mt-0.5 max-w-[240px] text-[12px] leading-[18px] text-muted-foreground">{hint}</div>
    </div>
  );
}
