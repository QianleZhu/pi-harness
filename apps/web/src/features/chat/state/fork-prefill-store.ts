import { create } from "zustand";
import type { ForkSessionPrefill } from "../api/session-api";

export interface PendingForkPrefill extends ForkSessionPrefill {
  sessionId: string;
}

interface ForkPrefillState {
  pending: PendingForkPrefill | null;
  clearPrefill: (sessionId?: string) => void;
  setPrefill: (sessionId: string, prefill: ForkSessionPrefill) => void;
}

export const useForkPrefillStore = create<ForkPrefillState>((set) => ({
  clearPrefill: (sessionId) =>
    set((state) => {
      if (sessionId !== undefined && state.pending?.sessionId !== sessionId) {
        return state;
      }
      return state.pending === null ? state : { pending: null };
    }),
  pending: null,
  setPrefill: (sessionId, prefill) =>
    set({
      pending: {
        ...prefill,
        sessionId,
      },
    }),
}));
