import { DurableObject } from "cloudflare:workers";
import { parseLimits, type Limits } from "./meter";
import type { Env } from "./env";
import {
  RunnerHub,
  isRunnerAttachment,
  type RunnerStatus,
  type TurnJob,
} from "./runner-hub";
import { ChatStore, handleChatHttp } from "./chats";
import { PRESENCE_PAGE } from "./ui";
import { buildZip, parseZip, isSafeZipPath } from "./zip";
import {
  LINK_KEY_PREFIX,
  MEMBER_KEY_PREFIX,
  detectWorkspaceContext,
  generateInviteToken,
  hashInviteToken,
  isMemberRole,
  isValidLinkAlias,
  isValidWorkspaceName,
  toMemberView,
  type MemberRecord,
  type MemberRole,
  type MemberView,
  type WorkspaceContext,
  type WorkspaceLink,
} from "./workspace-extras";

export type LeaseGranted = {
  ok: true;
  etag: string | null;
  version: number;
  expiresAt: number;
};

export type LeaseHeld = {
  ok: false;
  reason: "held";
  holder: string;
  expiresAt: number;
};

export type LeaseResult = LeaseGranted | LeaseHeld;

export type WriteRefused = {
  ok: false;
  reason: "no-lease" | "held-by-other" | "stale" | "too-large" | "quota";
  holder: string | null;
  expiresAt: number | null;
  currentEtag: string | null;
  currentVersion: number;
};

export type WriteCommitted = {
  ok: true;
  etag: string;
  version: number;
};

export type WriteResult = WriteCommitted | WriteRefused;

export type FileRecord = {
  path: string;
  etag: string;
  size: number;
  version: number;
  holder: string | null;
  leaseExpiresAt: number | null;
};

export type FileView = {
  path: string;
  etag: string;
  size: number;
  version: number;
  holder: string | null;
};

export type ChangeEntry = {
  seq: number;
  op: "write" | "delete";
  path: string;
  etag: string | null;
  size: number;
  version: number;
  at: number;
  holder: string;
};

export type ChangePage = {
  entries: ChangeEntry[];
  head: number;
  hasMore: boolean;
  resync: boolean;
  oldestRetained: number;
  readBudgetExhausted: boolean;
};

export type ContentView = {
  path: string;
  content: string;
  etag: string;
  version: number;
};

export type PresenceEntry = {
  id: string;
  name: string;
  focus: string | null;
  since: number;
};

export type RosterMessage = {
  type: "roster";
  members: PresenceEntry[];
};

const LEASE_MIN_MS = 1_000;
const LEASE_MAX_MS = 300_000;
const LEASE_KEY_PREFIX = "f:";
const LOG_KEY_PREFIX = "log:";
const HEAD_KEY = "head";
const MAX_BODY_BYTES = 600_000;
const MAX_CHANGE_PAGE = 200;
const READ_BATCH = 10;

const logKey = (seq: number): string => `${LOG_KEY_PREFIX}${String(seq).padStart(12, "0")}`;

const keyFor = (path: string): string => `${LEASE_KEY_PREFIX}${path}`;

const digest = async (content: string): Promise<string> => {
  const bytes = new TextEncoder().encode(content);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(hash)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .slice(0, 16)
    .join("");
};

const clampTtl = (ttlMs: number): number =>
  Math.min(LEASE_MAX_MS, Math.max(LEASE_MIN_MS, Math.trunc(ttlMs)));

const stillHeld = (rec: FileRecord | undefined, now: number): boolean =>
  rec !== undefined &&
  rec.holder !== null &&
  rec.leaseExpiresAt !== null &&
  rec.leaseExpiresAt > now;

const blobKey = (workspace: string, path: string): string => `${workspace}/${path}`;

const tooLargeRefusal = (): WriteRefused => ({
  ok: false,
  reason: "too-large",
  holder: null,
  expiresAt: null,
  currentEtag: null,
  currentVersion: 0,
});

export class Workspace extends DurableObject<Env> {
  private readsThisMinute = 0;
  private readMinute = 0;
  private pendingReads = 0;

  private get state(): DurableObjectState {
    return this.ctx;
  }

  private workspace(): string {
    const name = this.state.id.name;
    if (name === undefined) {
      throw new Error("durable object is not bound to a workspace name");
    }
    return name;
  }

  private limits(): Limits {
    return parseLimits(this.env.GUARDRAILS);
  }

  private async chargeWrite(bytes: number, fileDelta: number): Promise<WriteRefused | null> {
    const charge = await this.env.METER.getByName("account").chargeWrite(
      this.workspace(),
      bytes,
      fileDelta,
    );
    if (charge.ok) return null;
    return {
      ok: false,
      reason: "quota",
      holder: null,
      expiresAt: null,
      currentEtag: null,
      currentVersion: 0,
    };
  }

  private async pruneLog(head: number): Promise<void> {
    const limits = this.limits();
    const oldest = (await this.state.storage.get<number>("oldest")) ?? 1;
    const target = head - limits.maxLogEntries + 1;
    for (let seq = oldest; seq < target; seq += 1) {
      await this.state.storage.delete(logKey(seq));
    }
    if (target > oldest) {
      await this.state.storage.put<number>("oldest", target);
    }
  }

