import { ComputerUsePermissionState, ComputerUsePlatform } from "@pi-harness/computer-use";
import { type Static, Type } from "typebox";
import {
  ApprovalPolicyDtoSchema,
  BusySubmitBehaviorDtoSchema,
  DefaultModelSettingDtoSchema,
  DreamingModelSettingDtoSchema,
  FileOpenModeDtoSchema,
  OutputDetailDtoSchema,
  ReasoningSummaryDtoSchema,
  SandboxAllowedDomainsDtoSchema,
  SandboxProfileDtoSchema,
  TaskCenterMaxConcurrentSessionsDtoSchema,
} from "../dto/app-settings-dto.js";

export const FileOpenApplicationVoSchema = Type.Object({
  iconDataUrl: Type.Union([
    Type.String({ maxLength: 400_000, pattern: "^data:image/png;base64," }),
    Type.Null(),
  ]),
  name: Type.String({ maxLength: 200, minLength: 1 }),
});

export const ComputerUseAllowedAppVoSchema = Type.Object({
  appId: Type.String({ maxLength: 200, minLength: 1 }),
  name: Type.String({ maxLength: 200, minLength: 1 }),
});

const ComputerUsePermissionStateVoSchema = Type.Union([
  Type.Literal(ComputerUsePermissionState.GRANTED),
  Type.Literal(ComputerUsePermissionState.DENIED),
  Type.Literal(ComputerUsePermissionState.NOT_REQUIRED),
  Type.Literal(ComputerUsePermissionState.UNKNOWN),
]);

const ComputerUsePermissionDetailVoSchema = Type.Object({
  message: Type.Optional(Type.String({ maxLength: 2_000 })),
  state: ComputerUsePermissionStateVoSchema,
  suggestion: Type.Optional(Type.String({ maxLength: 2_000 })),
});

export const ComputerUsePermissionsVoSchema = Type.Object({
  accessibility: ComputerUsePermissionDetailVoSchema,
  automation: ComputerUsePermissionDetailVoSchema,
  platform: Type.Union([
    Type.Literal(ComputerUsePlatform.MACOS),
    Type.Literal(ComputerUsePlatform.WINDOWS),
    Type.Literal(ComputerUsePlatform.LINUX),
    Type.Literal(ComputerUsePlatform.UNSUPPORTED),
  ]),
  screenRecording: ComputerUsePermissionDetailVoSchema,
  stateRootPrivacyMessage: Type.Optional(Type.String({ maxLength: 2_000 })),
  stateRootPrivacyOk: Type.Boolean(),
  supported: Type.Boolean(),
  supportedSurfaces: Type.Array(Type.String({ maxLength: 100 }), { maxItems: 100 }),
  version: Type.Union([Type.String({ maxLength: 100 }), Type.Null()]),
});

export const AppSettingsVoSchema = Type.Object({
  approvalPolicy: ApprovalPolicyDtoSchema,
  busySubmitBehavior: BusySubmitBehaviorDtoSchema,
  computerUseAllowedApps: Type.Array(ComputerUseAllowedAppVoSchema, { maxItems: 1_000 }),
  defaultModel: Type.Union([DefaultModelSettingDtoSchema, Type.Null()]),
  dreamingModel: Type.Union([DreamingModelSettingDtoSchema, Type.Null()]),
  fileOpenApplication: Type.Union([FileOpenApplicationVoSchema, Type.Null()]),
  fileOpenMode: FileOpenModeDtoSchema,
  isSubAgentEnabled: Type.Boolean(),
  isTaskCenterHumanExtraSlotEnabled: Type.Boolean(),
  outputDetail: OutputDetailDtoSchema,
  reasoningSummary: ReasoningSummaryDtoSchema,
  sandboxAllowedDomains: SandboxAllowedDomainsDtoSchema,
  sandboxDeniedDomains: SandboxAllowedDomainsDtoSchema,
  sandboxProfile: SandboxProfileDtoSchema,
  schedulerModel: Type.Union([DefaultModelSettingDtoSchema, Type.Null()]),
  taskCenterMaxConcurrentSessions: TaskCenterMaxConcurrentSessionsDtoSchema,
});

export type AppSettingsVo = Static<typeof AppSettingsVoSchema>;
