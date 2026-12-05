import {
  OutputDetail,
  ReasoningSummary,
} from "@pi-harness/agent-runtime/model-response-preferences";
import { ThinkingLevel } from "@pi-harness/agent-runtime/thinking-level";
import { BusySubmitBehavior } from "@pi-harness/agent-runtime/user-input";
import {
  ComputerUsePermission,
  ComputerUsePermissionState,
  ComputerUsePlatform,
} from "@pi-harness/computer-use/contract";
import { ApprovalPolicy } from "@pi-harness/policy/approval-policy";
import { SandboxProfile } from "@pi-harness/policy/sandbox-profile";
import { type Static, Type } from "typebox";
import { Value } from "typebox/value";
import { apiRequest } from "../../../api/request";
import { FileOpenMode } from "../../../shared/constants/file-open";

const ApprovalPolicySchema = Type.Union([
  Type.Literal(ApprovalPolicy.REQUEST_APPROVAL),
  Type.Literal(ApprovalPolicy.AUTO_APPROVE),
  Type.Literal(ApprovalPolicy.FULL_ACCESS),
]);

const DreamingModelSettingSchema = Type.Object({
  modelId: Type.String({ minLength: 1 }),
  providerId: Type.String({ minLength: 1 }),
});

const DefaultModelSettingSchema = Type.Object({
  modelId: Type.String({ minLength: 1 }),
  providerId: Type.String({ minLength: 1 }),
  thinkingLevel: Type.Union([
    Type.Literal(ThinkingLevel.OFF),
    Type.Literal(ThinkingLevel.MINIMAL),
    Type.Literal(ThinkingLevel.LOW),
    Type.Literal(ThinkingLevel.MEDIUM),
    Type.Literal(ThinkingLevel.HIGH),
    Type.Literal(ThinkingLevel.XHIGH),
    Type.Literal(ThinkingLevel.MAX),
  ]),
});

const OutputDetailSchema = Type.Union([
  Type.Literal(OutputDetail.MODEL_DEFAULT),
  Type.Literal(OutputDetail.LOW),
  Type.Literal(OutputDetail.MEDIUM),
  Type.Literal(OutputDetail.HIGH),
]);

const ReasoningSummarySchema = Type.Union([
  Type.Literal(ReasoningSummary.AUTO),
  Type.Literal(ReasoningSummary.CONCISE),
  Type.Literal(ReasoningSummary.DETAILED),
]);

const SandboxAllowedDomainsSchema = Type.Array(
  Type.String({
    maxLength: 260,
    minLength: 1,
  }),
  { maxItems: 100, uniqueItems: true },
);

const SandboxProfileSchema = Type.Union([
  Type.Literal(SandboxProfile.READ_ONLY),
  Type.Literal(SandboxProfile.WORKSPACE_WRITE),
]);

export { ComputerUsePermission, ComputerUsePermissionState, ComputerUsePlatform };

const ComputerUsePermissionStateSchema = Type.Union([
  Type.Literal(ComputerUsePermissionState.GRANTED),
  Type.Literal(ComputerUsePermissionState.DENIED),
  Type.Literal(ComputerUsePermissionState.NOT_REQUIRED),
  Type.Literal(ComputerUsePermissionState.UNKNOWN),
]);

const ComputerUsePermissionDetailSchema = Type.Object({
  message: Type.Optional(Type.String({ maxLength: 2_000 })),
  state: ComputerUsePermissionStateSchema,
  suggestion: Type.Optional(Type.String({ maxLength: 2_000 })),
});

const ComputerUsePermissionsSchema = Type.Object({
  accessibility: ComputerUsePermissionDetailSchema,
  automation: ComputerUsePermissionDetailSchema,
  platform: Type.Union([
    Type.Literal(ComputerUsePlatform.MACOS),
    Type.Literal(ComputerUsePlatform.WINDOWS),
    Type.Literal(ComputerUsePlatform.LINUX),
    Type.Literal(ComputerUsePlatform.UNSUPPORTED),
  ]),
  screenRecording: ComputerUsePermissionDetailSchema,
  stateRootPrivacyMessage: Type.Optional(Type.String({ maxLength: 2_000 })),
  stateRootPrivacyOk: Type.Boolean(),
  supported: Type.Boolean(),
  supportedSurfaces: Type.Array(Type.String({ maxLength: 100 }), { maxItems: 100 }),
  version: Type.Union([Type.String({ maxLength: 100 }), Type.Null()]),
});

