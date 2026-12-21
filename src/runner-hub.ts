export type RunnerAttachment = {
  role: "runner";
  runnerId: string;
  connectedAt: number;
  activeJobId: string | null;
};

export type RunnerStatus = {
  online: boolean;
  connectedAt: number | null;
  activeJobId: string | null;
  runners: Array<{ runnerId: string; connectedAt: number; activeJobId: string | null }>;
};

export type ToolEvent = {
  id?: string;
  tool: string;
  status?: string;
  title?: string;
  input?: unknown;
  output?: string;
};

export type TurnJob = {
  jobId: string;
  chatId: string;
  prompt: string;
  opencodeSessionId?: string | null;
  isForkFirstTurn?: boolean;
  parentSessionId?: string | null;
  files?: string[];
  agent?: string | null;
  model?: string | null;
  createdAt?: number;
};

export type ChatEventMessage = {
  type: "chat_event";
  chatId: string;
  event: "chunk" | "done" | "error";
  meta: Record<string, unknown>;
};

export type RunnerStatusMessage = {
  type: "runner_status";
  online: boolean;
  connectedAt: number | null;
  activeJobId: string | null;
};

type StoredJob = {
  job: TurnJob;
  status: "queued" | "running";
  enqueuedAt: number;
};

type ChunkBuffer = {
  jobId: string;
  text: string;
  toolEvents: ToolEvent[];
  lastSentAt: number;
  timer: ReturnType<typeof setTimeout> | null;
};

export type RunnerHubDeps = {
  storage: DurableObjectStorage;
  getSockets: () => WebSocket[];
  acceptWebSocket: (ws: WebSocket, tags?: string[]) => void;
  workspace: () => string;
  content: R2Bucket;
  chargeMessages: (count: number) => Promise<boolean>;
  chargeWrite: (bytes: number, fileDelta: number) => Promise<boolean>;
  onTurnDone?: (event: {
    chatId: string;
    jobId: string;
    opencodeSessionId: string | null;
    text: string;
    toolEvents: ToolEvent[];
  }) => Promise<void | { error?: string }> | void | { error?: string };
  onTurnError?: (event: {
    chatId: string;
    jobId: string;
    error: string;
  }) => Promise<void> | void;
};

const JOB_PREFIX = "rjob:";
const CHAT_PREFIX = "chat:";
const CHAT_AFFINITY_PREFIX = "raff:chat:";
const SESSION_AFFINITY_PREFIX = "raff:ses:";
const RUNNER_ID_RE = /^[A-Za-z0-9._:-]{1,64}$/;
const CHUNK_THROTTLE_MS = 400;

export const isRunnerAttachment = (att: unknown): att is RunnerAttachment =>
  typeof att === "object" &&
  att !== null &&
  (att as { role?: unknown }).role === "runner";

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const asStr = (v: unknown): string | null =>
  typeof v === "string" && v.length > 0 ? v : null;

const asToolEvents = (v: unknown): ToolEvent[] => {
  if (!Array.isArray(v)) return [];
  const out: ToolEvent[] = [];
  for (const item of v) {
    if (!isObj(item)) continue;
    const tool = asStr(item["tool"]);
    if (tool === null) continue;
    const ev: ToolEvent = { tool };
    const id = asStr(item["id"]);
    if (id !== null) ev.id = id;
    const status = asStr(item["status"]);
    if (status !== null) ev.status = status;
    const title = asStr(item["title"]);
    if (title !== null) ev.title = title;
    if ("input" in item) ev.input = item["input"];
    if (typeof item["output"] === "string") ev.output = item["output"];
    out.push(ev);
  }
  return out;
};

export class RunnerHub {
  private readonly deps: RunnerHubDeps;
  private readonly chunkBuffers = new Map<string, ChunkBuffer>();

  constructor(deps: RunnerHubDeps) {
    this.deps = deps;
  }

  private runnerSockets(): WebSocket[] {
    return this.deps.getSockets().filter((ws) => isRunnerAttachment(ws.deserializeAttachment()));
  }

  private presenceSockets(): WebSocket[] {
    return this.deps.getSockets().filter((ws) => !isRunnerAttachment(ws.deserializeAttachment()));
  }

