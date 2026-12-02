import { toast } from "@heroui/react";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useCallback, useRef, useState } from "react";
import { type ForkSessionRequestInput, forkSession, type Session } from "../api/session-api";
import { sessionQueryKeys } from "../api/session-queries";
import { ChatPageView } from "../constants/chat-page-view";
import { useChatPageViewStore } from "../state/chat-page-view-store";
import { useForkPrefillStore } from "../state/fork-prefill-store";

export interface UseForkSessionResult {
  fork: (input?: ForkSessionRequestInput) => Promise<void>;
  isForking: boolean;
}

export function useForkSession(sessionId: string): UseForkSessionResult {
  const router = useRouter();
  const queryClient = useQueryClient();
  const setActiveView = useChatPageViewStore((state) => state.setActiveView);
  const setPrefill = useForkPrefillStore((state) => state.setPrefill);
  const [isForking, setIsForking] = useState(false);
  const isForkingRef = useRef(false);

  const fork = useCallback(
    async (input: ForkSessionRequestInput = {}) => {
      if (!sessionId || isForkingRef.current) return;
      isForkingRef.current = true;
      setIsForking(true);
      const originPathname = router.state.location.pathname;

      try {
        const result = await forkSession(sessionId, input);
        queryClient.setQueryData<readonly Session[]>(sessionQueryKeys.list(), (sessions) => {
          const filtered = (sessions ?? []).filter((item) => item.id !== result.session.id);
          return [result.session, ...filtered];
        });
        void queryClient.invalidateQueries({ queryKey: sessionQueryKeys.list() });

        if (result.prefill) {
          setPrefill(result.session.id, result.prefill);
        }

        // 若异步请求期间用户已切离源会话，不强行劫持跳转。
        if (router.state.location.pathname === originPathname) {
          setActiveView(ChatPageView.CONVERSATION);
          await router.navigate({
            params: { chatId: result.session.id },
            to: "/$chatId",
          });
        } else {
          toast.success("已创建分叉会话，可在侧栏打开");
        }
      } catch (error: unknown) {
        toast.danger(error instanceof Error ? error.message : "创建分叉会话失败");
      } finally {
        isForkingRef.current = false;
        setIsForking(false);
      }
    },
    [queryClient, router, sessionId, setActiveView, setPrefill],
  );

  return { fork, isForking };
}
