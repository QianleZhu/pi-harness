"use client";

import { TextShimmer } from "@agile-avocation/ui-pro";
import { LayoutCells } from "@gravity-ui/icons";
import { Button, Card } from "@heroui/react";
import {
  type GenerativeUiNode,
  GenerativeUiNodeType,
  type GenerativeUiStateMap,
  type GenerativeUiStateValue,
} from "@pi-harness/agent-runtime/generative-ui";
import {
  Component,
  type ErrorInfo,
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  GenerativeUiNodeRenderer,
  type GenerativeUiRenderContext,
} from "./generative-ui-node-renderer";

interface GenerativeUiErrorBoundaryProps {
  children: ReactNode;
  resetKey: unknown;
}

interface GenerativeUiErrorBoundaryState {
  errorMessage: string | null;
}

class GenerativeUiErrorBoundary extends Component<
  GenerativeUiErrorBoundaryProps,
  GenerativeUiErrorBoundaryState
> {
  public override state: GenerativeUiErrorBoundaryState = { errorMessage: null };

  public static getDerivedStateFromError(error: unknown): GenerativeUiErrorBoundaryState {
    return {
      errorMessage: error instanceof Error ? error.message : "交互组件渲染异常",
    };
  }

  public override componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error("[GenerativeUI] 组件渲染异常:", error, info.componentStack);
  }

  public override componentDidUpdate(prevProps: GenerativeUiErrorBoundaryProps): void {
    if (prevProps.resetKey !== this.props.resetKey && this.state.errorMessage !== null) {
      this.setState({ errorMessage: null });
    }
  }

  public override render(): ReactNode {
    if (this.state.errorMessage !== null) {
      return (
        <div
          className="flex flex-col gap-2 rounded-xl bg-surface p-3.5 text-xs text-muted"
          role="alert"
        >
          <p className="font-medium text-danger">交互视图渲染失败</p>
          <p className="break-words">{this.state.errorMessage}</p>
          <div>
            <Button
              size="sm"
              variant="secondary"
              onPress={() => this.setState({ errorMessage: null })}
            >
              重试渲染
            </Button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export interface GenerativeUiSurfaceProps {
  description?: string;
  initialState?: GenerativeUiStateMap;
  isStreaming?: boolean;
  onSendPrompt?: (prompt: string) => Promise<void>;
  root?: GenerativeUiNode;
  title?: string;
}

export const GenerativeUiSurface = memo(function GenerativeUiSurface({
  description,
  initialState,
  isStreaming = false,
  onSendPrompt,
  root,
  title,
}: GenerativeUiSurfaceProps) {
  const [state, setState] = useState<GenerativeUiStateMap>(() => ({ ...initialState }));
  const dirtyKeysRef = useRef<Set<string>>(new Set());

  // 流式阶段 initialState 可能逐步补全：只合并用户尚未手动改动过的字段。
  useEffect(() => {
    if (!initialState) return;
    setState((current) => {
      let changed = false;
      const next: GenerativeUiStateMap = { ...current };
      for (const [key, value] of Object.entries(initialState)) {
        if (dirtyKeysRef.current.has(key)) continue;
        if (next[key] !== value) {
          next[key] = value;
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, [initialState]);

  const handleStateChange = useCallback((fieldKey: string, value: GenerativeUiStateValue) => {
    dirtyKeysRef.current.add(fieldKey);
    setState((current) =>
      current[fieldKey] === value ? current : { ...current, [fieldKey]: value },
    );
  }, []);

  const hasOuterHeader = Boolean(title || description || isStreaming);
  const canRenderRootCardDirectly = root?.type === GenerativeUiNodeType.CARD && !hasOuterHeader;

  const renderContext = useMemo<GenerativeUiRenderContext>(
    () => ({
      isInsideSurface: !canRenderRootCardDirectly,
      isStreaming,
      ...(onSendPrompt ? { onSendPrompt } : {}),
      onStateChange: handleStateChange,
      state,
    }),
    [canRenderRootCardDirectly, handleStateChange, isStreaming, onSendPrompt, state],
  );

  if (canRenderRootCardDirectly && root) {
    return (
      <GenerativeUiErrorBoundary resetKey={root}>
        <GenerativeUiNodeRenderer context={renderContext} node={root} />
      </GenerativeUiErrorBoundary>
    );
  }

  return (
    <Card className="w-full gap-0 overflow-hidden p-0" variant="secondary">
      {hasOuterHeader ? (
        <Card.Header className="flex-row items-center gap-2 px-4 py-3">
          <LayoutCells aria-hidden className="size-4 shrink-0 text-accent" />
          <div className="min-w-0 flex-1">
            <Card.Title className="truncate text-sm font-medium">{title ?? "交互视图"}</Card.Title>
            {description ? (
              <Card.Description className="line-clamp-2 text-xs">{description}</Card.Description>
            ) : null}
          </div>
          {isStreaming ? (
            <TextShimmer className="ml-auto shrink-0 text-xs leading-none">
              正在构建界面
            </TextShimmer>
          ) : null}
        </Card.Header>
      ) : null}
      <Card.Content className={hasOuterHeader ? "px-4 pb-4" : "p-4"}>
        {root ? (
          <GenerativeUiErrorBoundary resetKey={root}>
            <GenerativeUiNodeRenderer context={renderContext} node={root} />
          </GenerativeUiErrorBoundary>
        ) : isStreaming ? (
          <div className="flex min-h-16 items-center text-xs text-muted">
            <TextShimmer>正在组装组件…</TextShimmer>
          </div>
        ) : (
          <p className="text-xs text-muted">组件结构无效，无法渲染该交互视图。</p>
        )}
      </Card.Content>
    </Card>
  );
});
