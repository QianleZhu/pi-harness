import type {
  OutputDetail,
  ReasoningSummary,
} from "@pi-harness/agent-runtime/model-response-preferences";
import type { BusySubmitBehavior } from "@pi-harness/agent-runtime/user-input";
import {
  type ApprovalPolicyValue,
  readSandboxPolicy,
  type SandboxProfileValue,
  writeSandboxPolicy,
} from "@pi-harness/policy";
import type { UpdateAppSettingsDto } from "../dto/app-settings-dto.js";
import type { FileOpenMode } from "../schemas/file-open.js";
import type {
  AppSettingRepository,
  ComputerUseAllowedApp,
  DefaultModelSetting,
  FileOpenApplicationSetting,
} from "../storage/database.js";
import type { SqliteDreamingRepository } from "../storage/dreaming-repository.js";
import { readMacApplicationIconByBundleId } from "../utils/mac-application-icon.js";
import { ProviderErrorCode, ProviderServiceError } from "./provider-service.js";

export interface AppSettings {
  approvalPolicy: ApprovalPolicyValue;
  busySubmitBehavior: BusySubmitBehavior;
  computerUseAllowedApps: ComputerUseAllowedApp[];
  defaultModel: DefaultModelSetting | null;
  dreamingModel: { providerId: string; modelId: string } | null;
  fileOpenApplication: Omit<FileOpenApplicationSetting, "path"> | null;
  fileOpenMode: FileOpenMode;
  isSubAgentEnabled: boolean;
  outputDetail: OutputDetail;
  reasoningSummary: ReasoningSummary;
  sandboxAllowedDomains: string[];
  sandboxDeniedDomains: string[];
  sandboxProfile: SandboxProfileValue;
  schedulerModel: DefaultModelSetting | null;
  taskCenterMaxConcurrentTasks: number;
}

export class AppSettingsService {
  private onConcurrencySettingsChanged: (() => void) | null = null;

  public constructor(
    private readonly settings: AppSettingRepository,
    private readonly globalRoot: string,
    private readonly dreaming: SqliteDreamingRepository,
    private readonly onExecutionPolicyChanged: () => Promise<void>,
    private readonly isDreamingActive: () => boolean = () => false,
  ) {}

  public setConcurrencySettingsObserver(observer: () => void): void {
    this.onConcurrencySettingsChanged = observer;
  }

  public async get(): Promise<AppSettings> {
    const fileOpenApplication = this.settings.getFileOpenApplication();
    const sandboxPolicy = await readSandboxPolicy(this.globalRoot);
    return {
      approvalPolicy: this.settings.getApprovalPolicy(),
      busySubmitBehavior: this.settings.getBusySubmitBehavior(),
      computerUseAllowedApps: this.settings.getComputerUseAllowedApps(),
      defaultModel: this.settings.getDefaultModel(),
      dreamingModel: this.dreaming.getModel(),
      fileOpenApplication: fileOpenApplication
        ? { iconDataUrl: fileOpenApplication.iconDataUrl, name: fileOpenApplication.name }
        : null,
      fileOpenMode: this.settings.getFileOpenMode(),
      isSubAgentEnabled: this.settings.isSubAgentEnabled(),
      outputDetail: this.settings.getOutputDetail(),
      reasoningSummary: this.settings.getReasoningSummary(),
      sandboxAllowedDomains: sandboxPolicy.network.allowedDomains,
      sandboxDeniedDomains: sandboxPolicy.network.deniedDomains,
      sandboxProfile: sandboxPolicy.profile,
      schedulerModel: this.settings.getSchedulerModel(),
      taskCenterMaxConcurrentTasks: this.settings.getTaskCenterMaxConcurrentTasks(),
    };
  }

  public async update(input: UpdateAppSettingsDto): Promise<AppSettings> {
    // 先检查整次更新，避免模型被拒绝时其他设置已写入。
    if (input.dreamingModel !== undefined && this.isDreamingActive()) {
      throw new ProviderServiceError(
        ProviderErrorCode.IN_USE,
        "Dreaming 正在执行，请等待完成后再修改 Dreaming 模型",
      );
    }
    const updatedAt = Date.now();
    if (input.dreamingModel !== undefined) {
      this.dreaming.setModel(input.dreamingModel, updatedAt);
    }
    if (input.approvalPolicy !== undefined) {
      const changed = input.approvalPolicy !== this.settings.getApprovalPolicy();
      this.settings.setApprovalPolicy(input.approvalPolicy, updatedAt);
      if (changed) await this.onExecutionPolicyChanged();
    }
    if (input.busySubmitBehavior !== undefined) {
      this.settings.setBusySubmitBehavior(input.busySubmitBehavior, updatedAt);
    }
    if (input.isSubAgentEnabled !== undefined) {
      this.settings.setSubAgentEnabled(input.isSubAgentEnabled, updatedAt);
    }
    if (input.taskCenterMaxConcurrentTasks !== undefined) {
      const changed =
        input.taskCenterMaxConcurrentTasks !== this.settings.getTaskCenterMaxConcurrentTasks();
      this.settings.setTaskCenterMaxConcurrentTasks(input.taskCenterMaxConcurrentTasks, updatedAt);
      if (changed) {
        this.onConcurrencySettingsChanged?.();
      }
    }
    if (input.defaultModel !== undefined) {
      this.settings.setDefaultModel(input.defaultModel, updatedAt);
    }
    if (input.schedulerModel !== undefined) {
      this.settings.setSchedulerModel(input.schedulerModel, updatedAt);
    }
    if (input.fileOpenMode !== undefined) {
      this.settings.setFileOpenMode(input.fileOpenMode, updatedAt);
    }
    if (input.outputDetail !== undefined) {
      this.settings.setOutputDetail(input.outputDetail, updatedAt);
    }
    if (input.reasoningSummary !== undefined) {
      this.settings.setReasoningSummary(input.reasoningSummary, updatedAt);
    }
    if (
      input.sandboxAllowedDomains !== undefined ||
      input.sandboxDeniedDomains !== undefined ||
      input.sandboxProfile !== undefined
    ) {
      const current = await readSandboxPolicy(this.globalRoot);
      await writeSandboxPolicy(this.globalRoot, {
        network: {
          allowedDomains: input.sandboxAllowedDomains ?? current.network.allowedDomains,
          deniedDomains: input.sandboxDeniedDomains ?? current.network.deniedDomains,
        },
        profile: input.sandboxProfile ?? current.profile,
      });
      await this.onExecutionPolicyChanged();
    }
    return this.get();
  }

  public revokeComputerUseApp(appId: string): void {
    this.settings.revokeComputerUseApp(appId);
  }

  public getComputerUseAppIcon(appId: string, signal: AbortSignal): Promise<Buffer | null> {
    if (!this.settings.isComputerUseAppAllowed(appId)) return Promise.resolve(null);
    return /^[A-Za-z0-9][A-Za-z0-9-]*(?:\.[A-Za-z0-9][A-Za-z0-9-]*)+$/.test(appId)
      ? readMacApplicationIconByBundleId(appId, signal)
      : Promise.resolve(null);
  }
}