  async status(): Promise<RunnerStatus> {
    const runners = this.runnerSockets();
    if (runners.length === 0) {
      return { online: false, connectedAt: null, activeJobId: null, runners: [] };
    }
    const runnersList: Array<{ runnerId: string; connectedAt: number; activeJobId: string | null }> = [];
    let chosen: RunnerAttachment | null = null;
    for (const ws of runners) {
      const att = ws.deserializeAttachment() as RunnerAttachment | null;
      if (att === null) continue;
      runnersList.push({
        runnerId: att.runnerId,
        connectedAt: att.connectedAt,
        activeJobId: att.activeJobId,
      });
      const attBusy = att.activeJobId !== null;
      const chosenBusy = chosen !== null && chosen.activeJobId !== null;
      if (
        chosen === null ||
        (attBusy && !chosenBusy) ||
        (attBusy === chosenBusy && att.connectedAt >= chosen.connectedAt)
      ) {
        chosen = att;
      }
    }
    runnersList.sort((a, b) => a.connectedAt - b.connectedAt);
    if (chosen === null) {
      return { online: false, connectedAt: null, activeJobId: null, runners: [] };
    }
    return {
      online: true,
      connectedAt: chosen.connectedAt,
      activeJobId: chosen.activeJobId,
      runners: runnersList,
    };
  }

