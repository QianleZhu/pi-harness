import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  DREAMING_SCRATCHPAD_NAME_PATTERN,
  type DreamingScratchpadStore,
} from "@pi-harness/memory";
import { ID_PATTERN } from "./dreaming-wiki.js";

// Session 子 Agent 专用的临时外置笔记目录；受限于 daemon 私有数据目录，退出时由 finally 彻底销毁。
export class FileDreamingScratchpadStore implements DreamingScratchpadStore {
  private readonly directory: string;
  private initialized = false;

  public constructor(
    root: string,
    workspaceId: string,
    scratchId: string,
    private readonly signal?: AbortSignal,
  ) {
    if (!ID_PATTERN.test(workspaceId) || !ID_PATTERN.test(scratchId))
      throw new Error("Invalid Dreaming scratchpad directory");
    this.directory = resolve(root, "dreaming", workspaceId, "scratch", scratchId);
  }

  private resolveNotePath(name: string): string {
    if (!DREAMING_SCRATCHPAD_NAME_PATTERN.test(name)) throw new Error("Invalid scratchpad filename");
    const target = resolve(this.directory, name);
    if (target !== join(this.directory, name)) throw new Error("Invalid scratchpad path");
    return target;
  }

  public async list(): Promise<string[]> {
    if (!this.initialized) return [];
    try {
      const entries = await readdir(this.directory);
      return entries.filter((name) => DREAMING_SCRATCHPAD_NAME_PATTERN.test(name)).sort();
    } catch (error: unknown) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
      throw error;
    }
  }

  public async read(name: string): Promise<string | null> {
    if (!this.initialized) return null;
    try {
      return await readFile(this.resolveNotePath(name), {
        encoding: "utf8",
        ...(this.signal ? { signal: this.signal } : {}),
      });
    } catch (error: unknown) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
      throw error;
    }
  }

  public async write(name: string, content: string): Promise<void> {
    if (!this.initialized) {
      await mkdir(this.directory, { mode: 0o700, recursive: true });
      this.initialized = true;
    }
    await writeFile(this.resolveNotePath(name), content, {
      encoding: "utf8",
      ...(this.signal ? { signal: this.signal } : {}),
    });
  }

  public async remove(name: string): Promise<boolean> {
    if (!this.initialized) return false;
    try {
      await rm(this.resolveNotePath(name));
      return true;
    } catch (error: unknown) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
      throw error;
    }
  }

  // 汇报主 Agent 前彻底销毁本子 Agent 的临时目录。
  public async cleanup(): Promise<void> {
    this.initialized = false;
    await rm(this.directory, { recursive: true, force: true });
  }
}
