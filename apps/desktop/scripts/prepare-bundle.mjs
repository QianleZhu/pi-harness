import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

const desktopRoot = fileURLToPath(new URL("../", import.meta.url));
const workspaceRoot = fileURLToPath(new URL("../../../", import.meta.url));
const tauriRoot = join(desktopRoot, "src-tauri");
const daemonRoot = join(tauriRoot, "resources", "daemon");
const desktopOAuthPath = join(daemonRoot, "desktop-oauth.env");
const binariesRoot = join(tauriRoot, "binaries");
const targetTriple = execFileSync("rustc", ["--print", "host-tuple"], {
  encoding: "utf8",
}).trim();
const extension = process.platform === "win32" ? ".exe" : "";
const sidecarPath = join(binariesRoot, `pi-harness-node-${targetTriple}${extension}`);
const targetArchitecture = targetTriple.startsWith("aarch64")
  ? "arm64"
  : targetTriple.startsWith("x86_64")
    ? "x64"
    : targetTriple.startsWith("i686")
      ? "ia32"
      : null;

if (Number(process.versions.node.split(".")[0]) < 24) {
  throw new Error("PI Harness desktop packaging requires Node.js 24 or newer");
}
if (targetArchitecture !== process.arch) {
  throw new Error(
    `Node architecture ${process.arch} does not match the Rust target ${targetTriple}`,
  );
}

rmSync(daemonRoot, { force: true, recursive: true });
mkdirSync(daemonRoot, { recursive: true });
execFileSync(
  "pnpm",
  [
    "--config.node-linker=hoisted",
    "--filter",
    "@pi-harness/daemon",
    "deploy",
    daemonRoot,
    "--prod",
    "--legacy",
  ],
  { cwd: workspaceRoot, stdio: "inherit" },
);
const workspaceEnvironmentPath = join(workspaceRoot, ".env");
const workspaceEnvironment = existsSync(workspaceEnvironmentPath)
  ? parseEnv(readFileSync(workspaceEnvironmentPath, "utf8"))
  : {};
const githubClientId =
  process.env.PI_HARNESS_GITHUB_CLIENT_ID || workspaceEnvironment.PI_HARNESS_GITHUB_CLIENT_ID;
if (!githubClientId) {
  throw new Error("Desktop packaging requires PI_HARNESS_GITHUB_CLIENT_ID");
}
writeFileSync(desktopOAuthPath, `PI_HARNESS_GITHUB_CLIENT_ID=${JSON.stringify(githubClientId)}\n`, {
  mode: 0o600,
});

const agentDesktopBinDir = join(daemonRoot, "node_modules", "agent-desktop", "bin");
const agentDesktopBinaryName = `agent-desktop-${process.platform}-${process.arch}${extension}`;
const agentDesktopBinaryPath = join(agentDesktopBinDir, agentDesktopBinaryName);
const agentDesktopHelperNames =
  process.platform === "darwin"
    ? [`agent-desktop-macos-helper-darwin-${process.arch}`]
    : process.platform === "linux"
      ? [`agent-desktop-linux-clipboard-owner-linux-${process.arch}`]
      : [];

if (existsSync(agentDesktopBinDir)) {
  const retainedFiles = new Set([
    "agent-desktop",
    agentDesktopBinaryName,
    `${agentDesktopBinaryName}.sha256`,
    ...agentDesktopHelperNames.flatMap((name) => [name, `${name}.sha256`]),
  ]);
  for (const entry of readdirSync(agentDesktopBinDir)) {
    if (!retainedFiles.has(entry)) {
      rmSync(join(agentDesktopBinDir, entry), { force: true, recursive: true });
    }
  }
  if (process.platform === "linux") {
    const linuxHelperSource = join(
      agentDesktopBinDir,
      `agent-desktop-linux-clipboard-owner-linux-${process.arch}`,
    );
    const linuxHelperTarget = join(agentDesktopBinDir, "agent-desktop-linux-clipboard-owner");
    if (existsSync(linuxHelperSource)) {
      copyFileSync(linuxHelperSource, linuxHelperTarget);
      chmodSync(linuxHelperTarget, 0o755);
    }
  }
  if (process.platform !== "win32") {
    for (const file of [
      agentDesktopBinaryPath,
      ...agentDesktopHelperNames.map((name) => join(agentDesktopBinDir, name)),
    ]) {
      if (existsSync(file)) chmodSync(file, 0o755);
    }
  }
  if (process.platform === "darwin") {
    const signingIdentity = process.env.APPLE_SIGNING_IDENTITY;
    if (signingIdentity && signingIdentity !== "-") {
      for (const file of [
        agentDesktopBinaryPath,
        ...agentDesktopHelperNames.map((name) => join(agentDesktopBinDir, name)),
      ]) {
        if (!existsSync(file)) continue;
        execFileSync(
          "/usr/bin/codesign",
          ["--force", "--options", "runtime", "--timestamp", "--sign", signingIdentity, file],
          { stdio: "inherit" },
        );
      }
    }
  }
}

mkdirSync(binariesRoot, { recursive: true });
for (const file of readdirSync(binariesRoot)) {
  if (file.startsWith("pi-harness-node-") || file.startsWith("pi-computer-use-helper-")) {
    rmSync(join(binariesRoot, file));
  }
}
copyFileSync(process.execPath, sidecarPath);
if (process.platform !== "win32") {
  chmodSync(sidecarPath, 0o755);
}

for (const requiredPath of [
  join(daemonRoot, "src", "bootstrap.ts"),
  join(daemonRoot, "src", "workers", "dreaming-worker.ts"),
  desktopOAuthPath,
  join(daemonRoot, "node_modules", "tsx"),
  join(workspaceRoot, "apps", "web", "dist", "index.html"),
  agentDesktopBinaryPath,
  sidecarPath,
]) {
  if (!existsSync(requiredPath))
    throw new Error(`Desktop bundle input is missing: ${requiredPath}`);
}