  async lease(path: string, holder: string, ttlMs: number): Promise<LeaseResult> {
    const now = Date.now();
    const rec = await this.state.storage.get<FileRecord>(keyFor(path));

    if (stillHeld(rec, now) && rec !== undefined && rec.holder !== holder) {
      return {
        ok: false,
        reason: "held",
        holder: rec.holder ?? "",
        expiresAt: rec.leaseExpiresAt ?? 0,
      };
    }

    const expiresAt = now + clampTtl(ttlMs);
    await this.state.storage.put<FileRecord>(keyFor(path), {
      path,
      etag: rec?.etag ?? "",
      size: rec?.size ?? 0,
      version: rec?.version ?? 0,
      holder,
      leaseExpiresAt: expiresAt,
    });

    return {
      ok: true,
      etag: rec?.etag ? rec.etag : null,
      version: rec?.version ?? 0,
      expiresAt,
    };
  }

  async release(path: string, holder: string): Promise<{ ok: boolean }> {
    const rec = await this.state.storage.get<FileRecord>(keyFor(path));
    if (rec === undefined || rec.holder !== holder) {
      return { ok: false };
    }
    await this.state.storage.put<FileRecord>(keyFor(path), {
      ...rec,
      holder: null,
      leaseExpiresAt: null,
    });
    return { ok: true };
  }

  async read(path: string): Promise<FileView | null> {
    const rec = await this.state.storage.get<FileRecord>(keyFor(path));
    if (rec === undefined || rec.version === 0) {
      return null;
    }
    return {
      path: rec.path,
      etag: rec.etag,
      size: rec.size,
      version: rec.version,
      holder: stillHeld(rec, Date.now()) ? rec.holder : null,
    };
  }

  async write(
    path: string,
    holder: string,
    expectedEtag: string | null,
    content: string,
  ): Promise<WriteResult> {
    const size = new TextEncoder().encode(content).byteLength;
    if (size > this.limits().maxFileBytes) {
      return tooLargeRefusal();
    }
    const now = Date.now();
    const rec = await this.state.storage.get<FileRecord>(keyFor(path));
    const currentEtag = rec?.etag ? rec.etag : null;
    const currentVersion = rec?.version ?? 0;
    const held = stillHeld(rec, now);

    const refuse = (reason: WriteRefused["reason"]): WriteRefused => ({
      ok: false,
      reason,
      holder: held && rec !== undefined ? rec.holder : null,
      expiresAt: held && rec !== undefined ? rec.leaseExpiresAt : null,
      currentEtag,
      currentVersion,
    });

    if (rec === undefined || rec.holder === null || !held) {
      return refuse("no-lease");
    }
    if (rec.holder !== holder) {
      return refuse("held-by-other");
    }
    if (currentEtag !== expectedEtag) {
      return refuse("stale");
    }

    const etag = await digest(content);
    const version = currentVersion + 1;
    const head = (await this.state.storage.get<number>(HEAD_KEY)) ?? 0;
    const seq = head + 1;
    const workspace = this.workspace();

    const fileDelta = currentVersion === 0 ? 1 : 0;
    const byteDelta = size - (rec?.size ?? 0);
    const charged = await this.chargeWrite(byteDelta, fileDelta);
    if (charged !== null) {
      return charged;
    }

    try {
      await this.env.CONTENT.put(blobKey(workspace, path), content, {
        httpMetadata: { contentType: "text/plain; charset=utf-8" },
        customMetadata: { etag, version: String(version) },
      });
    } catch (error) {
      await this.env.METER.getByName("account").chargeDelete(workspace, byteDelta, fileDelta);
      throw error;
    }

    await this.state.storage.put<ChangeEntry>(logKey(seq), {
      seq,
      op: "write",
      path,
      etag,
      size,
      version,
      at: now,
      holder,
    });
    await this.state.storage.put<number>(HEAD_KEY, seq);
    await this.state.storage.put<FileRecord>(keyFor(path), {
      path,
      etag,
      size,
      version,
      holder,
      leaseExpiresAt: rec.leaseExpiresAt,
    });
    await this.pruneLog(seq);

    return { ok: true, etag, version };
  }

  async remove(path: string, holder: string): Promise<WriteResult> {
    const now = Date.now();
    const rec = await this.state.storage.get<FileRecord>(keyFor(path));
    const currentEtag = rec?.etag ? rec.etag : null;
    const currentVersion = rec?.version ?? 0;
    const held = stillHeld(rec, now);

    const refuse = (reason: WriteRefused["reason"]): WriteRefused => ({
      ok: false,
      reason,
      holder: held && rec !== undefined ? rec.holder : null,
      expiresAt: held && rec !== undefined ? rec.leaseExpiresAt : null,
      currentEtag,
      currentVersion,
    });

    if (rec === undefined || rec.holder === null || !held) {
      return refuse("no-lease");
    }
    if (rec.holder !== holder) {
      return refuse("held-by-other");
    }

    const head = (await this.state.storage.get<number>(HEAD_KEY)) ?? 0;
    const seq = head + 1;
    const workspace = this.workspace();

    await this.env.CONTENT.delete(blobKey(workspace, path));
    await this.env.METER.getByName("account").chargeDelete(workspace, rec.size);
    await this.state.storage.put<ChangeEntry>(logKey(seq), {
      seq,
      op: "delete",
      path,
      etag: null,
      size: 0,
      version: currentVersion,
      at: now,
      holder,
    });
    await this.state.storage.put<number>(HEAD_KEY, seq);
    await this.state.storage.delete(keyFor(path));

    return { ok: true, etag: "", version: currentVersion };
  }