  async handleUpgrade(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("expected a websocket upgrade", { status: 426 });
    }
    const url = new URL(request.url);
    const rawRunnerId = url.searchParams.get("runnerId")?.trim() ?? "";
    const runnerId = RUNNER_ID_RE.test(rawRunnerId)
      ? rawRunnerId
      : `runner-${crypto.randomUUID().slice(0, 8)}`;
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.deps.acceptWebSocket(server, ["runner"]);
    const attachment: RunnerAttachment = {
      role: "runner",
      runnerId,
      connectedAt: Date.now(),
      activeJobId: null,
    };
    server.serializeAttachment(attachment);
    const st = await this.status();
    await this.broadcastPresence({
      type: "runner_status",
      online: st.online,
      connectedAt: st.connectedAt,
      activeJobId: st.activeJobId,
    });
    await this.dispatchNext();
    return new Response(null, { status: 101, webSocket: client });
  }

  private async recordAffinity(
    runnerId: string,
    chatId: string,
    opencodeSessionId?: string | null,
  ): Promise<void> {
    await this.deps.storage.put<string>(`${CHAT_AFFINITY_PREFIX}${chatId}`, runnerId);
    if (typeof opencodeSessionId === "string" && opencodeSessionId.length > 0) {
      await this.deps.storage.put<string>(
        `${SESSION_AFFINITY_PREFIX}${opencodeSessionId}`,
        runnerId,
      );
    }
  }

  private async preferredRunnerFor(job: TurnJob): Promise<string | null> {
    if (typeof job.opencodeSessionId === "string" && job.opencodeSessionId.length > 0) {
      const bySession = await this.deps.storage.get<string>(
        `${SESSION_AFFINITY_PREFIX}${job.opencodeSessionId}`,
      );
      if (typeof bySession === "string" && bySession.length > 0) return bySession;
    }
    const byChat = await this.deps.storage.get<string>(`${CHAT_AFFINITY_PREFIX}${job.chatId}`);
    if (typeof byChat === "string" && byChat.length > 0) return byChat;
    if (
      job.isForkFirstTurn === true &&
      typeof job.parentSessionId === "string" &&
      job.parentSessionId.length > 0
    ) {
      const byParent = await this.deps.storage.get<string>(
        `${SESSION_AFFINITY_PREFIX}${job.parentSessionId}`,
      );
      if (typeof byParent === "string" && byParent.length > 0) return byParent;
    }
    return null;
  }

  async enqueueJob(job: TurnJob): Promise<{ ok: true; job: TurnJob; dispatched: boolean }> {
    const record: StoredJob = {
      job,
      status: "queued",
      enqueuedAt: job.createdAt ?? Date.now(),
    };
    await this.deps.storage.put<StoredJob>(`${JOB_PREFIX}${job.jobId}`, record);
    const dispatched = await this.dispatchNext();
    return { ok: true, job, dispatched };
  }

  async dispatchNext(exclude?: WebSocket): Promise<boolean> {
    const runners = this.runnerSockets().filter((ws) => ws !== exclude);
    if (runners.length === 0) return false;

    const connectedRunnerIds = new Set<string>();
    const idleRunners: Array<{ ws: WebSocket; att: RunnerAttachment }> = [];
    for (const ws of runners) {
      const att = ws.deserializeAttachment() as RunnerAttachment | null;
      if (att === null) continue;
      connectedRunnerIds.add(att.runnerId);
      if (att.activeJobId === null) {
        idleRunners.push({ ws, att });
      }
    }
    if (idleRunners.length === 0) return false;
    idleRunners.sort((a, b) => a.att.connectedAt - b.att.connectedAt);

    const stored = await this.deps.storage.list<StoredJob>({ prefix: JOB_PREFIX });
    const queued = [...stored.values()]
      .filter((entry) => entry.status === "queued")
      .sort((a, b) => a.enqueuedAt - b.enqueuedAt);

    let dispatchedAny = false;
    for (const entry of queued) {
      if (idleRunners.length === 0) break;
      const preferredId = await this.preferredRunnerFor(entry.job);
      let chosenIdx = -1;
      if (preferredId !== null) {
        for (let i = idleRunners.length - 1; i >= 0; i -= 1) {
          const candidate = idleRunners[i];
          if (candidate !== undefined && candidate.att.runnerId === preferredId) {
            chosenIdx = i;
            break;
          }
        }
        if (chosenIdx === -1) {
          if (connectedRunnerIds.has(preferredId)) {
            continue;
          }
          chosenIdx = 0;
        }
      } else {
        chosenIdx = 0;
      }

      const picked = idleRunners.splice(chosenIdx, 1)[0];
      if (picked === undefined) break;

      const updatedJob: StoredJob = { ...entry, status: "running" };
      await this.deps.storage.put<StoredJob>(`${JOB_PREFIX}${entry.job.jobId}`, updatedJob);

      const updatedAtt: RunnerAttachment = {
        ...picked.att,
        activeJobId: entry.job.jobId,
      };
      picked.ws.serializeAttachment(updatedAtt);

      try {
        picked.ws.send(JSON.stringify({ type: "job", job: entry.job }));
        await this.recordAffinity(
          picked.att.runnerId,
          entry.job.chatId,
          entry.job.opencodeSessionId,
        );
        dispatchedAny = true;
      } catch {
        await this.deps.storage.put<StoredJob>(`${JOB_PREFIX}${entry.job.jobId}`, entry);
        picked.ws.serializeAttachment({ ...picked.att, activeJobId: null });
      }
    }
    return dispatchedAny;
  }

  async handleMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const raw = typeof message === "string" ? message : new TextDecoder().decode(message);
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    if (!isObj(parsed)) return;

    const type = asStr(parsed["type"]);
    if (type === null) return;

    if (type === "claim" || type === "ready") {
      await this.dispatchNext();
      return;
    }

    const chatId = asStr(parsed["chatId"]);
    const jobId = asStr(parsed["jobId"]);
    if (chatId === null || jobId === null) return;

    if (type === "chunk") {
      const text = typeof parsed["text"] === "string" ? parsed["text"] : "";
      const toolEvents = asToolEvents(parsed["toolEvents"]);
      await this.handleChunk(chatId, jobId, text, toolEvents);
      return;
    }

    if (type === "done") {
      const opencodeSessionId = asStr(parsed["opencodeSessionId"]);
      const text = typeof parsed["text"] === "string" ? parsed["text"] : "";
      const toolEvents = asToolEvents(parsed["toolEvents"]);
      await this.handleDone(ws, chatId, jobId, opencodeSessionId, text, toolEvents);
      return;
    }

    if (type === "error") {
      const error = asStr(parsed["error"]) ?? "runner execution failed";
      await this.handleError(ws, chatId, jobId, error);
    }
  }

  async handleClose(ws: WebSocket): Promise<void> {
    const att = ws.deserializeAttachment() as RunnerAttachment | null;
    if (att !== null && att.activeJobId !== null) {
      const activeJobId = att.activeJobId;
      ws.serializeAttachment({ ...att, activeJobId: null });
      const stored = await this.deps.storage.get<StoredJob>(`${JOB_PREFIX}${activeJobId}`);
      await this.deps.storage.delete(`${JOB_PREFIX}${activeJobId}`);
      if (stored !== undefined) {
        this.clearChunkBuffer(stored.job.chatId);
        const errMsg = "runner disconnected during turn";
        try {
          if (this.deps.onTurnError !== undefined) {
            await this.deps.onTurnError({
              chatId: stored.job.chatId,
              jobId: activeJobId,
              error: errMsg,
            });
          } else {
            await this.failChatState(stored.job.chatId, errMsg);
          }
        } catch {
          // best effort error state cleanup
        }
        await this.broadcastPresence({
          type: "chat_event",
          chatId: stored.job.chatId,
          event: "error",
          meta: { jobId: activeJobId, error: errMsg },
        });
      }
    }
    const remaining = this.runnerSockets().filter((s) => s !== ws);
    let chosen: RunnerAttachment | null = null;
    for (const s of remaining) {
      const other = s.deserializeAttachment() as RunnerAttachment | null;
      if (other === null) continue;
      const otherBusy = other.activeJobId !== null;
      const chosenBusy = chosen !== null && chosen.activeJobId !== null;
      if (
        chosen === null ||
        (otherBusy && !chosenBusy) ||
        (otherBusy === chosenBusy && other.connectedAt >= chosen.connectedAt)
      ) {
        chosen = other;
      }
    }
    await this.broadcastPresence({
      type: "runner_status",
      online: chosen !== null,
      connectedAt: chosen?.connectedAt ?? null,
      activeJobId: chosen?.activeJobId ?? null,
    });
    await this.dispatchNext(ws);
  }

  private clearChunkBuffer(chatId: string): void {
    const existing = this.chunkBuffers.get(chatId);
    if (existing !== undefined) {
      if (existing.timer !== null) {
        clearTimeout(existing.timer);
      }
      this.chunkBuffers.delete(chatId);
    }
  }

  private async handleChunk(
    chatId: string,
    jobId: string,
    text: string,
    toolEvents: ToolEvent[],
  ): Promise<void> {
    if (text.length === 0 && toolEvents.length === 0) return;

    let buf = this.chunkBuffers.get(chatId);
    if (buf !== undefined && buf.jobId !== jobId) {
      this.clearChunkBuffer(chatId);
      buf = undefined;
    }

    if (buf === undefined) {
      buf = {
        jobId,
        text: "",
        toolEvents: [],
        lastSentAt: 0,
        timer: null,
      };
      this.chunkBuffers.set(chatId, buf);
    }

    buf.text += text;
    if (toolEvents.length > 0) {
      buf.toolEvents.push(...toolEvents);
    }

    const now = Date.now();
    const elapsed = now - buf.lastSentAt;
    if (elapsed >= CHUNK_THROTTLE_MS) {
      await this.flushChunk(chatId);
    } else if (buf.timer === null) {
      const delay = Math.max(10, CHUNK_THROTTLE_MS - elapsed);
      buf.timer = setTimeout(() => {
        void this.flushChunk(chatId);
      }, delay);
    }
  }

  private async flushChunk(chatId: string): Promise<void> {
    const buf = this.chunkBuffers.get(chatId);
    if (buf === undefined) return;
    if (buf.timer !== null) {
      clearTimeout(buf.timer);
      buf.timer = null;
    }
    if (buf.text.length === 0 && buf.toolEvents.length === 0) return;

    const text = buf.text;
    const toolEvents = buf.toolEvents;
    buf.text = "";
    buf.toolEvents = [];
    buf.lastSentAt = Date.now();

    await this.broadcastPresence({
      type: "chat_event",
      chatId,
      event: "chunk",
      meta: {
        jobId: buf.jobId,
        text,
        toolEvents,
      },
    });
  }

  private releaseRunnerSocket(ws: WebSocket, jobId: string): void {
    const att = ws.deserializeAttachment() as RunnerAttachment | null;
    if (att !== null && att.activeJobId === jobId) {
      ws.serializeAttachment({ ...att, activeJobId: null });
    }
  }

  private async handleDone(
    ws: WebSocket,
    chatId: string,
    jobId: string,
    opencodeSessionId: string | null,
    text: string,
    toolEvents: ToolEvent[],
  ): Promise<void> {
    this.clearChunkBuffer(chatId);
    const att = ws.deserializeAttachment() as RunnerAttachment | null;
    if (att !== null && typeof att.runnerId === "string" && att.runnerId.length > 0) {
      await this.recordAffinity(att.runnerId, chatId, opencodeSessionId);
    }
    this.releaseRunnerSocket(ws, jobId);
    await this.deps.storage.delete(`${JOB_PREFIX}${jobId}`);

    let persistError: string | null = null;
    try {
      if (this.deps.onTurnDone !== undefined) {
        const res = await this.deps.onTurnDone({
          chatId,
          jobId,
          opencodeSessionId,
          text,
          toolEvents,
        });
        if (res && typeof res.error === "string" && res.error.length > 0) {
          persistError = res.error;
        }
      } else {
        await this.finalizeChatState(chatId, jobId, opencodeSessionId, text, toolEvents);
      }
    } catch (err) {
      persistError = err instanceof Error ? err.message : "failed to persist turn";
      try {
        if (this.deps.onTurnError !== undefined) {
          await this.deps.onTurnError({ chatId, jobId, error: persistError });
        } else {
          await this.failChatState(chatId, persistError);
        }
      } catch {
        // best-effort fallback
      }
    }

    if (persistError !== null) {
      await this.broadcastPresence({
        type: "chat_event",
        chatId,
        event: "error",
        meta: {
          jobId,
          error: persistError,
        },
      });
    } else {
      await this.broadcastPresence({
        type: "chat_event",
        chatId,
        event: "done",
        meta: {
          jobId,
          opencodeSessionId,
          text,
          toolEvents,
        },
      });
    }

    await this.dispatchNext();
  }

  private async handleError(
    ws: WebSocket,
    chatId: string,
    jobId: string,
    error: string,
  ): Promise<void> {
    this.clearChunkBuffer(chatId);
    this.releaseRunnerSocket(ws, jobId);
    await this.deps.storage.delete(`${JOB_PREFIX}${jobId}`);

    try {
      if (this.deps.onTurnError !== undefined) {
        await this.deps.onTurnError({ chatId, jobId, error });
      } else {
        await this.failChatState(chatId, error);
      }
    } catch {
      // keep runner loop advancing even if error persistence fails
    }

    await this.broadcastPresence({
      type: "chat_event",
      chatId,
      event: "error",
      meta: {
        jobId,
        error,
      },
    });

    await this.dispatchNext();
  }

  private async finalizeChatState(
    chatId: string,
    jobId: string,
    opencodeSessionId: string | null,
    text: string,
    toolEvents: ToolEvent[],
  ): Promise<void> {
    const now = Date.now();
    const chatKey = `${CHAT_PREFIX}${chatId}`;
    const existing = await this.deps.storage.get<Record<string, unknown>>(chatKey);
    if (existing !== undefined && isObj(existing)) {
      const next: Record<string, unknown> = {
        ...existing,
        status: "idle",
        error: null,
        activeJobId: null,
        turnHolder: null,
        turnLeaseExpiresAt: null,
        updatedAt: now,
      };
      if (opencodeSessionId !== null) {
        next["opencodeSessionId"] = opencodeSessionId;
      }
      await this.deps.storage.put(chatKey, next);
    }

    const r2Key = `${this.deps.workspace()}/_chats/${chatId}.json`;
    const obj = await this.deps.content.get(r2Key);
    if (obj !== null) {
      try {
        const parsed: unknown = await obj.json();
        if (isObj(parsed) && Array.isArray(parsed["messages"])) {
          const messages = parsed["messages"] as unknown[];
          const alreadyExists = messages.some(
            (m) => isObj(m) && m["jobId"] === jobId && m["role"] === "assistant",
          );
          if (!alreadyExists) {
            messages.push({
              id: `asst_${jobId}`,
              jobId,
              role: "assistant",
              content: text,
              text,
              opencodeSessionId,
              toolEvents,
              createdAt: now,
            });
          }
          parsed["updatedAt"] = now;
          if (opencodeSessionId !== null) {
            parsed["opencodeSessionId"] = opencodeSessionId;
          }
          const encoded = JSON.stringify(parsed);
          const bytes = new TextEncoder().encode(encoded).byteLength;
          const ok = await this.deps.chargeWrite(bytes, 0);
          if (ok) {
            await this.deps.content.put(r2Key, encoded, {
              httpMetadata: { contentType: "application/json; charset=utf-8" },
            });
          }
        }
      } catch {
        // leave malformed R2 transcript untouched
      }
    }
  }

  private async failChatState(chatId: string, error: string): Promise<void> {
    const chatKey = `${CHAT_PREFIX}${chatId}`;
    const existing = await this.deps.storage.get<Record<string, unknown>>(chatKey);
    if (existing !== undefined && isObj(existing)) {
      await this.deps.storage.put(chatKey, {
        ...existing,
        status: "error",
        error,
        activeJobId: null,
        turnHolder: null,
        turnLeaseExpiresAt: null,
        updatedAt: Date.now(),
      });
    }
  }

  private async broadcastPresence(message: ChatEventMessage | RunnerStatusMessage): Promise<void> {
    const targets = this.presenceSockets();
    if (targets.length === 0) return;
    const charged = await this.deps.chargeMessages(targets.length);
    if (!charged) return;
    const payload = JSON.stringify(message);
    for (const ws of targets) {
      try {
        ws.send(payload);
      } catch {
        // socket already closed
      }
    }
  }
}
