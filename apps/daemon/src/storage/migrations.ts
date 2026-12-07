import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { FTS5_UNICODE61_TOKENIZER, formatFtsIndexText } from "@pi-harness/tools";

export type DatabaseMigration =
  | { disableForeignKeys?: boolean; sql: string; version: string }
  | { disableForeignKeys?: boolean; migrate: (database: DatabaseSync) => void; version: string };

// 迁移时使用的旧版注入上下文默认值；已执行的 migration 不随后续常量调整。
const LEGACY_MEMORY_CONTEXT = "# 注入上下文\n\n导航：[索引](index.md)\n";
const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * migration 按顺序保存，使数据库结构变更明确，并能随 TypeScript 构建产物一起发布。
 * 不要修改已执行的 migration；数据库结构变化时追加新版本。
 */
export const DATABASE_MIGRATIONS: readonly DatabaseMigration[] = [
  {
    // 保留原 SQL 文件名作为版本号，避免已有开发数据库重复执行该 migration。
    version: "001-github-auth.sql",
    sql: `
      CREATE TABLE auth_users (
        id TEXT PRIMARY KEY,
        github_user_id TEXT NOT NULL UNIQUE,
        username TEXT NOT NULL,
        display_name TEXT,
        avatar_url TEXT NOT NULL,
        profile_url TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      ) STRICT;

      CREATE TABLE auth_sessions (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        FOREIGN KEY (user_id) REFERENCES auth_users(id) ON DELETE CASCADE
      ) STRICT;

      CREATE INDEX auth_sessions_user_id_idx ON auth_sessions(user_id);
      CREATE INDEX auth_sessions_expires_at_idx ON auth_sessions(expires_at);
    `,
  },
  {
    version: "002-provider-settings.sql",
    sql: `
      CREATE TABLE provider_settings (
        provider_id TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('builtin', 'custom')),
        name TEXT,
        protocol TEXT,
        base_url TEXT,
        model_ids_json TEXT NOT NULL DEFAULT '[]',
        requires_api_key INTEGER NOT NULL DEFAULT 1 CHECK (requires_api_key IN (0, 1)),
        enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        CHECK (
          (kind = 'builtin' AND name IS NULL AND protocol IS NULL AND base_url IS NULL)
          OR
          (kind = 'custom' AND name IS NOT NULL AND protocol IS NOT NULL AND base_url IS NOT NULL)
        )
      ) STRICT;
    `,
  },
  {
    version: "003-workspaces-sessions.sql",
    sql: `
      CREATE TABLE workspaces (
        id TEXT PRIMARY KEY,
        root_path TEXT NOT NULL UNIQUE,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      ) STRICT;

      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        provider_id TEXT NOT NULL,
        model_id TEXT NOT NULL,
        title TEXT NOT NULL,
        last_seq INTEGER NOT NULL DEFAULT 0 CHECK (last_seq >= 0),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE RESTRICT
      ) STRICT;

      CREATE INDEX sessions_workspace_id_idx ON sessions(workspace_id);
      CREATE INDEX sessions_updated_at_idx ON sessions(updated_at DESC);
    `,
  },
  {
    version: "004-session-archive.sql",
    sql: `
      ALTER TABLE sessions ADD COLUMN archived_at INTEGER;
      CREATE INDEX sessions_archived_updated_at_idx
        ON sessions(archived_at, updated_at DESC);
    `,
  },
  {
    version: "005-workspace-metadata.sql",
    sql: `
      ALTER TABLE workspaces ADD COLUMN display_name TEXT;
      ALTER TABLE workspaces ADD COLUMN removed_at INTEGER;
      CREATE INDEX workspaces_removed_updated_at_idx
        ON workspaces(removed_at, updated_at DESC);
    `,
  },
  {
    version: "006-workspace-order.sql",
    sql: `
      ALTER TABLE workspaces ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;
      DROP INDEX workspaces_removed_updated_at_idx;
      CREATE INDEX workspaces_removed_sort_order_idx
        ON workspaces(removed_at, sort_order, updated_at DESC);
    `,
  },
  {
    version: "007-approval-policy-settings.sql",
    sql: `
      CREATE TABLE app_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      ) STRICT;
    `,
  },
  {
    version: "009-session-approval-policy.sql",
    migrate: (database) => {
      database.exec(`
        INSERT INTO app_settings (key, value, updated_at)
        SELECT 'default_approval_policy', value, updated_at
        FROM app_settings
        WHERE key = 'approval_policy'
        ON CONFLICT(key) DO NOTHING;

        DELETE FROM app_settings WHERE key = 'approval_policy';
      `);

      const hasApprovalPolicyColumn =
        database
          .prepare("SELECT 1 FROM pragma_table_info('sessions') WHERE name = 'approval_policy'")
          .get() !== undefined;
      if (hasApprovalPolicyColumn) return;

      database.exec(`
        ALTER TABLE sessions ADD COLUMN approval_policy TEXT NOT NULL DEFAULT 'request_approval'
          CHECK (approval_policy IN ('request_approval', 'auto_approve', 'full_access'));

        UPDATE sessions
        SET approval_policy = COALESCE(
          (SELECT value FROM app_settings WHERE key = 'default_approval_policy'),
          'request_approval'
        );
      `);
    },
  },
  {
    version: "010-global-approval-policy.sql",
    migrate: (database) => {
      database.exec(`
        INSERT INTO app_settings (key, value, updated_at)
        SELECT 'approval_policy', value, updated_at
        FROM app_settings
        WHERE key = 'default_approval_policy'
        ON CONFLICT(key) DO UPDATE SET
          value = excluded.value,
          updated_at = excluded.updated_at;

        DELETE FROM app_settings WHERE key = 'default_approval_policy';
      `);

      const hasApprovalPolicyColumn =
        database
          .prepare("SELECT 1 FROM pragma_table_info('sessions') WHERE name = 'approval_policy'")
          .get() !== undefined;
      if (hasApprovalPolicyColumn) {
        database.exec("ALTER TABLE sessions DROP COLUMN approval_policy");
      }
    },
  },
  {
    version: "011-session-thinking-level.sql",
    sql: `
      ALTER TABLE sessions ADD COLUMN thinking_level TEXT NOT NULL DEFAULT 'medium'
        CHECK (thinking_level IN ('low', 'medium', 'high'));
    `,
  },
  {
    version: "012-session-search-index.sql",
    sql: `
      CREATE TABLE session_search_documents (
        session_id TEXT PRIMARY KEY,
        source_size INTEGER NOT NULL CHECK (source_size >= 0),
        description TEXT NOT NULL,
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
      ) STRICT;

      CREATE VIRTUAL TABLE session_search_messages USING fts5(
        session_id UNINDEXED,
        event_id UNINDEXED,
        message_index UNINDEXED,
        search_text,
        display_text UNINDEXED,
        tokenize='trigram'
      );
    `,
  },
  {
    version: "013-model-thinking-levels.sql",
    sql: `
      CREATE TEMP TABLE session_thinking_levels (
        session_id TEXT PRIMARY KEY,
        thinking_level TEXT NOT NULL
      ) STRICT;

      INSERT INTO session_thinking_levels (session_id, thinking_level)
      SELECT id, thinking_level FROM sessions;

      ALTER TABLE sessions DROP COLUMN thinking_level;
      ALTER TABLE sessions ADD COLUMN thinking_level TEXT NOT NULL DEFAULT 'medium'
        CHECK (thinking_level IN ('off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'));

      UPDATE sessions
      SET thinking_level = (
        SELECT thinking_level
        FROM session_thinking_levels
        WHERE session_id = sessions.id
      );

      DROP TABLE session_thinking_levels;
    `,
  },
  {
    version: "014-mcp-servers.sql",
    sql: `
      CREATE TABLE mcp_servers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        config_json TEXT NOT NULL CHECK (json_valid(config_json)),
        enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
        revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      ) STRICT;

      CREATE TABLE workspace_mcp_servers (
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        server_id TEXT NOT NULL REFERENCES mcp_servers(id) ON DELETE CASCADE,
        PRIMARY KEY (workspace_id, server_id)
      ) STRICT;
      CREATE INDEX workspace_mcp_servers_server_idx ON workspace_mcp_servers(server_id);

      CREATE TABLE mcp_server_trust (
        server_id TEXT PRIMARY KEY REFERENCES mcp_servers(id) ON DELETE CASCADE,
        revision INTEGER NOT NULL CHECK (revision > 0),
        approved_at INTEGER NOT NULL
      ) STRICT;

      CREATE TABLE mcp_tool_settings (
        server_id TEXT NOT NULL REFERENCES mcp_servers(id) ON DELETE CASCADE,
        tool_name TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
        trusted_read_only INTEGER NOT NULL DEFAULT 0 CHECK (trusted_read_only IN (0, 1)),
        definition_fingerprint TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (server_id, tool_name)
      ) STRICT;

      CREATE TABLE mcp_grants (
        id TEXT PRIMARY KEY,
        server_id TEXT NOT NULL REFERENCES mcp_servers(id) ON DELETE CASCADE,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        identity TEXT NOT NULL,
        tool_name TEXT NOT NULL,
        definition_fingerprint TEXT NOT NULL,
        arguments_fingerprint TEXT NOT NULL,
        config_revision INTEGER NOT NULL CHECK (config_revision > 0),
        expires_at INTEGER,
        created_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX mcp_grants_scope_idx ON mcp_grants(server_id, workspace_id, tool_name);
    `,
  },
  {
    version: "015-global-mcp-servers.sql",
    // 全局配置、启用状态、信任及凭据保持原值，只移除旧的项目启用关系。
    sql: `DROP TABLE workspace_mcp_servers;`,
  },
  {
    version: "016-mcp-catalogs.sql",
    sql: `
      CREATE TABLE mcp_catalogs (
        server_id TEXT PRIMARY KEY REFERENCES mcp_servers(id) ON DELETE CASCADE,
        config_revision INTEGER NOT NULL CHECK (config_revision > 0),
        catalog_json TEXT NOT NULL CHECK (json_valid(catalog_json)),
        updated_at INTEGER NOT NULL
      ) STRICT;
    `,
  },
  {
    version: "017-memories.sql",
    sql: `
      CREATE TABLE memories (
        id TEXT PRIMARY KEY,
        content TEXT NOT NULL,
        normalized_content TEXT NOT NULL,
        scope TEXT NOT NULL CHECK (scope IN ('user', 'workspace')),
        workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
        status TEXT NOT NULL CHECK (status IN ('saved', 'suggested')),
        source_type TEXT NOT NULL CHECK (source_type IN ('manual', 'session')),
        source_session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
        revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        CHECK (
          (scope = 'user' AND workspace_id IS NULL)
          OR (scope = 'workspace' AND workspace_id IS NOT NULL)
        )
      ) STRICT;

      CREATE UNIQUE INDEX memories_scope_content_idx
        ON memories(scope, COALESCE(workspace_id, ''), normalized_content);
      CREATE INDEX memories_visibility_idx
        ON memories(status, scope, workspace_id, updated_at DESC);

      CREATE VIRTUAL TABLE memory_search USING fts5(
        memory_id UNINDEXED,
        content,
        tokenize='trigram'
      );

      CREATE TABLE memory_settings (
        key TEXT PRIMARY KEY CHECK (key IN ('use_memories', 'generate_memories')),
        value INTEGER NOT NULL CHECK (value IN (0, 1)),
        updated_at INTEGER NOT NULL
      ) STRICT;
    `,
  },
  {
    version: "018-memory-user-profile.sql",
    sql: `
      ALTER TABLE memories ADD COLUMN profile_facet TEXT
        CHECK (profile_facet IS NULL OR profile_facet IN (
          'background', 'communication', 'expertise', 'interests', 'preferences', 'workflow'
        ));

      UPDATE memories SET profile_facet = 'preferences' WHERE scope = 'user';
    `,
  },
  {
    version: "019-memory-embeddings.sql",
    sql: `
      CREATE TABLE memory_embedding_settings (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        provider_id TEXT NOT NULL,
        model_id TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      ) STRICT;

      CREATE TABLE memory_embeddings (
        memory_id TEXT PRIMARY KEY REFERENCES memories(id) ON DELETE CASCADE,
        provider_id TEXT NOT NULL,
        model_id TEXT NOT NULL,
        dimensions INTEGER NOT NULL CHECK (dimensions > 0),
        embedding BLOB NOT NULL,
        memory_revision INTEGER NOT NULL CHECK (memory_revision > 0),
        updated_at INTEGER NOT NULL,
        CHECK (length(embedding) = dimensions * 4)
      ) STRICT;

      CREATE INDEX memory_embeddings_model_idx
        ON memory_embeddings(provider_id, model_id);
    `,
  },
  {
    version: "020-local-memory-embeddings.sql",
    sql: `
      DROP INDEX memory_embeddings_model_idx;
      DROP TABLE memory_embeddings;
      DROP TABLE memory_embedding_settings;

      CREATE TABLE memory_embedding_settings (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        model_id TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      ) STRICT;

      CREATE TABLE memory_embeddings (
        memory_id TEXT PRIMARY KEY REFERENCES memories(id) ON DELETE CASCADE,
        model_id TEXT NOT NULL,
        dimensions INTEGER NOT NULL CHECK (dimensions > 0),
        embedding BLOB NOT NULL,
        memory_revision INTEGER NOT NULL CHECK (memory_revision > 0),
        updated_at INTEGER NOT NULL,
        CHECK (length(embedding) = dimensions * 4)
      ) STRICT;

      CREATE INDEX memory_embeddings_model_idx ON memory_embeddings(model_id);
    `,
  },
  {
    version: "021-repair-local-memory-embeddings.sql",
    migrate: (database) => {
      const hasLegacyProviderColumn =
        database
          .prepare(
            "SELECT 1 FROM pragma_table_info('memory_embeddings') WHERE name = 'provider_id'",
          )
          .get() !== undefined;
      if (!hasLegacyProviderColumn) return;

      database.exec(`
        DROP INDEX IF EXISTS memory_embeddings_model_idx;
        DROP TABLE memory_embeddings;
        DROP TABLE memory_embedding_settings;

        CREATE TABLE memory_embedding_settings (
          singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
          model_id TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;

        CREATE TABLE memory_embeddings (
          memory_id TEXT PRIMARY KEY REFERENCES memories(id) ON DELETE CASCADE,
          model_id TEXT NOT NULL,
          dimensions INTEGER NOT NULL CHECK (dimensions > 0),
          embedding BLOB NOT NULL,
          memory_revision INTEGER NOT NULL CHECK (memory_revision > 0),
          updated_at INTEGER NOT NULL,
          CHECK (length(embedding) = dimensions * 4)
        ) STRICT;

        CREATE INDEX memory_embeddings_model_idx ON memory_embeddings(model_id);
      `);
    },
  },
  {
    version: "022-save-memory-suggestions.sql",
    sql: `UPDATE memories SET status = 'saved' WHERE status = 'suggested';`,
  },
  {
    version: "023-board-tasks.sql",
    sql: `
      CREATE TABLE board_tasks (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
        session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
        root_run_id TEXT UNIQUE,
        title TEXT NOT NULL,
        objective TEXT NOT NULL,
        status TEXT NOT NULL CHECK (
          status IN ('pending', 'in_progress', 'waiting', 'review', 'completed')
        ),
        position INTEGER NOT NULL DEFAULT 0 CHECK (position >= 0),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        completed_at INTEGER,
        archived_at INTEGER
      ) STRICT;

      CREATE INDEX board_tasks_status_position_idx
        ON board_tasks(archived_at, status, position, updated_at DESC);
      CREATE INDEX board_tasks_workspace_idx
        ON board_tasks(workspace_id, archived_at, updated_at DESC);
      CREATE INDEX board_tasks_session_idx ON board_tasks(session_id);
    `,
  },
  {
    version: "024-simplify-board-task-statuses.sql",
    sql: `
      CREATE TABLE board_tasks_next (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
        session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
        root_run_id TEXT UNIQUE,
        title TEXT NOT NULL,
        objective TEXT NOT NULL,
        status TEXT NOT NULL CHECK (
          status IN ('pending', 'in_progress', 'waiting', 'completed')
        ),
        position INTEGER NOT NULL DEFAULT 0 CHECK (position >= 0),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        completed_at INTEGER,
        archived_at INTEGER
      ) STRICT;

      INSERT INTO board_tasks_next (
        id, workspace_id, session_id, root_run_id, title, objective, status, position,
        created_at, updated_at, completed_at, archived_at
      )
      SELECT
        id, workspace_id, session_id, root_run_id, title, objective,
        CASE WHEN status = 'review' THEN 'completed' ELSE status END,
        position, created_at, updated_at,
        CASE
          WHEN status IN ('review', 'completed') THEN COALESCE(completed_at, updated_at)
          ELSE NULL
        END,
        archived_at
      FROM board_tasks;

      DROP TABLE board_tasks;
      ALTER TABLE board_tasks_next RENAME TO board_tasks;

      CREATE INDEX board_tasks_status_position_idx
        ON board_tasks(archived_at, status, position, updated_at DESC);
      CREATE INDEX board_tasks_workspace_idx
        ON board_tasks(workspace_id, archived_at, updated_at DESC);
      CREATE INDEX board_tasks_session_idx ON board_tasks(session_id);
    `,
  },
  {
    version: "025-add-board-task-confirmation.sql",
    sql: `
      CREATE TABLE board_tasks_next (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
        session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
        root_run_id TEXT UNIQUE,
        title TEXT NOT NULL,
        objective TEXT NOT NULL,
        status TEXT NOT NULL CHECK (
          status IN ('pending', 'in_progress', 'waiting', 'confirmation', 'completed')
        ),
        position INTEGER NOT NULL DEFAULT 0 CHECK (position >= 0),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        completed_at INTEGER,
        archived_at INTEGER
      ) STRICT;

      INSERT INTO board_tasks_next SELECT * FROM board_tasks;
      DROP TABLE board_tasks;
      ALTER TABLE board_tasks_next RENAME TO board_tasks;

      CREATE INDEX board_tasks_status_position_idx
        ON board_tasks(archived_at, status, position, updated_at DESC);
      CREATE INDEX board_tasks_workspace_idx
        ON board_tasks(workspace_id, archived_at, updated_at DESC);
      CREATE INDEX board_tasks_session_idx ON board_tasks(session_id);
    `,
  },
  {
    version: "026-dreaming.sql",
    sql: `
      CREATE TABLE memory_revisions (
        memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
        revision INTEGER NOT NULL CHECK (revision > 0),
        content TEXT NOT NULL,
        applicability TEXT,
        evidence_status TEXT NOT NULL CHECK (evidence_status IN
          ('user_stated', 'practiced', 'unverified', 'conflicted', 'superseded')),
        created_at INTEGER NOT NULL,
        PRIMARY KEY (memory_id, revision)
      ) STRICT;

      CREATE TABLE memory_revision_sources (
        memory_id TEXT NOT NULL,
        revision INTEGER NOT NULL,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        run_id TEXT NOT NULL,
        event_id TEXT NOT NULL,
        event_seq INTEGER NOT NULL CHECK (event_seq > 0),
        PRIMARY KEY (memory_id, revision, session_id, run_id, event_id),
        FOREIGN KEY (memory_id, revision)
          REFERENCES memory_revisions(memory_id, revision) ON DELETE CASCADE
      ) STRICT;
      CREATE INDEX memory_revision_sources_session_idx ON memory_revision_sources(session_id);

      CREATE TABLE dreaming_wiki (
        workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
        directory_id TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      ) STRICT;

      CREATE TABLE dreaming_runs (
        run_id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        start_generation INTEGER NOT NULL CHECK (start_generation > 0),
        status TEXT NOT NULL CHECK (status IN ('waiting', 'pending', 'analyzing',
          'pending_consolidation', 'consolidating', 'completed', 'no_candidates', 'failed', 'skipped')),
        candidates_json TEXT CHECK (candidates_json IS NULL OR json_valid(candidates_json)),
        started_at INTEGER NOT NULL,
        finished_at INTEGER,
        updated_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX dreaming_runs_status_session_idx ON dreaming_runs(status, session_id, started_at);

      INSERT INTO app_settings (key, value, updated_at)
      VALUES ('dreaming_generation', '1', 0);
    `,
  },
  {
    version: "027-dreaming-wiki-versions.sql",
    sql: `
      CREATE TABLE dreaming_wiki_versions (
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        version INTEGER NOT NULL CHECK (version > 0),
        directory_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (workspace_id, version),
        UNIQUE (workspace_id, directory_id)
      ) STRICT;
      INSERT INTO dreaming_wiki_versions (workspace_id, version, directory_id, created_at)
        SELECT workspace_id, 1, directory_id, updated_at FROM dreaming_wiki;

      CREATE TABLE memory_revision_embeddings (
        memory_id TEXT NOT NULL,
        revision INTEGER NOT NULL,
        model_id TEXT NOT NULL,
        dimensions INTEGER NOT NULL,
        embedding BLOB NOT NULL,
        PRIMARY KEY (memory_id, revision, model_id),
        FOREIGN KEY (memory_id, revision) REFERENCES memory_revisions(memory_id, revision) ON DELETE CASCADE
      ) STRICT;
      INSERT OR IGNORE INTO memory_revision_embeddings (memory_id, revision, model_id, dimensions, embedding)
        SELECT e.memory_id, e.memory_revision, e.model_id, e.dimensions, e.embedding
        FROM memory_embeddings e JOIN memory_revisions r
          ON r.memory_id = e.memory_id AND r.revision = e.memory_revision;
    `,
  },
  {
    version: "028-global-dreaming.sql",
    sql: `
      CREATE TABLE global_memory_versions (
        version INTEGER PRIMARY KEY CHECK (version > 0),
        memories_json TEXT NOT NULL CHECK (json_valid(memories_json)),
        created_at INTEGER NOT NULL
      ) STRICT;
      INSERT INTO global_memory_versions (version, memories_json, created_at)
      SELECT 1, COALESCE(json_group_array(json_object(
        'id', id, 'content', content, 'profileFacet', profile_facet,
        'scope', scope, 'workspaceId', workspace_id, 'sourceType', source_type,
        'sourceSessionId', source_session_id, 'revision', revision,
        'createdAt', created_at, 'updatedAt', updated_at
      )), '[]'), 0 FROM memories WHERE scope = 'user' AND status = 'saved';

      CREATE TABLE global_dreaming_candidates (
        id INTEGER PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        candidate_json TEXT NOT NULL CHECK (json_valid(candidate_json)),
        status TEXT NOT NULL CHECK (status IN ('pending', 'processing', 'failed')),
        created_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX global_dreaming_candidates_status_idx
        ON global_dreaming_candidates(status, id);
    `,
  },
  {
    version: "029-global-memory-history.sql",
    sql: `
      DROP INDEX memories_scope_content_idx;
      CREATE UNIQUE INDEX memories_scope_content_idx
        ON memories(scope, COALESCE(workspace_id, ''), normalized_content)
        WHERE status = 'saved';
    `,
  },
  {
    version: "030-global-candidates-in-memory.sql",
    sql: `DROP TABLE global_dreaming_candidates;`,
  },
  {
    version: "031-split-dreaming-context.sql",
    migrate: (database) => {
      database.exec(`
        CREATE TABLE dreaming_context (
          workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
          directory_id TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;

        CREATE TABLE dreaming_context_versions (
          workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
          version INTEGER NOT NULL CHECK (version > 0),
          directory_id TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (workspace_id, version),
          UNIQUE (workspace_id, directory_id)
        ) STRICT;
      `);

      // 把已发布 Wiki 目录中的 context.md 复制为独立上下文版本，保持注入内容连续。
      const rows = database
        .prepare("SELECT workspace_id, directory_id, updated_at FROM dreaming_wiki")
        .all();
      if (!rows.length) return;
      const fileRow = database
        .prepare("SELECT file FROM pragma_database_list WHERE name = 'main'")
        .get();
      if (!fileRow || typeof fileRow.file !== "string" || !fileRow.file) return;
      const dataRoot = dirname(fileRow.file);
      const insertVersion = database.prepare(
        "INSERT INTO dreaming_context_versions (workspace_id, version, directory_id, created_at) VALUES (?, 1, ?, ?)",
      );
      const insertPointer = database.prepare(
        "INSERT INTO dreaming_context (workspace_id, directory_id, updated_at) VALUES (?, ?, ?)",
      );
      for (const row of rows) {
        const workspaceId = String(row.workspace_id);
        const wikiDirectoryId = String(row.directory_id);
        const updatedAt = Number(row.updated_at);
        let content = LEGACY_MEMORY_CONTEXT;
        if (ID_PATTERN.test(workspaceId) && ID_PATTERN.test(wikiDirectoryId)) {
          try {
            const existing = readFileSync(
              join(dataRoot, "dreaming", workspaceId, wikiDirectoryId, "context.md"),
              "utf8",
            );
            if (existing.trim()) content = existing;
          } catch {
            content = LEGACY_MEMORY_CONTEXT;
          }
        }
        const contextDirectoryId = randomUUID();
        const directory = join(dataRoot, "dreaming", workspaceId, "contexts", contextDirectoryId);
        mkdirSync(directory, { mode: 0o700, recursive: true });
        writeFileSync(join(directory, "context.md"), content, { encoding: "utf8", mode: 0o600 });
        insertVersion.run(workspaceId, contextDirectoryId, updatedAt);
        insertPointer.run(workspaceId, contextDirectoryId, updatedAt);
      }
    },
  },
  {
    version: "032-provisional-memories.sql",
    sql: `
      CREATE TABLE provisional_memories (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        run_id TEXT NOT NULL,
        content TEXT NOT NULL,
        normalized_content TEXT NOT NULL,
        applicability TEXT,
        evidence_status TEXT NOT NULL CHECK (evidence_status IN
          ('user_stated', 'practiced', 'unverified')),
        created_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX provisional_memories_session_idx
        ON provisional_memories(workspace_id, session_id, created_at);
      CREATE INDEX provisional_memories_workspace_idx
        ON provisional_memories(workspace_id, created_at);
    `,
  },
  {
    version: "033-user-profiles.sql",
    sql: `
      CREATE TABLE user_profiles (
        id TEXT PRIMARY KEY,
        facet TEXT NOT NULL CHECK (facet IN (
          'background', 'communication', 'expertise', 'interests', 'preferences', 'workflow'
        )),
        content TEXT NOT NULL,
        normalized_content TEXT NOT NULL UNIQUE,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX user_profiles_facet_updated_idx ON user_profiles(facet, updated_at DESC);

      INSERT OR IGNORE INTO user_profiles (id, facet, content, normalized_content, created_at, updated_at)
      SELECT id, profile_facet, content, normalized_content, created_at, updated_at
      FROM memories
      WHERE scope = 'user' AND profile_facet IS NOT NULL AND status = 'saved';

      DELETE FROM memory_search
      WHERE memory_id IN (SELECT id FROM memories WHERE scope = 'user' AND profile_facet IS NOT NULL);

      DELETE FROM memories WHERE scope = 'user' AND profile_facet IS NOT NULL;

      INSERT INTO global_memory_versions (version, memories_json, created_at)
      SELECT (SELECT COALESCE(MAX(version), 0) + 1 FROM global_memory_versions),
        COALESCE(json_group_array(json_object(
          'id', id, 'content', content, 'scope', scope, 'workspaceId', workspace_id,
          'sourceType', source_type, 'sourceSessionId', source_session_id,
          'revision', revision, 'createdAt', created_at, 'updatedAt', updated_at
        )), '[]'),
        CAST(strftime('%s', 'now') AS INTEGER) * 1000
      FROM memories WHERE scope = 'user' AND status = 'saved';
    `,
  },
  {
    version: "034-global-memory-scope.sql",
    disableForeignKeys: true,
    sql: `
      CREATE TABLE memories_new (
        id TEXT PRIMARY KEY,
        content TEXT NOT NULL,
        normalized_content TEXT NOT NULL,
        scope TEXT NOT NULL CHECK (scope IN ('global', 'workspace')),
        workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
        status TEXT NOT NULL CHECK (status IN ('saved', 'deleted')),
        source_type TEXT NOT NULL CHECK (source_type IN ('manual', 'session')),
        source_session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
        revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        CHECK (
          (scope = 'global' AND workspace_id IS NULL)
          OR (scope = 'workspace' AND workspace_id IS NOT NULL)
        )
      ) STRICT;

      INSERT INTO memories_new (
        id, content, normalized_content, scope, workspace_id, status,
        source_type, source_session_id, revision, created_at, updated_at
      )
      SELECT
        id,
        content,
        normalized_content,
        CASE WHEN scope = 'user' THEN 'global' ELSE scope END,
        workspace_id,
        CASE WHEN status = 'suggested' THEN 'deleted' ELSE status END,
        source_type,
        source_session_id,
        revision,
        created_at,
        updated_at
      FROM memories;

      DROP TABLE memories;
      ALTER TABLE memories_new RENAME TO memories;

      CREATE UNIQUE INDEX memories_scope_content_idx
        ON memories(scope, COALESCE(workspace_id, ''), normalized_content)
        WHERE status = 'saved';
      CREATE INDEX memories_visibility_idx
        ON memories(status, scope, workspace_id, updated_at DESC);

      INSERT INTO global_memory_versions (version, memories_json, created_at)
      SELECT (SELECT COALESCE(MAX(version), 0) + 1 FROM global_memory_versions),
        COALESCE(json_group_array(json_object(
          'id', id, 'content', content, 'scope', scope, 'workspaceId', workspace_id,
          'sourceType', source_type, 'sourceSessionId', source_session_id,
          'revision', revision, 'createdAt', created_at, 'updatedAt', updated_at
        )), '[]'),
        CAST(strftime('%s', 'now') AS INTEGER) * 1000
      FROM memories WHERE scope = 'global' AND status = 'saved';
    `,
  },
  {
    version: "035-memory-fts5-unicode61.sql",
    migrate: (database) => {
      database.exec(`
        DROP TABLE IF EXISTS memory_revision_embeddings;
        DROP TABLE IF EXISTS memory_embeddings;
        DROP TABLE IF EXISTS memory_embedding_settings;
        DROP TABLE IF EXISTS memory_search;
        CREATE VIRTUAL TABLE memory_search USING fts5(
          memory_id UNINDEXED,
          content,
          tokenize='${FTS5_UNICODE61_TOKENIZER}'
        );
      `);
      const rows = database
        .prepare("SELECT id, content FROM memories WHERE status = 'saved'")
        .all();
      const insert = database.prepare(
        "INSERT INTO memory_search (memory_id, content) VALUES (?, ?)",
      );
      for (const row of rows) {
        insert.run(String(row.id), formatFtsIndexText(String(row.content)));
      }
    },
  },
  {
    version: "036-dreaming-timestamped-directories.sql",
    // 将已有的纯 UUID Wiki 与 Context 版本目录重命名为带本地年份-日期-时间前缀的目录，便于直接区分先后顺序。
    migrate: (database) => {
      const fileRow = database
        .prepare("SELECT file FROM pragma_database_list WHERE name = 'main'")
        .get();
      const dataRoot =
        fileRow && typeof fileRow.file === "string" && fileRow.file ? dirname(fileRow.file) : null;
      const pad2 = (value: number) => String(value).padStart(2, "0");
      const toTimestampedId = (timestamp: number, id: string) => {
        const date = new Date(timestamp);
        const prefix = `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}_${pad2(date.getHours())}-${pad2(date.getMinutes())}-${pad2(date.getSeconds())}`;
        return `${prefix}_${id}`;
      };
      const renameDirectory = (parentDir: string, oldId: string, newId: string) => {
        if (!dataRoot) return;
        const from = join(parentDir, oldId);
        const to = join(parentDir, newId);
        if (existsSync(from) && !existsSync(to)) {
          renameSync(from, to);
        }
      };

      const wikiVersionRows = database
        .prepare(
          "SELECT workspace_id, version, directory_id, created_at FROM dreaming_wiki_versions",
        )
        .all();
      const updateWikiVersion = database.prepare(
        "UPDATE dreaming_wiki_versions SET directory_id = ? WHERE workspace_id = ? AND version = ?",
      );
      const updateWikiPointer = database.prepare(
        "UPDATE dreaming_wiki SET directory_id = ? WHERE workspace_id = ? AND directory_id = ?",
      );
      for (const row of wikiVersionRows) {
        const workspaceId = String(row.workspace_id);
        const oldId = String(row.directory_id);
        if (!ID_PATTERN.test(workspaceId) || !ID_PATTERN.test(oldId)) continue;
        const newId = toTimestampedId(Number(row.created_at), oldId);
        if (dataRoot) renameDirectory(join(dataRoot, "dreaming", workspaceId), oldId, newId);
        updateWikiVersion.run(newId, workspaceId, Number(row.version));
        updateWikiPointer.run(newId, workspaceId, oldId);
      }

      const contextVersionRows = database
        .prepare(
          "SELECT workspace_id, version, directory_id, created_at FROM dreaming_context_versions",
        )
        .all();
      const updateContextVersion = database.prepare(
        "UPDATE dreaming_context_versions SET directory_id = ? WHERE workspace_id = ? AND version = ?",
      );
      const updateContextPointer = database.prepare(
        "UPDATE dreaming_context SET directory_id = ? WHERE workspace_id = ? AND directory_id = ?",
      );
      for (const row of contextVersionRows) {
        const workspaceId = String(row.workspace_id);
        const oldId = String(row.directory_id);
        if (!ID_PATTERN.test(workspaceId) || !ID_PATTERN.test(oldId)) continue;
        const newId = toTimestampedId(Number(row.created_at), oldId);
        if (dataRoot)
          renameDirectory(join(dataRoot, "dreaming", workspaceId, "contexts"), oldId, newId);
        updateContextVersion.run(newId, workspaceId, Number(row.version));
        updateContextPointer.run(newId, workspaceId, oldId);
      }
    },
  },
  {
    version: "037-session-fork.sql",
    sql: `
      ALTER TABLE sessions ADD COLUMN forked_from_session_id TEXT;
      ALTER TABLE sessions ADD COLUMN forked_from_event_seq INTEGER CHECK (
        forked_from_event_seq IS NULL OR forked_from_event_seq >= 1
      );
      CREATE INDEX sessions_forked_from_session_id_idx ON sessions(forked_from_session_id);
    `,
  },
  {
    version: "038-multi-task-scheduler.sql",
    migrate: (database) => {
      database.exec(`
        ALTER TABLE sessions ADD COLUMN approval_policy TEXT CHECK (
          approval_policy IS NULL OR approval_policy IN ('request_approval', 'auto_approve', 'full_access')
        );
        ALTER TABLE sessions ADD COLUMN worktree_path TEXT;
        ALTER TABLE sessions ADD COLUMN worktree_branch TEXT;
        ALTER TABLE sessions ADD COLUMN worktree_base_ref TEXT;
        ALTER TABLE sessions ADD COLUMN worktree_state TEXT NOT NULL DEFAULT 'none' CHECK (
          worktree_state IN ('none', 'active', 'merged', 'conflict', 'cleaned')
        );

        DROP TABLE IF EXISTS board_tasks;

        CREATE TABLE board_tasks (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          is_title_locked INTEGER NOT NULL DEFAULT 0 CHECK (is_title_locked IN (0, 1)),
          objective TEXT NOT NULL DEFAULT '',
          primary_workspace_id TEXT REFERENCES workspaces(id) ON DELETE SET NULL,
          status TEXT NOT NULL CHECK (
            status IN ('pending', 'queued', 'in_progress', 'waiting', 'confirmation', 'completed')
          ),
          attention_kind TEXT CHECK (
            attention_kind IS NULL OR attention_kind IN (
              'approval', 'input', 'plan_review', 'blocked', 'failed', 'aborted', 'confirmation'
            )
          ),
          attention_reason TEXT,
          approval_policy TEXT CHECK (
            approval_policy IS NULL OR approval_policy IN ('request_approval', 'auto_approve', 'full_access')
          ),
          isolation_mode TEXT NOT NULL DEFAULT 'auto' CHECK (
            isolation_mode IN ('auto', 'shared', 'worktree')
          ),
          summary TEXT NOT NULL DEFAULT '',
          summary_updated_at INTEGER,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          completed_at INTEGER,
          archived_at INTEGER
        ) STRICT;

        CREATE INDEX board_tasks_active_idx
          ON board_tasks(archived_at, status, updated_at DESC);
        CREATE INDEX board_tasks_workspace_idx
          ON board_tasks(primary_workspace_id, archived_at, updated_at DESC);

        CREATE TABLE task_sessions (
          task_id TEXT NOT NULL REFERENCES board_tasks(id) ON DELETE CASCADE,
          session_id TEXT NOT NULL UNIQUE REFERENCES sessions(id) ON DELETE CASCADE,
          role_label TEXT,
          is_read_only_hint INTEGER NOT NULL DEFAULT 0 CHECK (is_read_only_hint IN (0, 1)),
          latest_run_id TEXT,
          execution_status TEXT NOT NULL DEFAULT 'idle' CHECK (
            execution_status IN ('idle', 'queued', 'running', 'waiting', 'ready', 'blocked', 'failed', 'aborted')
          ),
          last_report_outcome TEXT CHECK (
            last_report_outcome IS NULL OR last_report_outcome IN ('ready', 'blocked', 'waiting')
          ),
          last_report_artifacts_json TEXT CHECK (
            last_report_artifacts_json IS NULL OR json_valid(last_report_artifacts_json)
          ),
          summary TEXT NOT NULL DEFAULT '',
          summary_source TEXT NOT NULL DEFAULT 'none' CHECK (
            summary_source IN ('none', 'report', 'rule', 'llm')
          ),
          summary_updated_at INTEGER,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (task_id, session_id)
        ) STRICT;

        CREATE INDEX task_sessions_task_idx ON task_sessions(task_id, updated_at DESC);
        CREATE INDEX task_sessions_run_idx ON task_sessions(latest_run_id);

        CREATE TABLE session_dispatch_queue (
          id TEXT PRIMARY KEY,
          task_id TEXT NOT NULL REFERENCES board_tasks(id) ON DELETE CASCADE,
          session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
          source TEXT NOT NULL CHECK (
            source IN ('scheduler', 'user_direct', 'handback_retry', 'system_reminder')
          ),
          delivery_mode TEXT NOT NULL CHECK (delivery_mode IN ('new_run', 'follow_up', 'steer')),
          priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal', 'human_wake', 'force_now')),
          status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'paused', 'dispatched', 'cancelled')),
          position INTEGER NOT NULL CHECK (position >= 0),
          payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
          origin_im_message_id TEXT,
          rejected_session_ids_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(rejected_session_ids_json)),
          handback_count INTEGER NOT NULL DEFAULT 0 CHECK (handback_count >= 0),
          dispatched_run_id TEXT,
          pause_reason TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;

        CREATE INDEX dispatch_queue_session_idx
          ON session_dispatch_queue(session_id, status, position, created_at);
        CREATE INDEX dispatch_queue_ready_idx
          ON session_dispatch_queue(status, priority, created_at);

        CREATE TABLE scheduler_messages (
          id TEXT PRIMARY KEY,
          seq INTEGER NOT NULL UNIQUE,
          local_date TEXT NOT NULL,
          role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
          text TEXT NOT NULL DEFAULT '',
          reply_to_message_id TEXT REFERENCES scheduler_messages(id) ON DELETE SET NULL,
          mentioned_task_ids_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(mentioned_task_ids_json)),
          card_kind TEXT CHECK (
            card_kind IS NULL OR card_kind IN (
              'dispatch_receipt', 'approval_request', 'input_request',
              'task_confirmation', 'task_failure', 'handback_escalation', 'queue_paused_notice'
            )
          ),
          card_status TEXT CHECK (
            card_status IS NULL OR card_status IN ('active', 'resolved', 'expired', 'dismissed')
          ),
          card_ref_id TEXT,
          card_payload_json TEXT CHECK (card_payload_json IS NULL OR json_valid(card_payload_json)),
          trace_turn_id TEXT,
          segment_id TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;

        CREATE INDEX scheduler_messages_seq_idx ON scheduler_messages(seq DESC);
        CREATE INDEX scheduler_messages_card_ref_idx ON scheduler_messages(card_kind, card_ref_id);
        CREATE INDEX scheduler_messages_segment_idx ON scheduler_messages(segment_id, seq ASC);

        CREATE TABLE scheduler_inbox (
          id TEXT PRIMARY KEY,
          kind TEXT NOT NULL CHECK (
            kind IN ('user_message', 'session_report', 'session_handback', 'session_failed', 'attention_resolved')
          ),
          im_message_id TEXT REFERENCES scheduler_messages(id) ON DELETE CASCADE,
          task_id TEXT,
          session_id TEXT,
          payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
          status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'done', 'failed')),
          trace_turn_id TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;

        CREATE INDEX scheduler_inbox_pending_idx ON scheduler_inbox(status, created_at);

        CREATE TABLE scheduler_context_state (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          active_segment_id TEXT NOT NULL,
          compacted_before_seq INTEGER NOT NULL DEFAULT 0,
          masked_before_seq INTEGER NOT NULL DEFAULT 0,
          rolling_summary TEXT NOT NULL DEFAULT '',
          updated_at INTEGER NOT NULL
        ) STRICT;
      `);

      // Task 仅由调度 Agent 创建并按需关联会话；重置旧 board_tasks 后保持为空，不回填、不修改既有 sessions 与 JSONL。
      database
        .prepare(
          `INSERT INTO scheduler_context_state (
             id, active_segment_id, compacted_before_seq, masked_before_seq, rolling_summary, updated_at
           ) VALUES (1, 'seg-initial', 0, 0, '', ?)`,
        )
        .run(Date.now());
    },
  },
  {
    version: "039-task-worker-results.sql",
    sql: `
      ALTER TABLE task_sessions ADD COLUMN last_run_result_json TEXT CHECK (
        last_run_result_json IS NULL OR json_valid(last_run_result_json)
      );
      ALTER TABLE task_sessions ADD COLUMN pending_worker_review INTEGER NOT NULL DEFAULT 0 CHECK (
        pending_worker_review IN (0, 1)
      );
    `,
  },
  {
    version: "040-default-workspace.sql",
    sql: `
      ALTER TABLE workspaces ADD COLUMN is_default INTEGER NOT NULL DEFAULT 0 CHECK (
        is_default IN (0, 1)
      );
      CREATE UNIQUE INDEX workspaces_single_default_idx
        ON workspaces(is_default)
        WHERE is_default = 1;
    `,
  },
  {
    version: "041-task-session-user-pause.sql",
    sql: `
      ALTER TABLE task_sessions ADD COLUMN is_user_paused INTEGER NOT NULL DEFAULT 0 CHECK (
        is_user_paused IN (0, 1)
      );
    `,
  },
  {
    // 调度会话统一使用所属工作区，旧的隔离字段随前向迁移收口。
    version: "042-remove-task-worktree.sql",
    sql: `
      ALTER TABLE sessions DROP COLUMN worktree_state;
      ALTER TABLE sessions DROP COLUMN worktree_base_ref;
      ALTER TABLE sessions DROP COLUMN worktree_branch;
      ALTER TABLE sessions DROP COLUMN worktree_path;
      ALTER TABLE board_tasks DROP COLUMN isolation_mode;
    `,
  },
];
