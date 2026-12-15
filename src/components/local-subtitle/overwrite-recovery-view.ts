import { useMemo, useSyncExternalStore } from "react";
import { create } from "zustand";
import { getLocalSubtitleOverwriteRecoveryService } from "@/services/local-subtitle/localSubtitleOverwriteRecoveryService";

export const OVERWRITE_RECOVERY_TOAST_ID = "overwrite-recovery";

/** The dialog is opened from the toast and from the notification center, so its state is shared. */
export const useOverwriteRecoveryDialog = create<{ open: boolean; setOpen: (open: boolean) => void }>()((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}));

export function useOverwriteRecoveryState() {
  const service = useMemo(() => getLocalSubtitleOverwriteRecoveryService(), []);
  return { service, state: useSyncExternalStore(service.subscribe, service.getState, service.getState) };
}

/** How many replaced subtitle files wait for the user. A missing component or a failed query is not one of them. */
export function usePendingOverwriteRecoveryCount(): number {
  return useOverwriteRecoveryState().state.items.length;
}

/** The ones the user has not been told about yet, so each interrupted file is announced once per launch. */
export function unannouncedRecoveries(items: readonly { readonly recoveryId: string }[], announced: ReadonlySet<string>): string[] {
  return items.map((item) => item.recoveryId).filter((id) => !announced.has(id));
}
