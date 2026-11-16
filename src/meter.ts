import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";

export type Limits = {
  maxR2Bytes: number;
  maxWorkspaceBytes: number;
  maxWorkspaceFiles: number;
  maxDailyWrites: number;
  maxDailyMessages: number;
  maxDailyReads: number;
  maxWorkspaceDailyReads: number;
  maxLogEntries: number;
  maxFileBytes: number;
  maxReadsPerMinute: number;
};

export const DEFAULT_LIMITS: Limits = {
  maxR2Bytes: 5_000_000_000,
  maxWorkspaceBytes: 512_000_000,
  maxWorkspaceFiles: 5_000,
  maxDailyWrites: 20_000,
  maxDailyMessages: 400_000,
  maxDailyReads: 50_000,
  maxWorkspaceDailyReads: 20_000,
  maxLogEntries: 2_000,
  maxFileBytes: 512_000,
  maxReadsPerMinute: 60,
};

const numberOr = (raw: unknown, fallback: number, min: number): number =>
  typeof raw === "number" && Number.isFinite(raw) && raw >= min ? Math.trunc(raw) : fallback;

export const parseLimits = (raw: string | undefined): Limits => {
  if (raw === undefined || raw.length === 0) return DEFAULT_LIMITS;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return DEFAULT_LIMITS;
  }
  if (typeof parsed !== "object" || parsed === null) return DEFAULT_LIMITS;
  const source = parsed as Record<string, unknown>;
  return {
    maxR2Bytes: numberOr(source["maxR2Bytes"], DEFAULT_LIMITS.maxR2Bytes, 0),
    maxWorkspaceBytes: numberOr(source["maxWorkspaceBytes"], DEFAULT_LIMITS.maxWorkspaceBytes, 0),
    maxWorkspaceFiles: numberOr(source["maxWorkspaceFiles"], DEFAULT_LIMITS.maxWorkspaceFiles, 0),
    maxDailyWrites: numberOr(source["maxDailyWrites"], DEFAULT_LIMITS.maxDailyWrites, 0),
    maxDailyMessages: numberOr(source["maxDailyMessages"], DEFAULT_LIMITS.maxDailyMessages, 0),
    maxDailyReads: numberOr(source["maxDailyReads"], DEFAULT_LIMITS.maxDailyReads, 0),
    maxWorkspaceDailyReads: numberOr(
      source["maxWorkspaceDailyReads"],
      DEFAULT_LIMITS.maxWorkspaceDailyReads,
      0,
    ),
    maxLogEntries: numberOr(source["maxLogEntries"], DEFAULT_LIMITS.maxLogEntries, 1),
    maxFileBytes: numberOr(source["maxFileBytes"], DEFAULT_LIMITS.maxFileBytes, 1),
    maxReadsPerMinute: numberOr(source["maxReadsPerMinute"], DEFAULT_LIMITS.maxReadsPerMinute, 1),
  };
};

export type WorkspaceTotals = {
  bytes: number;
  files: number;
  reads: number;
};

export type MeterUsage = {
  day: string;
  writes: number;
  deletes: number;
  messages: number;
  reads: number;
  bytesWritten: number;
  r2Bytes: number;
  r2Files: number;
};

export type ChargeOk = { ok: true };

export type ChargeRefused = {
  ok: false;
  reason: "quota";
  limit: string;
  used: number;
  cap: number;
};

export type ChargeResult = ChargeOk | ChargeRefused;

type MeterState = {
  day: string;
  writes: number;
  deletes: number;
  messages: number;
  reads: number;
  bytesWritten: number;
  r2Bytes: number;
  r2Files: number;
  workspaces: Record<string, WorkspaceTotals>;
};

const USAGE_KEY = "usage";
const today = (): string => new Date().toISOString().slice(0, 10);

const emptyState = (): MeterState => ({
  day: today(),
  writes: 0,
  deletes: 0,
  messages: 0,
  reads: 0,
  bytesWritten: 0,
  r2Bytes: 0,
  r2Files: 0,
  workspaces: {},
});

export class Meter extends DurableObject<Env> {
  private limits(): Limits {
    return parseLimits(this.env.GUARDRAILS);
  }

  private async state(): Promise<MeterState> {
    const stored = await this.ctx.storage.get<MeterState>(USAGE_KEY);
    if (stored === undefined) return emptyState();
    if (stored.day !== today()) {
      return {
        ...stored,
        day: today(),
        writes: 0,
        deletes: 0,
        messages: 0,
        reads: 0,
        bytesWritten: 0,
        workspaces: {},
      };
    }
    return stored;
  }