const AppSettingsSchema = Type.Object({
  approvalPolicy: ApprovalPolicySchema,
  busySubmitBehavior: Type.Union([
    Type.Literal(BusySubmitBehavior.QUEUE),
    Type.Literal(BusySubmitBehavior.STEER),
  ]),
  computerUseAllowedApps: Type.Array(
    Type.Object({
      appId: Type.String({ maxLength: 200, minLength: 1 }),
      name: Type.String({ maxLength: 200, minLength: 1 }),
    }),
    { maxItems: 1_000 },
  ),
  defaultModel: Type.Union([DefaultModelSettingSchema, Type.Null()]),
  dreamingModel: Type.Union([DreamingModelSettingSchema, Type.Null()]),
  fileOpenApplication: Type.Union([
    Type.Object({
      iconDataUrl: Type.Union([
        Type.String({ maxLength: 400_000, pattern: "^data:image/png;base64," }),
        Type.Null(),
      ]),
      name: Type.String({ maxLength: 200, minLength: 1 }),
    }),
    Type.Null(),
  ]),
  fileOpenMode: Type.Union([Type.Literal(FileOpenMode.ALWAYS), Type.Literal(FileOpenMode.ASK)]),
  isSubAgentEnabled: Type.Boolean(),
  outputDetail: OutputDetailSchema,
  reasoningSummary: ReasoningSummarySchema,
  sandboxAllowedDomains: SandboxAllowedDomainsSchema,
  sandboxDeniedDomains: SandboxAllowedDomainsSchema,
  sandboxProfile: SandboxProfileSchema,
  schedulerModel: Type.Union([DefaultModelSettingSchema, Type.Null()]),
  taskCenterMaxConcurrentTasks: Type.Integer({ maximum: 12, minimum: 1 }),
});

const UpdateAppSettingsSchema = Type.Object({
  approvalPolicy: Type.Optional(ApprovalPolicySchema),
  busySubmitBehavior: Type.Optional(
    Type.Union([Type.Literal(BusySubmitBehavior.QUEUE), Type.Literal(BusySubmitBehavior.STEER)]),
  ),
  defaultModel: Type.Optional(DefaultModelSettingSchema),
  dreamingModel: Type.Optional(Type.Union([DreamingModelSettingSchema, Type.Null()])),
  isSubAgentEnabled: Type.Optional(Type.Boolean()),
  fileOpenMode: Type.Optional(
    Type.Union([Type.Literal(FileOpenMode.ALWAYS), Type.Literal(FileOpenMode.ASK)]),
  ),
  outputDetail: Type.Optional(OutputDetailSchema),
  reasoningSummary: Type.Optional(ReasoningSummarySchema),
  sandboxAllowedDomains: Type.Optional(SandboxAllowedDomainsSchema),
  sandboxDeniedDomains: Type.Optional(SandboxAllowedDomainsSchema),
  sandboxProfile: Type.Optional(SandboxProfileSchema),
  schedulerModel: Type.Optional(Type.Union([DefaultModelSettingSchema, Type.Null()])),
  taskCenterMaxConcurrentTasks: Type.Optional(Type.Integer({ maximum: 12, minimum: 1 })),
});

export type AppSettings = Static<typeof AppSettingsSchema>;
export type ComputerUsePermissions = Static<typeof ComputerUsePermissionsSchema>;
export type UpdateAppSettings = Static<typeof UpdateAppSettingsSchema>;

async function readAppSettings(response: Response): Promise<AppSettings> {
  const body = (await response.json()) as unknown;
  if (!Value.Check(AppSettingsSchema, body)) {
    throw new Error("daemon 返回了无效的应用设置");
  }
  return body;
}

export async function getAppSettings(signal?: AbortSignal): Promise<AppSettings> {
  return readAppSettings(await apiRequest("/api/settings", signal ? { signal } : undefined));
}

export async function updateAppSettings(settings: UpdateAppSettings): Promise<AppSettings> {
  return readAppSettings(
    await apiRequest("/api/settings", {
      body: JSON.stringify(settings),
      method: "PATCH",
    }),
  );
}

export async function selectDefaultFileOpenApplication(): Promise<AppSettings | null> {
  const response = await apiRequest("/api/settings/file-open-application", { method: "POST" });
  return response.status === 204 ? null : readAppSettings(response);
}

export async function revokeComputerUseAllowedApp(appId: string): Promise<void> {
  await apiRequest(`/api/settings/computer-use/allowed-apps/${encodeURIComponent(appId)}`, {
    method: "DELETE",
  });
}

export function getComputerUseAppIconUrl(appId: string): string {
  return `/api/settings/computer-use/allowed-apps/${encodeURIComponent(appId)}/icon`;
}

async function readComputerUsePermissions(response: Response): Promise<ComputerUsePermissions> {
  const body = (await response.json()) as unknown;
  if (!Value.Check(ComputerUsePermissionsSchema, body)) {
    throw new Error("daemon 返回了无效的电脑操控权限状态");
  }
  return body;
}

export async function getComputerUsePermissions(
  signal?: AbortSignal,
): Promise<ComputerUsePermissions> {
  return readComputerUsePermissions(
    await apiRequest("/api/settings/computer-use/permissions", signal ? { signal } : undefined),
  );
}

export async function requestComputerUsePermission(
  permission: ComputerUsePermission,
): Promise<ComputerUsePermissions> {
  return readComputerUsePermissions(
    await apiRequest(`/api/settings/computer-use/permissions/${permission}`, { method: "POST" }),
  );
}

export async function openComputerUsePermissionSettings(
  permission: ComputerUsePermission,
): Promise<void> {
  await apiRequest(`/api/settings/computer-use/permissions/${permission}/settings`, {
    method: "POST",
  });
}