  async content(path: string): Promise<ContentView | null> {
    const rec = await this.state.storage.get<FileRecord>(keyFor(path));
    if (rec === undefined || rec.version === 0) {
      return null;
    }
    const object = await this.env.CONTENT.get(blobKey(this.workspace(), path));
    if (object === null) {
      return null;
    }
    return {
      path,
      content: await object.text(),
      etag: rec.etag,
      version: rec.version,
    };
  }

  async changes(since: number, limit: number): Promise<ChangePage> {
    const head = (await this.state.storage.get<number>(HEAD_KEY)) ?? 0;
    const oldest = (await this.state.storage.get<number>("oldest")) ?? 1;
    const capped = Math.min(Math.max(limit, 1), MAX_CHANGE_PAGE);
    const listed = await this.state.storage.list<ChangeEntry>({
      prefix: LOG_KEY_PREFIX,
      startAfter: logKey(since),
      limit: capped + 1,
    });
    const values = [...listed.values()];
    const hasMore = values.length > capped;
    return {
      entries: values.slice(0, capped),
      head,
      hasMore,
      resync: since < oldest - 1,
      oldestRetained: oldest,
      readBudgetExhausted: false,
    };
  }

  async gateRead(): Promise<boolean> {
    if (!this.takeReadToken()) return false;
    return this.chargeReads();
  }

  private takeReadToken(): boolean {
    const now = Date.now();
    const minute = Math.floor(now / 60_000);
    if (this.readMinute !== minute) {
      this.readMinute = minute;
      this.readsThisMinute = 0;
    }
    if (this.readsThisMinute >= this.limits().maxReadsPerMinute) {
      return false;
    }
    this.readsThisMinute += 1;
    return true;
  }

  private async chargeReads(): Promise<boolean> {
    this.pendingReads += 1;
    if (this.pendingReads < READ_BATCH) {
      return true;
    }
    const batch = this.pendingReads;
    this.pendingReads = 0;
    const charge = await this.env.METER.getByName("account").chargeReads(this.workspace(), batch);
    return charge.ok;
  }

  async list(): Promise<FileView[]> {
    const entries = await this.state.storage.list<FileRecord>({
      prefix: LEASE_KEY_PREFIX,
    });
    const now = Date.now();
    return [...entries.values()]
      .filter((rec) => rec.version > 0)
      .map((rec) => ({
        path: rec.path,
        etag: rec.etag,
        size: rec.size,
        version: rec.version,
        holder: stillHeld(rec, now) ? rec.holder : null,
      }))
      .sort((a, b) => a.path.localeCompare(b.path));
  }

  private runnerHub?: RunnerHub;
  private chatStoreInstance?: ChatStore;

  private get chatStore(): ChatStore {
    if (this.chatStoreInstance === undefined) {
      this.chatStoreInstance = new ChatStore(this.state, this.env, this.workspace(), (payload) => {
        if (
          typeof payload === "object" &&
          payload !== null &&
          (payload as { event?: unknown }).event === "updated"
        ) {
          this.broadcastJson(payload);
        }
      });
    }
    return this.chatStoreInstance;
  }

  private get hub(): RunnerHub {
    if (this.runnerHub === undefined) {
      this.runnerHub = new RunnerHub({
        storage: this.state.storage,
        getSockets: () => this.state.getWebSockets(),
        acceptWebSocket: (ws, tags) => this.state.acceptWebSocket(ws, tags),
        workspace: () => this.workspace(),
        content: this.env.CONTENT,
        chargeMessages: async (count) => {
          const res = await this.env.METER.getByName("account").chargeMessages(count);
          return res.ok;
        },
        chargeWrite: async (bytes, fileDelta) => {
          const res = await this.env.METER.getByName("account").chargeWrite(
            this.workspace(),
            bytes,
            fileDelta,
          );
          return res.ok;
        },
        onTurnDone: async (event) => {
          const meta = await this.chatStore.completeTurn({
            chatId: event.chatId,
            jobId: event.jobId,
            opencodeSessionId: event.opencodeSessionId,
            text: event.text,
            toolEvents: event.toolEvents.map((ev) => ({
              kind: ev.status ?? "tool",
              label: ev.title ?? ev.tool,
            })),
          });
          if (meta !== null && meta.status === "error" && typeof meta.error === "string") {
            return { error: meta.error };
          }
        },
        onTurnError: async (event) => {
          await this.chatStore.failTurn({
            chatId: event.chatId,
            jobId: event.jobId,
            error: event.error,
          });
        },
      });
    }
    return this.runnerHub;
  }

  async runnerStatus(): Promise<RunnerStatus> {
    return this.hub.status();
  }

  async enqueueRunnerJob(job: TurnJob): Promise<{ ok: true; job: TurnJob; dispatched: boolean }> {
    return this.hub.enqueueJob(job);
  }

  async workspaceContext(): Promise<WorkspaceContext> {
    const files = await this.list();
    return detectWorkspaceContext(files.map((f) => f.path));
  }

