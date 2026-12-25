import { createRequire } from "node:module";
import type { ProposalState } from "@handrail/contracts";
import type { HandrailActionIntent } from "@handrail/provider-adapters";

type SqlParam = string | number | bigint | Uint8Array | null;

interface SqliteStmt {
  get(...params: SqlParam[]): unknown;
  run(...params: SqlParam[]): { changes: number | bigint };
}

interface SqliteConn {
  exec(sql: string): void;
  prepare(sql: string): SqliteStmt;
  close(): void;
}

const require = createRequire(import.meta.url);

export type WorkflowStep =
  | "START"
  | "PROPOSING"
  | "AWAITING_HUMAN_REVIEW"
  | "READY_TO_APPLY"
  | "APPLYING"
  | "HALTED_TERMINAL"
  | "REFUSED";

export interface WorkflowCheckpoint {
  threadId: string;
  environment: string;
  idempotencyKey: string;
  step: WorkflowStep;
  proposalId: string | null;
  lastObservedStatus: ProposalState | null;
  intent: HandrailActionIntent;
  history: string[];
  updatedAt: string;
}

export interface WorkflowCheckpointer {
  get(threadId: string): Promise<WorkflowCheckpoint | null>;
  save(checkpoint: WorkflowCheckpoint): Promise<void>;
}

export class SqliteWorkflowCheckpointer implements WorkflowCheckpointer {
  private readonly db: SqliteConn;

  constructor(dbPath = ":memory:") {
    const mod = require("node:sqlite") as { DatabaseSync: new (p: string) => SqliteConn };
    this.db = new mod.DatabaseSync(dbPath);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS agent_checkpoints (
        thread_id TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;
    `);
  }

  async get(threadId: string): Promise<WorkflowCheckpoint | null> {
    const row = this.db
      .prepare(`SELECT payload_json FROM agent_checkpoints WHERE thread_id = ?`)
      .get(threadId) as { payload_json: string } | undefined;
    return row ? (JSON.parse(row.payload_json) as WorkflowCheckpoint) : null;
  }

  async save(checkpoint: WorkflowCheckpoint): Promise<void> {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO agent_checkpoints (thread_id, payload_json, updated_at) VALUES (?, ?, ?)`
      )
      .run(checkpoint.threadId, JSON.stringify(checkpoint), checkpoint.updatedAt);
  }

  close(): void {
    this.db.close();
  }
}
