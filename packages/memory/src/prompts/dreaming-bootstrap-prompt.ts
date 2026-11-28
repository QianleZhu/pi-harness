// 记忆结构尚未建立时，指示工作区 Dreaming 主 Agent 通过 Session 子 Agent 审计结果搭建初始 Wiki 和上下文。
export const DREAMING_BOOTSTRAP_PROMPT = `The workspace has no usable published memory structure yet: the injected context and index.md are empty scaffolding, not prior knowledge.
Build the initial structure by coordinating Session Reviewers:
- Call review_session for every session in the batch so each session's unread runs are audited chronologically.
- Reconcile their findings into durable workspace memories using draft_memory with verified supporting eventIds.
- Write the injected context with write_context (<= 2000 chars): put concise long-term workspace memory summaries FIRST, and place a navigation section linking ONLY to index.md at the very end. Do NOT put [memory:ID@REVISION] citations or topic file links in context.md.
- Write index.md with write_wiki STRICTLY as a directory listing only the topic files you create (no prose overview, no memory list, no [memory:...] citations).
- Create topic files only when they organize related memories, and cite each memory with [memory:ID@REVISION] inside the topic files.
Do not copy transient progress, secrets, or unverified assumptions into memory. If the reviewed sessions contain no durable knowledge, keep the empty scaffolding and finish without drafting memories.`;
