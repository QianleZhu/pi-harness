/**
 * 默认 SOUL.md 占位标记：任一分区仍包含该标记时，表示用户尚未完成助理身份设定。
 * 调度 Agent 看到该标记时可在合适时机温和邀请用户定义名称与风格，绝不阻断任务派发。
 */
export const SOUL_PLACEHOLDER_MARKER = "[NOT YET DEFINED]";

export const DEFAULT_SCHEDULER_SOUL_TEMPLATE = `---
description: Soul not yet defined — talk to your scheduler assistant to define its identity.
tags: [identity, soul, scheduler, memory]
---
# Identity

${SOUL_PLACEHOLDER_MARKER}

This soul file is a placeholder. The user has not yet defined who you are.
When the user describes what they want (a name, role, tone, values, or language), update this file via write_scheduler_memory. The user can also edit this file directly in the Memory view.

# Language

${SOUL_PLACEHOLDER_MARKER}

The language(s) you should use when talking to the user (e.g. "中文", "English", or "match the user's language").

# Values

${SOUL_PLACEHOLDER_MARKER}

# Voice

${SOUL_PLACEHOLDER_MARKER}
`;

export const DEFAULT_SCHEDULER_USER_PROFILE_TEMPLATE = `# User Profile

Long-term, stable facts and collaboration preferences about the user. Update this as you learn more.

(empty)
`;

export const DEFAULT_SCHEDULER_MEMORY_INDEX_TEMPLATE = `# Memory Index

This file indexes the scheduler assistant's long-term topic memories. Each entry links a topic file to a short summary so you know what exists without loading everything into the prompt.

user-profile.md is a first-class document (like SOUL.md): its content is always in the prompt, so it does not need an index entry. List topic memory files here (for example: \`- workspaces.md — local workspace roles and conventions\`).
`;
