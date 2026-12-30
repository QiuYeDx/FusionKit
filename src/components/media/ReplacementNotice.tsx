import { useTranslation } from "react-i18next";
import { replaceWarningKey, type MediaConfirmation } from "@/services/media-converter/agent-labels";

/** The exact list stays inspectable even for a large batch with identical basenames. */
export function ReplacementNotice({ media, preview = 5 }: { media: MediaConfirmation; preview?: number }) {
  const { t } = useTranslation();
  const { replaces, replacementPaths } = media;
  if (!replaces.length) return null;
  return <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
    <p>{t(replaceWarningKey(), { count: replaces.length })} {replaces.slice(0, preview).join(", ")}{replaces.length > preview && " …"}</p>
    <details className="min-w-0" data-testid="agent-replacement-details">
      <summary className="w-fit max-w-full cursor-pointer font-medium underline-offset-2 hover:underline">
        {t("media:agent.review_targets", { count: replaces.length })}
      </summary>
      <ol className="mt-1 max-h-40 list-decimal space-y-1 overflow-y-auto overscroll-contain pl-5 text-xs leading-5"
        data-testid="agent-replacement-paths" tabIndex={0}>
        {(replacementPaths ?? replaces).map((name, index) => <li key={index} className="select-text"><bdi>{name}</bdi></li>)}
      </ol>
      <p className="mt-1 text-xs leading-5">{t("media:agent.changed_target")}</p>
    </details>
  </div>;
}
