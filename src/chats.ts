import type { Env } from "./env";

export type ChatStatus = "idle" | "running" | "error";

export type ToolEventSummary = { kind: string; label: string };

export type ChatMeta = {
  chatId: string;
  title: string;
  author: string;
  parentChatId: string | null;
  parentTurnIndex: number | null;
  opencodeSessionId: string | null;
  parentSessionId: string | null;
  status: ChatStatus;
  activeHolder: string | null;
  activeJobId?: string | null;
  turnLeaseExpiresAt: number | null;
  turnCount: number;
  createdAt: number;
  updatedAt: number;
  error?: string | null;
};

export type ChatTurn = {
  index: number;
  role: "user" | "assistant" | "system";
  author: string;
  content: string;
  files: string[];
  agent?: string;
  model?: string;
  toolEvents?: ToolEventSummary[];
  createdAt: number;
};

export type ChatDocument = { meta: ChatMeta; turns: ChatTurn[] };

export type TurnJob = {
  jobId: string;
  chatId: string;
  turnIndex: number;
  author: string;
  prompt: string;
  files: string[];
  agent?: string;
  model?: string;
  opencodeSessionId: string | null;
  parentSessionId: string | null;
  isForkFirstTurn: boolean;
  createdAt: number;
};

const CHAT_PREFIX = "chat:";
const JOB_PREFIX = "job:";
const CHATS_DIR = "_chats";
const TURN_LEASE_MS = 180_000;
const CHAT_ID = /^[A-Za-z0-9_-]{1,64}$/;

const chatKey = (chatId: string): string => `${CHAT_PREFIX}${chatId}`;

const jobKey = (job: TurnJob): string =>
  `${JOB_PREFIX}${String(job.createdAt).padStart(13, "0")}:${job.jobId}`;

const isChatId = (chatId: string): boolean => CHAT_ID.test(chatId);

const isObj = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const asString = (value: unknown): string | null =>
  typeof value === "string" ? value : null;

const asNumber = (value: unknown, fallback: number): number =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;

const asNumberOrNull = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

const asStringArray = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

const asToolEvents = (value: unknown): ToolEventSummary[] => {
  if (!Array.isArray(value)) return [];
  const events: ToolEventSummary[] = [];
  for (const item of value) {
    if (!isObj(item)) continue;
    const kind = asString(item["kind"]);
    const label = asString(item["label"]);
    if (kind === null || label === null) continue;
    events.push({ kind, label });
  }
  return events;
};

const parseMeta = (value: unknown): ChatMeta | null => {
  if (!isObj(value)) return null;
  const chatId = asString(value["chatId"]);
  const title = asString(value["title"]);
  const author = asString(value["author"]);
  const status = value["status"];
  if (chatId === null || title === null || author === null) return null;
  if (status !== "idle" && status !== "running" && status !== "error") return null;
  const meta: ChatMeta = {
    chatId,
    title,
    author,
    parentChatId: asString(value["parentChatId"]),
    parentTurnIndex: asNumberOrNull(value["parentTurnIndex"]),
    opencodeSessionId: asString(value["opencodeSessionId"]),
    parentSessionId: asString(value["parentSessionId"]),
    status,
    activeHolder: asString(value["activeHolder"]),
    activeJobId: asString(value["activeJobId"]),
    turnLeaseExpiresAt: asNumberOrNull(value["turnLeaseExpiresAt"]),
    turnCount: asNumber(value["turnCount"], 0),
    createdAt: asNumber(value["createdAt"], 0),
    updatedAt: asNumber(value["updatedAt"], 0),
  };
  const error = value["error"];
  if (typeof error === "string" || error === null) meta.error = error;
  return meta;
};

const parseTurn = (value: unknown): ChatTurn | null => {
  if (!isObj(value)) return null;
  const role = value["role"];
  const author = asString(value["author"]);
  const content = asString(value["content"]);
  if (role !== "user" && role !== "assistant" && role !== "system") return null;
  if (author === null || content === null) return null;
  const turn: ChatTurn = {
    index: asNumber(value["index"], 0),
    role,
    author,
    content,
    files: asStringArray(value["files"]),
    createdAt: asNumber(value["createdAt"], 0),
  };
  const agent = asString(value["agent"]);
  if (agent !== null) turn.agent = agent;
  const model = asString(value["model"]);
  if (model !== null) turn.model = model;
  const toolEvents = asToolEvents(value["toolEvents"]);
  if (toolEvents.length > 0) turn.toolEvents = toolEvents;
  return turn;
};

