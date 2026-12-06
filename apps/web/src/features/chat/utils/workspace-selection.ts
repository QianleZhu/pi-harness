import type { ChatWorkspace } from "../data/chat";

export function resolveDefaultWorkspace(
  workspaces: readonly ChatWorkspace[],
): ChatWorkspace | undefined {
  return workspaces.find((workspace) => workspace.isDefault) ?? workspaces[0];
}

export function resolveSelectedWorkspace(
  workspaces: readonly ChatWorkspace[],
  selectedWorkspaceId: string | null,
): ChatWorkspace | undefined {
  if (selectedWorkspaceId !== null) {
    const matched = workspaces.find((workspace) => workspace.id === selectedWorkspaceId);
    if (matched) return matched;
  }
  return resolveDefaultWorkspace(workspaces);
}