  private async save(state: MeterState): Promise<void> {
    await this.ctx.storage.put<MeterState>(USAGE_KEY, state);
  }

  async chargeWrite(
    workspace: string,
    bytes: number,
    fileDelta: number,
  ): Promise<ChargeResult> {
    const limits = this.limits();
    const state = await this.state();
    const totals = state.workspaces[workspace] ?? { bytes: 0, files: 0, reads: 0 };
    const nextR2Bytes = Math.max(0, state.r2Bytes + bytes);
    const nextBytes = Math.max(0, totals.bytes + bytes);
    const nextFiles = totals.files + fileDelta;

    if (nextR2Bytes > limits.maxR2Bytes) {
      return { ok: false, reason: "quota", limit: "maxR2Bytes", used: nextR2Bytes, cap: limits.maxR2Bytes };
    }
    if (nextBytes > limits.maxWorkspaceBytes) {
      return { ok: false, reason: "quota", limit: "maxWorkspaceBytes", used: nextBytes, cap: limits.maxWorkspaceBytes };
    }
    if (nextFiles > limits.maxWorkspaceFiles) {
      return { ok: false, reason: "quota", limit: "maxWorkspaceFiles", used: nextFiles, cap: limits.maxWorkspaceFiles };
    }
    if (state.writes + 1 > limits.maxDailyWrites) {
      return { ok: false, reason: "quota", limit: "maxDailyWrites", used: state.writes + 1, cap: limits.maxDailyWrites };
    }

    state.writes += 1;
    state.bytesWritten = Math.max(0, state.bytesWritten + bytes);
    state.r2Bytes = nextR2Bytes;
    state.r2Files = Math.max(0, state.r2Files + fileDelta);
    state.workspaces[workspace] = { bytes: nextBytes, files: nextFiles, reads: totals.reads };
    await this.save(state);
    return { ok: true };
  }

  async chargeDelete(workspace: string, bytes: number, files = 1): Promise<ChargeResult> {
    const state = await this.state();
    const totals = state.workspaces[workspace] ?? { bytes: 0, files: 0, reads: 0 };
    state.deletes += 1;
    state.r2Bytes = Math.max(0, state.r2Bytes - bytes);
    state.r2Files = Math.max(0, state.r2Files - files);
    state.workspaces[workspace] = {
      bytes: Math.max(0, totals.bytes - bytes),
      files: Math.max(0, totals.files - files),
      reads: totals.reads,
    };
    await this.save(state);
    return { ok: true };
  }

  async chargeMessages(count: number): Promise<ChargeResult> {
    const limits = this.limits();
    const state = await this.state();
    if (state.messages + count > limits.maxDailyMessages) {
      return { ok: false, reason: "quota", limit: "maxDailyMessages", used: state.messages + count, cap: limits.maxDailyMessages };
    }
    state.messages += count;
    await this.save(state);
    return { ok: true };
  }

  async chargeReads(workspace: string, count: number): Promise<ChargeResult> {
    const limits = this.limits();
    const state = await this.state();
    const totals = state.workspaces[workspace] ?? { bytes: 0, files: 0, reads: 0 };
    if (state.reads + count > limits.maxDailyReads) {
      return { ok: false, reason: "quota", limit: "maxDailyReads", used: state.reads + count, cap: limits.maxDailyReads };
    }
    if (totals.reads + count > limits.maxWorkspaceDailyReads) {
      return { ok: false, reason: "quota", limit: "maxWorkspaceDailyReads", used: totals.reads + count, cap: limits.maxWorkspaceDailyReads };
    }
    state.reads += count;
    state.workspaces[workspace] = { ...totals, reads: totals.reads + count };
    await this.save(state);
    return { ok: true };
  }

  async usage(): Promise<MeterUsage> {
    const state = await this.state();
    return {
      day: state.day,
      writes: state.writes,
      deletes: state.deletes,
      messages: state.messages,
      reads: state.reads,
      bytesWritten: state.bytesWritten,
      r2Bytes: state.r2Bytes,
      r2Files: state.r2Files,
    };
  }

  async workspaceTotals(workspace: string): Promise<WorkspaceTotals> {
    const state = await this.state();
    return state.workspaces[workspace] ?? { bytes: 0, files: 0, reads: 0 };
  }
}
