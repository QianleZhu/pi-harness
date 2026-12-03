import {
  ComputerUsePermission,
  type ComputerUsePermissions,
  queryAgentDesktopStatus,
  requestAgentDesktopPermissions,
} from "@pi-harness/computer-use";
import type { FileOpenService } from "./file-open-service.js";

export class ComputerUsePermissionService {
  private readonly controllers = new Map<ComputerUsePermission, AbortController>();

  public constructor(private readonly fileOpen: FileOpenService) {}

  public getPermissions(signal?: AbortSignal): Promise<ComputerUsePermissions> {
    return queryAgentDesktopStatus(signal);
  }

  public async requestPermission(
    permission: ComputerUsePermission,
    signal?: AbortSignal,
  ): Promise<ComputerUsePermissions> {
    this.controllers.get(permission)?.abort();
    const controller = new AbortController();
    this.controllers.set(permission, controller);
    const requestSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    try {
      return await requestAgentDesktopPermissions({ signal: requestSignal });
    } finally {
      if (this.controllers.get(permission) === controller) {
        this.controllers.delete(permission);
      }
    }
  }

  public async openPermissionSettings(
    permission: ComputerUsePermission,
    signal: AbortSignal,
  ): Promise<void> {
    if (process.platform !== "darwin") {
      throw new Error("当前系统不需要在系统设置中单独开启电脑操控权限");
    }
    const settingsUrl =
      permission === ComputerUsePermission.ACCESSIBILITY
        ? "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
        : "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture";
    await this.fileOpen.openSystem(settingsUrl, signal);
  }

  public close(): void {
    for (const controller of this.controllers.values()) controller.abort();
    this.controllers.clear();
  }
}