  async listMembers(): Promise<MemberView[]> {
    const map = await this.state.storage.list<MemberRecord>({ prefix: MEMBER_KEY_PREFIX });
    const now = Date.now();
    return [...map.values()]
      .map((rec) => toMemberView(rec, now))
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  async createInvite(
    name: string,
    role: MemberRole,
    ttlMs: number | null,
  ): Promise<{ member: MemberView; token: string }> {
    const now = Date.now();
    const id = crypto.randomUUID();
    const token = generateInviteToken();
    const tokenHash = await hashInviteToken(token);
    const expiresAt = ttlMs !== null && ttlMs > 0 ? now + Math.min(ttlMs, 90 * 86_400_000) : null;
    const record: MemberRecord = {
      id,
      name,
      role,
      tokenHash,
      createdAt: now,
      expiresAt,
    };
    await this.state.storage.put<MemberRecord>(`${MEMBER_KEY_PREFIX}${id}`, record);
    return { member: toMemberView(record, now), token };
  }

  async revokeMember(id: string): Promise<{ ok: boolean }> {
    const deleted = await this.state.storage.delete(`${MEMBER_KEY_PREFIX}${id}`);
    return { ok: deleted };
  }

  async listLinks(): Promise<WorkspaceLink[]> {
    const map = await this.state.storage.list<WorkspaceLink>({ prefix: LINK_KEY_PREFIX });
    return [...map.values()].sort((a, b) => a.alias.localeCompare(b.alias));
  }

  async resolveLink(ref: string): Promise<WorkspaceLink | null> {
    const links = await this.listLinks();
    return links.find((l) => l.alias === ref) ?? links.find((l) => l.target === ref) ?? null;
  }

  async addLink(
    target: string,
    alias: string | null,
  ): Promise<{ ok: true; link: WorkspaceLink } | { ok: false; error: string; status: number }> {
    if (!isValidWorkspaceName(target)) {
      return { ok: false, error: "invalid target workspace name", status: 400 };
    }
    if (target === this.workspace()) {
      return { ok: false, error: "cannot link workspace to itself", status: 400 };
    }
    const resolvedAlias = alias ?? target;
    if (!isValidLinkAlias(resolvedAlias)) {
      return { ok: false, error: "invalid link alias", status: 400 };
    }
    const existing = await this.listLinks();
    const collision = existing.find((l) => l.alias === resolvedAlias && l.target !== target);
    if (collision !== undefined) {
      return { ok: false, error: "link alias already in use", status: 409 };
    }
    const link: WorkspaceLink = {
      target,
      alias: resolvedAlias,
      createdAt: Date.now(),
    };
    await this.state.storage.put<WorkspaceLink>(`${LINK_KEY_PREFIX}${target}`, link);
    return { ok: true, link };
  }

  async removeLink(target: string): Promise<{ ok: boolean }> {
    const deleted = await this.state.storage.delete(`${LINK_KEY_PREFIX}${target}`);
    return { ok: deleted };
  }

  async verifyMemberToken(token: string): Promise<MemberView | null> {
    const tokenHash = await hashInviteToken(token);
    const map = await this.state.storage.list<MemberRecord>({ prefix: MEMBER_KEY_PREFIX });
    const now = Date.now();
    for (const rec of map.values()) {
      if (rec.tokenHash === tokenHash) {
        if (rec.expiresAt !== null && rec.expiresAt <= now) return null;
        return toMemberView(rec, now);
      }
    }
    return null;
  }

  async exportFiles(): Promise<Array<{ path: string; content: string }>> {
    const files = await this.list();
    const out: Array<{ path: string; content: string }> = [];
    for (const file of files) {
      const view = await this.content(file.path);
      if (view !== null) {
        out.push({ path: view.path, content: view.content });
      }
    }
    return out;
  }

  async importFiles(
    items: Array<{ path: string; content: string }>,
    holder: string,
  ): Promise<{ ok: true; imported: number; paths: string[] } | { ok: false; error: string; status: number; path?: string }> {
    const importedPaths: string[] = [];
    for (const item of items) {
      if (!isSafeZipPath(item.path)) {
        return { ok: false, error: `unsafe path: ${item.path}`, status: 400, path: item.path };
      }
      const leased = await this.lease(item.path, holder, 30_000);
      if (!leased.ok) {
        return { ok: false, error: `path leased by ${leased.holder}: ${item.path}`, status: 409, path: item.path };
      }
      const written = await this.write(item.path, holder, leased.etag, item.content);
      await this.release(item.path, holder);
      if (!written.ok) {
        const status = written.reason === "too-large" ? 413 : written.reason === "quota" ? 429 : 409;
        return { ok: false, error: `${written.reason}: ${item.path}`, status, path: item.path };
      }
      importedPaths.push(item.path);
    }
    return { ok: true, imported: importedPaths.length, paths: importedPaths };
  }

  async roster(): Promise<PresenceEntry[]> {
    return this.members();
  }

  private presenceSockets(): WebSocket[] {
    return this.state
      .getWebSockets()
      .filter((ws) => !isRunnerAttachment(ws.deserializeAttachment()));
  }

  private members(exclude?: WebSocket): PresenceEntry[] {
    return this.state
      .getWebSockets()
      .filter((ws) => ws !== exclude)
      .map((ws) => ws.deserializeAttachment() as PresenceEntry | { role: string } | null)
      .filter((entry): entry is PresenceEntry => entry !== null && !isRunnerAttachment(entry));
  }

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.endsWith("/runner")) {
      return this.hub.handleUpgrade(request);
    }
    const parts = url.pathname.split("/").filter((p) => p.length > 0);
    const action = parts.slice(2).join("/");
    if (
      (action === "chats" && request.method === "GET") ||
      (action === "chat" && (request.method === "GET" || request.method === "POST")) ||
      (action === "chat/turn" && request.method === "POST")
    ) {
      const chatRes = await handleChatHttp(request, this.chatStore, action, url);
      if (chatRes !== null) {
        if (action === "chat/turn" && request.method === "POST" && chatRes.ok) {
          const cloned = chatRes.clone();
          const payload = (await cloned.json()) as { job?: TurnJob };
          if (payload.job !== undefined) {
            await this.hub.enqueueJob(payload.job);
          }
        }
        return chatRes;
      }
    }
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("expected a websocket upgrade", { status: 426 });
    }
    this.state.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    const id = crypto.randomUUID();
    const name = url.searchParams.get("name") ?? id.slice(0, 8);
    this.state.acceptWebSocket(server);
    server.serializeAttachment({ id, name, focus: null, since: Date.now() } satisfies PresenceEntry);
    this.broadcast();
    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (isRunnerAttachment(ws.deserializeAttachment())) {
      await this.hub.handleMessage(ws, message);
      return;
    }
    const text = typeof message === "string" ? message : new TextDecoder().decode(message);
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return;
    }
    if (typeof parsed !== "object" || parsed === null) return;
    const focus = (parsed as { focus?: unknown }).focus;
    if (typeof focus !== "string") return;
    const current = ws.deserializeAttachment() as PresenceEntry | null;
    if (current === null || isRunnerAttachment(current)) return;
    const next: PresenceEntry = { ...current, focus };
    ws.serializeAttachment(next);
    this.broadcast();
  }

  override async webSocketClose(ws: WebSocket): Promise<void> {
    if (isRunnerAttachment(ws.deserializeAttachment())) {
      await this.hub.handleClose(ws);
      return;
    }
    this.broadcast(ws);
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    if (isRunnerAttachment(ws.deserializeAttachment())) {
      await this.hub.handleClose(ws);
      return;
    }
    this.broadcast(ws);
  }

  private broadcastJson(message: unknown, exclude?: WebSocket): void {
    const sockets = this.presenceSockets().filter((ws) => ws !== exclude);
    if (sockets.length === 0) return;
    const payload = JSON.stringify(message);
    this.state.waitUntil(
      this.env.METER.getByName("account")
        .chargeMessages(sockets.length)
        .then((charge) => {
          if (!charge.ok) return;
          for (const ws of sockets) {
            try {
              ws.send(payload);
            } catch {
              // socket already closed
            }
          }
        }),
    );
  }

  private broadcast(exclude?: WebSocket): void {
    const members = this.members(exclude);
    this.broadcastJson({ type: "roster", members } satisfies RosterMessage, exclude);
  }
}

