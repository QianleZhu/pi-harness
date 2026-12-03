export const ComputerUsePermission = {
  ACCESSIBILITY: "accessibility",
  SCREEN_RECORDING: "screen_recording",
} as const;

export type ComputerUsePermission =
  (typeof ComputerUsePermission)[keyof typeof ComputerUsePermission];

export const ComputerUsePermissionState = {
  DENIED: "denied",
  GRANTED: "granted",
  NOT_REQUIRED: "not_required",
  UNKNOWN: "unknown",
} as const;

export type ComputerUsePermissionState =
  (typeof ComputerUsePermissionState)[keyof typeof ComputerUsePermissionState];

export const ComputerUsePlatform = {
  LINUX: "linux",
  MACOS: "macos",
  UNSUPPORTED: "unsupported",
  WINDOWS: "windows",
} as const;

export type ComputerUsePlatform = (typeof ComputerUsePlatform)[keyof typeof ComputerUsePlatform];

export interface ComputerUsePermissionDetail {
  message?: string;
  state: ComputerUsePermissionState;
  suggestion?: string;
}

export interface ComputerUsePermissions {
  accessibility: ComputerUsePermissionDetail;
  automation: ComputerUsePermissionDetail;
  platform: ComputerUsePlatform;
  screenRecording: ComputerUsePermissionDetail;
  stateRootPrivacyMessage?: string;
  stateRootPrivacyOk: boolean;
  supported: boolean;
  supportedSurfaces: string[];
  version: string | null;
}

export interface ComputerUseAllowedApp {
  appId: string;
  name: string;
}