const parseDocument = (value: unknown): ChatDocument | null => {
  if (!isObj(value)) return null;
  const meta = parseMeta(value["meta"]);
  if (meta === null) return null;
  const rawTurns = value["turns"];
  if (!Array.isArray(rawTurns)) return null;
  const turns: ChatTurn[] = [];
  for (const item of rawTurns) {
    const turn = parseTurn(item);
    if (turn !== null) turns.push(turn);
  }
  return { meta, turns };
};

const cloneTurn = (turn: ChatTurn): ChatTurn => {
  const copy: ChatTurn = {
    index: turn.index,
    role: turn.role,
    author: turn.author,
    content: turn.content,
    files: [...turn.files],
    createdAt: turn.createdAt,
  };
  if (turn.agent !== undefined) copy.agent = turn.agent;
  if (turn.model !== undefined) copy.model = turn.model;
  if (turn.toolEvents !== undefined) {
    copy.toolEvents = turn.toolEvents.map((event) => ({ kind: event.kind, label: event.label }));
  }
  return copy;
};

export class ChatStore {
  private readonly state: DurableObjectState;
  private readonly env: Env;
  private readonly workspace: string;
  private readonly broadcast: (payload: unknown) => void;

  constructor(
    state: DurableObjectState,
    env: Env,
    workspace: string,
    broadcast: (payload: unknown) => void,
  ) {
    this.state = state;
    this.env = env;
    this.workspace = workspace;
    this.broadcast = broadcast;
  }

  private docKey(chatId: string): string {
    return `${this.workspace}/${CHATS_DIR}/${chatId}.json`;
  }

  private async readMeta(chatId: string): Promise<ChatMeta | null> {
    const meta = await this.state.storage.get<ChatMeta>(chatKey(chatId));
    if (meta === undefined || meta.chatId !== chatId) return null;
    return meta;
  }

  private async charge(bytes: number): Promise<boolean> {
    const charge = await this.env.METER.getByName("account").chargeWrite(
      this.workspace,
      bytes,
      0,
    );
    return charge.ok;
  }

  private async putDocument(chatId: string, document: ChatDocument): Promise<boolean> {
    const body = JSON.stringify(document);
    const bytes = new TextEncoder().encode(body).byteLength;
    const key = this.docKey(chatId);
    // Charge before the write so a quota refusal leaves R2 and DO state untouched.
    if (!(await this.charge(bytes))) return false;
    const previous = await this.env.CONTENT.get(key);
    try {
      await this.env.CONTENT.put(key, body, {
        httpMetadata: { contentType: "application/json; charset=utf-8" },
      });
    } catch (error) {
      if (previous !== null) {
        const prior = await previous.text();
        await this.env.CONTENT.put(key, prior, {
          httpMetadata: { contentType: "application/json; charset=utf-8" },
        });
      } else {
        await this.env.CONTENT.delete(key);
      }
      throw error;
    }
    return true;
  }

  private async dropJob(jobId: string): Promise<void> {
    const jobs = await this.state.storage.list<TurnJob>({ prefix: JOB_PREFIX });
    for (const entry of jobs) {
      const [key, job] = entry;
      if (job.jobId === jobId) {
        await this.state.storage.delete(key);
      }
    }
  }

  private emit(payload: unknown): void {
    try {
      this.broadcast(payload);
    } catch {
      // broadcast listeners are best-effort
    }
  }