type Body = Record<string, unknown>;

const isBody = (value: unknown): value is Body =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const str = (body: Body, key: string): string | null => {
  const value = body[key];
  return typeof value === "string" && value.length > 0 ? value : null;
};

const pathOk = (path: string): boolean =>
  path.length > 0 &&
  !path.startsWith("/") &&
  !path.includes("..") &&
  path !== "_chats" &&
  !path.startsWith("_chats/") &&
  path !== "_linked" &&
  !path.startsWith("_linked/");

const num = (body: Body, key: string, fallback: number): number => {
  const value = body[key];
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
};

const qnum = (params: URLSearchParams, key: string, fallback: number): number => {
  const raw = params.get(key);
  if (raw === null) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
};

// Every workspace GET is charged a read token unless it is a live socket view.
const UNMETERED_GET_ACTIONS = new Set(["presence", "runner/status"]);

const CORS_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
  "access-control-allow-headers": "content-type, authorization",
};

const json = (payload: unknown, status = 200): Response =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json", ...CORS_HEADERS },
  });

const bad = (error: string, status = 400): Response => json({ error }, status);

type BodyRead = { ok: true; body: Body } | { ok: false; response: Response };

const readBody = async (request: Request): Promise<BodyRead> => {
  const declared = request.headers.get("content-length");
  if (declared !== null) {
    const length = Number(declared);
    if (Number.isFinite(length) && length > MAX_BODY_BYTES) {
      return { ok: false, response: json(tooLargeRefusal(), 413) };
    }
  }
  try {
    const parsed: unknown = await request.json();
    if (isBody(parsed)) return { ok: true, body: parsed };
  } catch {
    // fall through to the refusal below
  }
  return { ok: false, response: bad("json body required") };
};

export { Meter } from "./meter";
export type { Limits } from "./meter";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    let callerRole: MemberRole = "admin";
    const url = new URL(request.url);
    const parts = url.pathname.split("/").filter((p) => p.length > 0);
    const ws = parts[0] === "v1" ? parts[1] : undefined;

    if (env.LEASEBOX_TOKEN !== undefined && env.LEASEBOX_TOKEN.length > 0 && url.pathname.startsWith("/v1")) {
      const auth = request.headers.get("authorization") ?? "";
      const bearer = auth.startsWith("Bearer ") ? auth.slice(7) : "";
      const queryToken = url.searchParams.get("token") ?? "";
      const presented = bearer.length > 0 ? bearer : queryToken;
      if (presented === env.LEASEBOX_TOKEN) {
        callerRole = "admin";
      } else if (ws !== undefined && ws !== "__usage" && presented.startsWith("lbx_")) {
        const member = await env.WORKSPACE.getByName(ws).verifyMemberToken(presented);
        if (member === null) {
          return json({ error: "unauthorized" }, 401);
        }
        callerRole = member.role;
      } else {
        return json({ error: "unauthorized" }, 401);
      }
    }

    if (parts.length === 0 && request.method === "GET") {
      return new Response(PRESENCE_PAGE, {
        headers: { "content-type": "text/html; charset=utf-8", ...CORS_HEADERS },
      });
    }

    if (parts.length < 2 || parts[0] !== "v1") {
      return json({
        service: "leasebox",
        model: "one durable object per workspace; leases gate writes; etag gates staleness",
        routes: [
          "GET  /v1/:ws/files",
          "GET  /v1/:ws/file?path=",
          "GET  /v1/:ws/content?path=",
          "GET  /v1/:ws/context",
          "GET  /v1/:ws/export",
          "POST /v1/:ws/import",
          "POST /v1/:ws/clone   {target, holder?}",
          "GET  /v1/:ws/members",
          "POST /v1/:ws/invite  {name, role, ttlMs?}",
          "DEL  /v1/:ws/member  {id}",
          "GET  /v1/:ws/links",
          "POST /v1/:ws/link   {target, alias?}",
          "DEL  /v1/:ws/link   {target}",
          "GET  /v1/:ws/linked/:alias/files",
          "GET  /v1/:ws/linked/:alias/file?path=",
          "GET  /v1/:ws/linked/:alias/content?path=",
          "GET  /v1/:ws/changes?since=&limit=",
          "POST /v1/:ws/lease   {path, holder, ttlMs?}",
          "DEL  /v1/:ws/lease   {path, holder}",
          "PUT  /v1/:ws/file    {path, holder, expectedEtag, content}",
          "GET  /v1/:ws/chats",
          "GET  /v1/:ws/chat?id=",
          "POST /v1/:ws/chat    {author, title?, parentChatId?, upToTurn?}",
          "POST /v1/:ws/chat/turn {chatId, author, prompt, files?, agent?, model?}",
          "WS   /v1/:ws/runner",
          "GET  /v1/:ws/runner/status",
        ],
      });
    }

    if (ws === undefined) return bad("workspace required");

    if (ws === "__usage" && request.method === "GET") {
      const meter = env.METER.getByName("account");
      const usage = await meter.usage();
      const totals = await meter.workspaceTotals(url.searchParams.get("ws") ?? "");
      return json({
        limits: parseLimits(env.GUARDRAILS),
        account: usage,
        workspace: totals,
      });
    }

    const action = parts.slice(2).join("/");
    const stub = env.WORKSPACE.getByName(ws);

    if (action === "presence" && request.headers.get("Upgrade") === "websocket") {
      return stub.fetch(request);
    }

    if (action === "presence" && request.method === "GET") {
      return json({ members: await stub.roster() });
    }

    if (action === "runner" && request.headers.get("Upgrade") === "websocket") {
      return stub.fetch(request);
    }

    if (request.method === "GET" && !UNMETERED_GET_ACTIONS.has(action)) {
      if (!(await stub.gateRead())) {
        return json({ error: "read budget exhausted", limits: parseLimits(env.GUARDRAILS) }, 429);
      }
    }

    if (action === "runner/status" && request.method === "GET") {
      return json(await stub.runnerStatus());
    }

    if (action === "context" && request.method === "GET") {
      return json(await stub.workspaceContext());
    }

    if (action === "members" && request.method === "GET") {
      return json({ members: await stub.listMembers() });
    }

    if (action === "invite" && request.method === "POST") {
      if (callerRole !== "admin") return bad("admin role required", 403);
      const incoming = await readBody(request);
      if (!incoming.ok) return incoming.response;
      const name = str(incoming.body, "name");
      const rawRole = incoming.body["role"];
      if (name === null || !isMemberRole(rawRole)) {
        return bad("name and valid role (admin|builder|member|viewer) required");
      }
      const rawTtl = incoming.body["ttlMs"];
      const ttlMs = typeof rawTtl === "number" && Number.isFinite(rawTtl) && rawTtl > 0 ? rawTtl : null;
      return json(await stub.createInvite(name, rawRole, ttlMs), 201);
    }

    if (action === "member" && request.method === "DELETE") {
      if (callerRole !== "admin") return bad("admin role required", 403);
      const incoming = await readBody(request);
      if (!incoming.ok) return incoming.response;
      const id = str(incoming.body, "id");
      if (id === null) return bad("id required");
      const result = await stub.revokeMember(id);
      return json(result, result.ok ? 200 : 404);
    }

    if (action === "links" && request.method === "GET") {
      return json({ links: await stub.listLinks() });
    }

    if (action === "link" && request.method === "POST") {
      if (callerRole !== "admin") return bad("admin role required", 403);
      const incoming = await readBody(request);
      if (!incoming.ok) return incoming.response;
      const target = str(incoming.body, "target");
      if (target === null) return bad("target required");
      const rawAlias = incoming.body["alias"];
      let alias: string | null = null;
      if (rawAlias !== undefined && rawAlias !== null) {
        if (typeof rawAlias !== "string" || rawAlias.length === 0) {
          return bad("invalid link alias");
        }
        alias = rawAlias;
      }
      const result = await stub.addLink(target, alias);
      if (!result.ok) return bad(result.error, result.status);
      return json(result, 201);
    }

    if (action === "link" && request.method === "DELETE") {
      if (callerRole !== "admin") return bad("admin role required", 403);
      const incoming = await readBody(request);
      if (!incoming.ok) return incoming.response;
      const target = str(incoming.body, "target");
      if (target === null) return bad("target required");
      const result = await stub.removeLink(target);
      return json(result, result.ok ? 200 : 404);
    }

    if (parts[2] === "linked") {
      if (request.method !== "GET") {
        return new Response(JSON.stringify({ error: "linked workspaces are read-only" }), {
          status: 405,
          headers: { "content-type": "application/json", allow: "GET", ...CORS_HEADERS },
        });
      }
      if (parts.length < 5) return bad("no such route", 404);
      let ref: string;
      try {
        ref = decodeURIComponent(parts[3] ?? "");
      } catch {
        return bad("invalid link reference", 400);
      }
      const linkedAction = parts.slice(4).join("/");
      const link = await stub.resolveLink(ref);
      if (link === null) return bad("linked workspace not found", 404);
      const targetStub = env.WORKSPACE.getByName(link.target);
      if (linkedAction === "files") {
        return json(await targetStub.list());
      }
      if (linkedAction === "file") {
        const path = url.searchParams.get("path");
        if (path === null || !pathOk(path)) return bad("path required");
        const record = await targetStub.read(path);
        return record === null ? bad("not found", 404) : json(record);
      }
      if (linkedAction === "content") {
        const path = url.searchParams.get("path");
        if (path === null || !pathOk(path)) return bad("path required");
        const content = await targetStub.content(path);
        return content === null ? bad("not found", 404) : json(content);
      }
      return bad("no such route", 404);
    }

    if (action === "export" && request.method === "GET") {
      const files = await stub.exportFiles();
      const encoder = new TextEncoder();
      const zip = buildZip(files.map((f) => ({ path: f.path, data: encoder.encode(f.content) })));
      const safeName = ws.replace(/[^a-zA-Z0-9._-]/g, "_");
      return new Response(zip, {
        status: 200,
        headers: {
          "content-type": "application/zip",
          "content-disposition": `attachment; filename="${safeName}.zip"`,
          ...CORS_HEADERS,
        },
      });
    }

    if (action === "import" && request.method === "POST") {
      if (callerRole === "viewer") return bad("viewer role cannot import files", 403);
      const limits = parseLimits(env.GUARDRAILS);
      const contentType = request.headers.get("content-type") ?? "";
      let zipBytes: Uint8Array;
      let holder = url.searchParams.get("holder") ?? "zip-import";
      if (contentType.includes("multipart/form-data")) {
        const form = await request.formData();
        const file = form.get("file");
        if (!(file instanceof File)) return bad("multipart form field 'file' required");
        const h = form.get("holder");
        if (typeof h === "string" && h.length > 0) holder = h;
        zipBytes = new Uint8Array(await file.arrayBuffer());
      } else {
        zipBytes = new Uint8Array(await request.arrayBuffer());
      }
      if (zipBytes.byteLength > 20_000_000) {
        return json({ error: "zip archive exceeds 20 MB upload cap" }, 413);
      }
      const parsed = await parseZip(zipBytes, limits.maxWorkspaceFiles, limits.maxFileBytes);
      if (!parsed.ok) return bad(parsed.error, 400);
      const decoder = new TextDecoder();
      const items = parsed.entries.map((entry) => ({
        path: entry.path,
        content: decoder.decode(entry.data),
      }));
      const imported = await stub.importFiles(items, holder);
      if (!imported.ok) {
        return json({ error: imported.error, path: imported.path }, imported.status);
      }
      return json(imported, 201);
    }

    if (action === "clone" && request.method === "POST") {
      if (callerRole === "viewer") return bad("viewer role cannot clone workspace", 403);
      const incoming = await readBody(request);
      if (!incoming.ok) return incoming.response;
      const target = str(incoming.body, "target");
      if (target === null || !/^[a-zA-Z0-9._-]+$/.test(target) || target === "__usage") {
        return bad("valid target workspace name required");
      }
      if (target === ws) return bad("target workspace must differ from source");
      const holder = str(incoming.body, "holder") ?? "template-clone";
      const sourceFiles = await stub.exportFiles();
      const targetStub = env.WORKSPACE.getByName(target);
      const imported = await targetStub.importFiles(sourceFiles, holder);
      if (!imported.ok) {
        return json({ error: imported.error, path: imported.path }, imported.status);
      }
      return json({ ok: true, source: ws, target, cloned: imported.imported, paths: imported.paths }, 201);
    }

    if (
      (action === "chats" && request.method === "GET") ||
      (action === "chat" && (request.method === "GET" || request.method === "POST")) ||
      (action === "chat/turn" && request.method === "POST")
    ) {
      if (request.method === "POST" && callerRole === "viewer") {
        return bad("viewer role cannot post to chats", 403);
      }
      return stub.fetch(request);
    }

    if (action === "runner/test-job" && request.method === "POST") {
      const incoming = await readBody(request);
      if (!incoming.ok) return incoming.response;
      const body = incoming.body;
      const chatId = str(body, "chatId");
      const prompt = str(body, "prompt");
      if (chatId === null || prompt === null) return bad("chatId and prompt required");
      const job: TurnJob = {
        jobId: str(body, "jobId") ?? crypto.randomUUID(),
        chatId,
        prompt,
        createdAt: Date.now(),
      };
      const opencodeSessionId = str(body, "opencodeSessionId");
      if (opencodeSessionId !== null) job.opencodeSessionId = opencodeSessionId;
      if (typeof body["isForkFirstTurn"] === "boolean") {
        job.isForkFirstTurn = body["isForkFirstTurn"];
      }
      const parentSessionId = str(body, "parentSessionId");
      if (parentSessionId !== null) job.parentSessionId = parentSessionId;
      if (Array.isArray(body["files"])) {
        job.files = body["files"].filter((f): f is string => typeof f === "string" && pathOk(f));
      }
      const agent = str(body, "agent");
      if (agent !== null) job.agent = agent;
      const model = str(body, "model");
      if (model !== null) job.model = model;
      return json(await stub.enqueueRunnerJob(job));
    }

    if (action === "files" && request.method === "GET") {
      return json(await stub.list());
    }

    if (action === "file" && request.method === "GET") {
      const path = url.searchParams.get("path");
      if (path === null || !pathOk(path)) return bad("path required");
      const record = await stub.read(path);
      return record === null ? bad("not found", 404) : json(record);
    }

    if (action === "content" && request.method === "GET") {
      const path = url.searchParams.get("path");
      if (path === null || !pathOk(path)) return bad("path required");
      const content = await stub.content(path);
      return content === null ? bad("not found", 404) : json(content);
    }

    if (action === "changes" && request.method === "GET") {
      const since = qnum(url.searchParams, "since", 0);
      const limit = qnum(url.searchParams, "limit", 100);
      return json(await stub.changes(since, limit));
    }

    if (action === "lease" && request.method === "POST") {
      if (callerRole === "viewer") return bad("viewer role cannot acquire leases", 403);
      const incoming = await readBody(request);
      if (!incoming.ok) return incoming.response;
      const body = incoming.body;
      const path = str(body, "path");
      const holder = str(body, "holder");
      if (path === null || holder === null) return bad("path and holder required");
      if (!pathOk(path)) return bad("unsafe path");
      const result = await stub.lease(path, holder, num(body, "ttlMs", 30_000));
      return json(result, result.ok ? 200 : 409);
    }

    if (action === "lease" && request.method === "DELETE") {
      const incoming = await readBody(request);
      if (!incoming.ok) return incoming.response;
      const body = incoming.body;
      const path = str(body, "path");
      const holder = str(body, "holder");
      if (path === null || holder === null) return bad("path and holder required");
      const result = await stub.release(path, holder);
      return json(result, result.ok ? 200 : 409);
    }

    if (action === "file" && request.method === "PUT") {
      if (callerRole === "viewer") return bad("viewer role cannot write files", 403);
      const incoming = await readBody(request);
      if (!incoming.ok) return incoming.response;
      const body = incoming.body;
      const path = str(body, "path");
      const holder = str(body, "holder");
      const content = body["content"];
      if (path === null || holder === null || typeof content !== "string") {
        return bad("path, holder and content required");
      }
      if (!pathOk(path)) return bad("unsafe path");
      const raw = body["expectedEtag"];
      if (raw !== undefined && raw !== null && typeof raw !== "string") {
        return bad("expectedEtag must be a string or null");
      }
      const expectedEtag = typeof raw === "string" ? raw : null;
      const result = await stub.write(path, holder, expectedEtag, content);
      if (result.ok) return json(result);
      if (result.reason === "too-large") return json(result, 413);
      if (result.reason === "quota") {
        return json({ ...result, limits: parseLimits(env.GUARDRAILS) }, 429);
      }
      const status = result.reason === "held-by-other" ? 423 : result.reason === "stale" ? 409 : 403;
      return json(result, status);
    }

    if (action === "file" && request.method === "DELETE") {
      if (callerRole === "viewer") return bad("viewer role cannot delete files", 403);
      const incoming = await readBody(request);
      if (!incoming.ok) return incoming.response;
      const body = incoming.body;
      const path = str(body, "path");
      const holder = str(body, "holder");
      if (path === null || holder === null) return bad("path and holder required");
      if (!pathOk(path)) return bad("unsafe path");
      const result = await stub.remove(path, holder);
      if (result.ok) return json(result);
      const status = result.reason === "held-by-other" ? 423 : 403;
      return json(result, status);
    }

    return bad("no such route", 404);
  },
} satisfies ExportedHandler<Env>;