  async listChats(): Promise<ChatMeta[]> {
    const entries = await this.state.storage.list<ChatMeta>({ prefix: CHAT_PREFIX });
    return [...entries.values()].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async getChat(chatId: string): Promise<ChatDocument | null> {
    if (!isChatId(chatId)) return null;
    const object = await this.env.CONTENT.get(this.docKey(chatId));
    if (object === null) return null;
    let parsed: unknown;
    try {
      parsed = await object.json();
    } catch {
      return null;
    }
    const doc = parseDocument(parsed);
    if (doc === null) return null;
    const meta = await this.readMeta(chatId);
    return meta === null ? doc : { meta, turns: doc.turns };
  }

  async createChat(input: {
    title?: string;
    author: string;
    parentChatId?: string;
    upToTurn?: number;
  }): Promise<ChatDocument | { error: string; status: number }> {
    const now = Date.now();
    let turns: ChatTurn[] = [];
    let title = input.title ?? "New chat";
    let parentChatId: string | null = null;
    let parentTurnIndex: number | null = null;
    let parentSessionId: string | null = null;

    if (input.parentChatId !== undefined) {
      const parent = await this.readMeta(input.parentChatId);
      if (parent === null) return { error: "parent chat not found", status: 404 };
      const parentDoc = await this.getChat(input.parentChatId);
      if (parentDoc === null) return { error: "parent transcript not found", status: 404 };
      let limit = parentDoc.turns.length - 1;
      if (input.upToTurn !== undefined) {
        if (!Number.isFinite(input.upToTurn) || input.upToTurn < 0) {
          return { error: "upToTurn must be a non-negative number", status: 400 };
        }
        limit = Math.min(Math.trunc(input.upToTurn), limit);
      }
      turns = parentDoc.turns.filter((turn) => turn.index <= limit).map(cloneTurn);
      parentChatId = parent.chatId;
      parentTurnIndex = limit < 0 ? null : limit;
      parentSessionId = parent.opencodeSessionId;
      if (input.title === undefined) title = `Fork of ${parent.title}`;
    }

    const chatId = crypto.randomUUID();
    const meta: ChatMeta = {
      chatId,
      title,
      author: input.author,
      parentChatId,
      parentTurnIndex,
      opencodeSessionId: null,
      parentSessionId,
      status: "idle",
      activeHolder: null,
      activeJobId: null,
      turnLeaseExpiresAt: null,
      turnCount: turns.length,
      createdAt: now,
      updatedAt: now,
      error: null,
    };
    const document: ChatDocument = { meta, turns };
    if (!(await this.putDocument(chatId, document))) {
      return { error: "quota exceeded", status: 429 };
    }
    await this.state.storage.put<ChatMeta>(chatKey(chatId), meta);
    this.emit({ type: "chat_event", chatId, event: "updated", meta });
    return document;
  }

  async enqueueTurn(input: {
    chatId: string;
    author: string;
    prompt: string;
    files?: string[];
    agent?: string;
    model?: string;
  }): Promise<
    | { ok: true; chatId: string; jobId: string; turnIndex: number; job: TurnJob; meta: ChatMeta }
    | { ok: false; status: number; body: Record<string, unknown> }
  > {
    const now = Date.now();
    const meta = await this.readMeta(input.chatId);
    if (meta === null) {
      return { ok: false, status: 404, body: { ok: false, reason: "not-found" } };
    }
    if (
      meta.status === "running" &&
      meta.turnLeaseExpiresAt !== null &&
      meta.turnLeaseExpiresAt > now
    ) {
      return {
        ok: false,
        status: 409,
        body: {
          ok: false,
          reason: "running",
          holder: meta.activeHolder,
          expiresAt: meta.turnLeaseExpiresAt,
        },
      };
    }

    const existing = await this.getChat(input.chatId);
    const currentTurns = existing?.turns ?? [];
    const turnIndex = currentTurns.length;
    const files = [...(input.files ?? [])];
    const turn: ChatTurn = {
      index: turnIndex,
      role: "user",
      author: input.author,
      content: input.prompt,
      files,
      createdAt: now,
    };
    if (input.agent !== undefined) turn.agent = input.agent;
    if (input.model !== undefined) turn.model = input.model;
    const turns = [...currentTurns, turn];

    const jobId = crypto.randomUUID();
    const next: ChatMeta = {
      ...meta,
      status: "running",
      activeHolder: input.author,
      activeJobId: jobId,
      turnLeaseExpiresAt: now + TURN_LEASE_MS,
      turnCount: turns.length,
      updatedAt: now,
      error: null,
    };
    if (!(await this.putDocument(input.chatId, { meta: next, turns }))) {
      return { ok: false, status: 429, body: { ok: false, reason: "quota" } };
    }

    const job: TurnJob = {
      jobId,
      chatId: input.chatId,
      turnIndex,
      author: input.author,
      prompt: input.prompt,
      files,
      opencodeSessionId: meta.opencodeSessionId,
      parentSessionId: meta.parentSessionId,
      isForkFirstTurn: meta.parentChatId !== null && meta.opencodeSessionId === null,
      createdAt: now,
    };
    if (input.agent !== undefined) job.agent = input.agent;
    if (input.model !== undefined) job.model = input.model;

    await this.state.storage.put<ChatMeta>(chatKey(input.chatId), next);
    await this.state.storage.put<TurnJob>(jobKey(job), job);
    this.emit({ type: "chat_event", chatId: input.chatId, event: "updated", meta: next });
    return { ok: true, chatId: input.chatId, jobId, turnIndex, job, meta: next };
  }

  async nextJob(): Promise<TurnJob | null> {
    const jobs = await this.state.storage.list<TurnJob>({ prefix: JOB_PREFIX, limit: 1 });
    const first = [...jobs.entries()][0];
    if (first === undefined) return null;
    const [key, job] = first;
    await this.state.storage.delete(key);
    return job;
  }

  async completeTurn(input: {
    chatId: string;
    jobId: string;
    opencodeSessionId: string | null;
    text: string;
    toolEvents?: Array<{ kind: string; label: string }>;
  }): Promise<ChatMeta | null> {
    const meta = await this.readMeta(input.chatId);
    if (meta === null) {
      await this.dropJob(input.jobId);
      return null;
    }
    await this.dropJob(input.jobId);
    if (
      meta.activeJobId !== undefined &&
      meta.activeJobId !== null &&
      meta.activeJobId !== input.jobId
    ) {
      return null;
    }

    const document = await this.getChat(input.chatId);
    const currentTurns = document?.turns ?? [];
    const now = Date.now();
    const turn: ChatTurn = {
      index: currentTurns.length,
      role: "assistant",
      author: "assistant",
      content: input.text,
      files: [],
      createdAt: now,
    };
    if (input.toolEvents !== undefined && input.toolEvents.length > 0) {
      turn.toolEvents = input.toolEvents.map((event) => ({
        kind: event.kind,
        label: event.label,
      }));
    }
    const turns = [...currentTurns, turn];
    const next: ChatMeta = {
      ...meta,
      opencodeSessionId: input.opencodeSessionId ?? meta.opencodeSessionId,
      status: "idle",
      activeHolder: null,
      activeJobId: null,
      turnLeaseExpiresAt: null,
      turnCount: turns.length,
      updatedAt: now,
      error: null,
    };
    const stored = await this.putDocument(input.chatId, { meta: next, turns });
    if (!stored) {
      next.status = "error";
      next.error = "quota exceeded: transcript not persisted";
    }
    await this.state.storage.put<ChatMeta>(chatKey(input.chatId), next);
    this.emit({
      type: "chat_event",
      chatId: input.chatId,
      event: stored ? "done" : "error",
      meta: next,
    });
    return next;
  }

  async failTurn(input: {
    chatId: string;
    jobId: string;
    error: string;
  }): Promise<ChatMeta | null> {
    const meta = await this.readMeta(input.chatId);
    if (meta === null) {
      await this.dropJob(input.jobId);
      return null;
    }
    await this.dropJob(input.jobId);
    if (
      meta.activeJobId !== undefined &&
      meta.activeJobId !== null &&
      meta.activeJobId !== input.jobId
    ) {
      return null;
    }
    const next: ChatMeta = {
      ...meta,
      status: "error",
      error: input.error,
      activeHolder: null,
      activeJobId: null,
      turnLeaseExpiresAt: null,
      updatedAt: Date.now(),
    };
    await this.state.storage.put<ChatMeta>(chatKey(input.chatId), next);
    this.emit({ type: "chat_event", chatId: input.chatId, event: "error", meta: next });
    return next;
  }
}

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

const isBody = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const readBody = async (request: Request): Promise<Record<string, unknown> | null> => {
  try {
    const parsed: unknown = await request.json();
    return isBody(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

const str = (body: Record<string, unknown>, key: string): string | null => {
  const value = body[key];
  return typeof value === "string" && value.length > 0 ? value : null;
};

const safeFile = (path: string): boolean =>
  path.length > 0 &&
  !path.startsWith("/") &&
  !path.includes("..") &&
  path !== CHATS_DIR &&
  !path.startsWith(`${CHATS_DIR}/`);

const safeCliArg = (value: string): boolean =>
  value.length > 0 && !value.startsWith("-") && !/[\s\0]/.test(value);

export async function handleChatHttp(
  request: Request,
  store: ChatStore,
  action: string,
  url: URL,
): Promise<Response | null> {
  if (action === "chats" && request.method === "GET") {
    return json(await store.listChats());
  }

  if (action === "chat" && request.method === "GET") {
    const id = url.searchParams.get("id");
    if (id === null || !isChatId(id)) return json({ error: "valid chat id required" }, 400);
    const document = await store.getChat(id);
    return document === null ? json({ error: "not found" }, 404) : json(document);
  }

  if (action === "chat" && request.method === "POST") {
    const body = await readBody(request);
    if (body === null) return json({ error: "json body required" }, 400);
    const author = str(body, "author");
    if (author === null) return json({ error: "author required" }, 400);

    const title = body["title"];
    if (title !== undefined && title !== null && typeof title !== "string") {
      return json({ error: "title must be a string" }, 400);
    }
    const parentChatId = body["parentChatId"];
    if (parentChatId !== undefined && parentChatId !== null) {
      if (typeof parentChatId !== "string" || !isChatId(parentChatId)) {
        return json({ error: "invalid parentChatId" }, 400);
      }
    }
    const upToTurn = body["upToTurn"];
    if (upToTurn !== undefined && upToTurn !== null) {
      if (typeof upToTurn !== "number" || !Number.isFinite(upToTurn)) {
        return json({ error: "upToTurn must be a number" }, 400);
      }
    }

    const input: { title?: string; author: string; parentChatId?: string; upToTurn?: number } = {
      author,
    };
    if (typeof title === "string" && title.length > 0) input.title = title;
    if (typeof parentChatId === "string") input.parentChatId = parentChatId;
    if (typeof upToTurn === "number") input.upToTurn = upToTurn;

    const result = await store.createChat(input);
    if ("error" in result) return json({ error: result.error }, result.status);
    return json(result);
  }

  if (action === "chat/turn" && request.method === "POST") {
    const body = await readBody(request);
    if (body === null) return json({ error: "json body required" }, 400);
    const chatId = str(body, "chatId");
    const author = str(body, "author");
    const prompt = str(body, "prompt");
    if (chatId === null || author === null || prompt === null) {
      return json({ error: "chatId, author and prompt required" }, 400);
    }
    if (!isChatId(chatId)) return json({ error: "invalid chatId" }, 400);

    const rawFiles = body["files"];
    if (rawFiles !== undefined && !Array.isArray(rawFiles)) {
      return json({ error: "files must be an array" }, 400);
    }
    const files = Array.isArray(rawFiles)
      ? rawFiles.filter((item): item is string => typeof item === "string" && safeFile(item))
      : [];

    const agent = body["agent"];
    if (agent !== undefined && agent !== null) {
      if (typeof agent !== "string" || (agent.length > 0 && !safeCliArg(agent))) {
        return json({ error: "invalid agent" }, 400);
      }
    }
    const model = body["model"];
    if (model !== undefined && model !== null) {
      if (typeof model !== "string" || (model.length > 0 && !safeCliArg(model))) {
        return json({ error: "invalid model" }, 400);
      }
    }

    const input: {
      chatId: string;
      author: string;
      prompt: string;
      files?: string[];
      agent?: string;
      model?: string;
    } = { chatId, author, prompt };
    if (files.length > 0) input.files = files;
    if (typeof agent === "string" && agent.length > 0) input.agent = agent;
    if (typeof model === "string" && model.length > 0) input.model = model;

    const result = await store.enqueueTurn(input);
    if (!result.ok) return json(result.body, result.status);
    return json(result);
  }

  return null;
}
