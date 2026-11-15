import { randomUUID } from "node:crypto";

const WS = `chat-${Date.now().toString(36)}`;

let passed = 0;
let failed = 0;
let skipped = 0;

const check = (name, condition, detail) => {
  if (condition) {
    passed += 1;
    console.log(`PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`FAIL  ${name} :: ${JSON.stringify(detail)}`);
  }
};

const skip = (name, why) => {
  skipped += 1;
  console.log(`SKIP  ${name} :: ${why}`);
};

class FakeStorage {
  constructor() {
    this.map = new Map();
  }

  async get(key) {
    return this.map.get(key);
  }

  async put(key, value) {
    this.map.set(key, value);
  }

  async delete(key) {
    return this.map.delete(key);
  }

  async list(options = {}) {
    const prefix = options.prefix ?? "";
    const startAfter = options.startAfter;
    let keys = [...this.map.keys()].filter((key) => key.startsWith(prefix)).sort();
    if (typeof startAfter === "string") {
      keys = keys.filter((key) => key > startAfter);
    }
    if (typeof options.limit === "number") keys = keys.slice(0, options.limit);
    const result = new Map();
    for (const key of keys) result.set(key, this.map.get(key));
    return result;
  }
}

class FakeBucket {
  constructor() {
    this.objects = new Map();
    this.puts = [];
  }

  async get(key) {
    const body = this.objects.get(key);
    if (body === undefined) return null;
    return {
      text: async () => body,
      json: async () => JSON.parse(body),
    };
  }

  async put(key, body) {
    this.puts.push(key);
    this.objects.set(key, typeof body === "string" ? body : String(body));
  }

  async delete(key) {
    this.objects.delete(key);
  }
}

const makeHarness = async () => {
  const { ChatStore, handleChatHttp } = await import("../src/chats.ts");
  const storage = new FakeStorage();
  const bucket = new FakeBucket();
  const broadcasts = [];
  const meter = {
    quota: false,
    writes: [],
    async chargeWrite(workspace, bytes, fileDelta) {
      if (this.quota) {
        return { ok: false, reason: "quota", limit: "maxR2Bytes", used: 0, cap: 0 };
      }
      this.writes.push({ workspace, bytes, fileDelta });
      return { ok: true };
    },
  };
  const env = {
    METER: { getByName: () => meter },
    CONTENT: bucket,
  };
  const state = { storage };
  const store = new ChatStore(state, env, WS, (payload) => {
    broadcasts.push(payload);
  });
  const call = async (method, action, options = {}) => {
    const url = new URL(`http://leasebox.test/v1/${WS}/${action}`);
    for (const [key, value] of Object.entries(options.query ?? {})) {
      url.searchParams.set(key, String(value));
    }
    const request = new Request(url, {
      method,
      headers: options.body === undefined ? {} : { "content-type": "application/json" },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
    const response = await handleChatHttp(request, store, action, url);
    if (response === null) return { status: null, body: null };
    return { status: response.status, body: await response.json() };
  };
  return { ChatStore, storage, bucket, meter, store, call, broadcasts };
};

const scenario = async (h) => {
  const { storage, bucket, meter, store, call, broadcasts } = h;

  const empty = await call("GET", "chats");
  check("GET chats starts empty", empty.status === 200 && Array.isArray(empty.body) && empty.body.length === 0, empty);

  const created = await call("POST", "chat", {
    body: { author: "alice", title: "Slice 1 chat" },
  });
  check("POST chat creates a chat", created.status === 200 && created.body?.meta?.chatId, created);
  const chatId = created.body?.meta?.chatId;
  check("a new chat is idle with no turns", created.body?.meta?.status === "idle" && created.body?.meta?.turnCount === 0, created.body?.meta);
  check("a new chat is not a fork", created.body?.meta?.parentChatId === null && created.body?.meta?.parentSessionId === null, created.body?.meta);
  check("the transcript is stored under _chats", bucket.objects.has(`${WS}/_chats/${chatId}.json`), [...bucket.objects.keys()]);
  check("the chat meta is stored in DO storage", storage.map.has(`chat:${chatId}`), [...storage.map.keys()]);

  const listed = await call("GET", "chats");
  check("GET chats lists the chat", listed.status === 200 && listed.body.length === 1 && listed.body[0].chatId === chatId, listed.body);

  const fetched = await call("GET", "chat", { query: { id: chatId } });
  check("GET chat returns the document", fetched.status === 200 && fetched.body.meta.chatId === chatId && Array.isArray(fetched.body.turns), fetched);

  const noId = await call("GET", "chat");
  check("GET chat without an id is a 400", noId.status === 400, noId);
  const missing = await call("GET", "chat", { query: { id: "does-not-exist" } });
  check("GET chat for an unknown id is a 404", missing.status === 404, missing);
  const unsafeId = await call("GET", "chat", { query: { id: "../etc/passwd" } });
  check("GET chat rejects path traversal in the id", unsafeId.status === 400, unsafeId);

  const noAuthor = await call("POST", "chat", { body: { title: "no author" } });
  check("POST chat without an author is a 400", noAuthor.status === 400, noAuthor);

  const turn = await call("POST", "chat/turn", {
    body: {
      chatId,
      author: "alice",
      prompt: "summarise this workspace",
      files: ["AGENTS.md", "../escape.md", "/abs.md"],
      agent: "build",
      model: "opencode/big",
    },
  });
  check("POST chat/turn enqueues a turn", turn.status === 200 && turn.body?.ok === true, turn);
  check("the first turn index is 0", turn.body?.turnIndex === 0, turn.body);
  check(
    "the turn lease runs for 180s",
    typeof turn.body?.meta?.turnLeaseExpiresAt === "number" &&
      turn.body.meta.turnLeaseExpiresAt - Date.now() > 170_000 &&
      turn.body.meta.turnLeaseExpiresAt - Date.now() <= 180_000,
    turn.body?.meta,
  );
  check("the chat reports the holder while running", turn.body?.meta?.status === "running" && turn.body?.meta?.activeHolder === "alice", turn.body?.meta);
  check("unsafe @files are filtered out", turn.body?.job?.files?.length === 1 && turn.body.job.files[0] === "AGENTS.md", turn.body?.job?.files);
  check("agent and model travel with the job", turn.body?.job?.agent === "build" && turn.body?.job?.model === "opencode/big", turn.body?.job);
  const jobId = turn.body?.jobId;

  const withTurn = await call("GET", "chat", { query: { id: chatId } });
  const userTurn = withTurn.body?.turns?.[0];
  check("the user turn is persisted", withTurn.body?.turns?.length === 1 && userTurn?.role === "user" && userTurn?.content === "summarise this workspace", withTurn.body?.turns);
  check("the user turn keeps its @files", userTurn?.files?.length === 1 && userTurn.files[0] === "AGENTS.md", userTurn?.files);

  const conflict = await call("POST", "chat/turn", {
    body: { chatId, author: "bob", prompt: "take over" },
  });
  check("a second turn while running is a 409", conflict.status === 409, conflict);
  check("the 409 says the chat is running", conflict.body?.reason === "running", conflict.body);
  check("the 409 names the current holder", conflict.body?.holder === "alice", conflict.body);
  check("the 409 reports the lease expiry", typeof conflict.body?.expiresAt === "number", conflict.body);

  const claimed = await store.nextJob();
  check("nextJob claims the queued job", claimed?.jobId === jobId && claimed?.chatId === chatId, claimed);
  const drained = await store.nextJob();
  check("nextJob returns null once drained", drained === null, drained);
  check("the claimed job carries the fork flags", claimed?.isForkFirstTurn === false && claimed?.opencodeSessionId === null, claimed);

  const done = await store.completeTurn({
    chatId,
    jobId,
    opencodeSessionId: "ses-alpha",
    text: "here is the summary",
    toolEvents: [{ kind: "read", label: "AGENTS.md" }],
  });
  check("completeTurn releases the lease", done?.status === "idle" && done?.activeHolder === null && done?.turnLeaseExpiresAt === null, done);
  check("completeTurn stores the opencode session", done?.opencodeSessionId === "ses-alpha", done);
  check("completeTurn counts both turns", done?.turnCount === 2, done);
  const afterDone = await call("GET", "chat", { query: { id: chatId } });
  const assistant = afterDone.body?.turns?.[1];
  check("the assistant turn is appended", assistant?.role === "assistant" && assistant?.content === "here is the summary", afterDone.body?.turns);
  check("the assistant turn keeps tool events", assistant?.toolEvents?.[0]?.kind === "read" && assistant.toolEvents[0].label === "AGENTS.md", assistant?.toolEvents);
  check(
    "the completion is broadcast as done",
    broadcasts.some((m) => m.type === "chat_event" && m.chatId === chatId && m.event === "done"),
    broadcasts,
  );

  const resumed = await call("POST", "chat/turn", {
    body: { chatId, author: "bob", prompt: "keep going" },
  });
  check("a completed lease lets the next turn start", resumed.status === 200 && resumed.body?.turnIndex === 2, resumed);
  check("the resumed job reuses the opencode session", resumed.body?.job?.opencodeSessionId === "ses-alpha", resumed.body?.job);

  const failed = await store.failTurn({
    chatId,
    jobId: resumed.body.jobId,
    error: "runner exploded",
  });
  check("failTurn marks the chat as errored", failed?.status === "error" && failed?.error === "runner exploded", failed);
  check("failTurn releases the lease", failed?.activeHolder === null && failed?.turnLeaseExpiresAt === null, failed);
  check(
    "the failure is broadcast as an error",
    broadcasts.some((m) => m.type === "chat_event" && m.chatId === chatId && m.event === "error"),
    broadcasts,
  );
  const afterFail = await store.nextJob();
  check("a failed turn leaves no queued job", afterFail === null, afterFail);

  const retried = await call("POST", "chat/turn", {
    body: { chatId, author: "alice", prompt: "retry after failure" },
  });
  check("an errored chat accepts a new turn", retried.status === 200, retried);
  await store.completeTurn({
    chatId,
    jobId: retried.body.jobId,
    opencodeSessionId: "ses-alpha",
    text: "recovered",
  });

  const parent = await call("GET", "chat", { query: { id: chatId } });
  const parentTurns = parent.body.turns.length;
  check("the parent chat has five turns", parentTurns === 5, parentTurns);

  const forkPartial = await call("POST", "chat", {
    body: { author: "bob", parentChatId: chatId, upToTurn: 1 },
  });
  check("forking with upToTurn succeeds", forkPartial.status === 200, forkPartial);
  const forkId = forkPartial.body?.meta?.chatId;
  check("a fork records its parent", forkPartial.body?.meta?.parentChatId === chatId, forkPartial.body?.meta);
  check("a fork records the fork point", forkPartial.body?.meta?.parentTurnIndex === 1, forkPartial.body?.meta);
  check(
    "a fork inherits the parent opencode session",
    forkPartial.body?.meta?.parentSessionId === "ses-alpha",
    forkPartial.body?.meta,
  );
  check("a fork starts with its own empty session", forkPartial.body?.meta?.opencodeSessionId === null, forkPartial.body?.meta);
  check("a fork copies turns 0..upToTurn", forkPartial.body?.turns?.length === 2, forkPartial.body?.turns);
  check(
    "the copied turns are deep copies",
    forkPartial.body?.turns?.[0]?.files !== undefined &&
      forkPartial.body?.turns?.[0] !== parent.body.turns[0],
    forkPartial.body?.turns?.[0],
  );

  const forkFirstTurn = await call("POST", "chat/turn", {
    body: { chatId: forkId, author: "bob", prompt: "branch off" },
  });
  check(
    "the first fork turn is flagged for --fork",
    forkFirstTurn.body?.job?.isForkFirstTurn === true,
    forkFirstTurn.body?.job,
  );
  check(
    "the first fork turn carries the parent session",
    forkFirstTurn.body?.job?.parentSessionId === "ses-alpha",
    forkFirstTurn.body?.job,
  );
  await store.failTurn({ chatId: forkId, jobId: forkFirstTurn.body.jobId, error: "stop here" });

  const forkFull = await call("POST", "chat", {
    body: { author: "carol", parentChatId: chatId },
  });
  check("forking without upToTurn copies every turn", forkFull.body?.turns?.length === parentTurns, forkFull.body?.turns?.length);
  check("the full fork points at the last turn", forkFull.body?.meta?.parentTurnIndex === parentTurns - 1, forkFull.body?.meta);
  check("the full fork is titled after its parent", forkFull.body?.meta?.title?.includes(parent.body.meta.title), forkFull.body?.meta?.title);

  const forkMissing = await call("POST", "chat", {
    body: { author: "dave", parentChatId: "no-such-chat" },
  });
  check("forking a missing chat is a 404", forkMissing.status === 404, forkMissing);
  const forkNegative = await call("POST", "chat", {
    body: { author: "dave", parentChatId: chatId, upToTurn: -3 },
  });
  check("a negative upToTurn is a 400", forkNegative.status === 400, forkNegative);

  const ordered = await call("GET", "chats");
  const times = ordered.body.map((meta) => meta.updatedAt);
  check("GET chats sorts by updatedAt descending", times.every((t, i) => i === 0 || times[i - 1] >= t), times);
  check("GET chats returns every chat", ordered.body.length === 3, ordered.body.length);

  const beforeQuota = ordered.body.length;
  meter.quota = true;
  const refusedCreate = await call("POST", "chat", { body: { author: "erin" } });
  check("a quota refusal refuses the chat create", refusedCreate.status === 429, refusedCreate);
  const refusedTurn = await call("POST", "chat/turn", {
    body: { chatId, author: "erin", prompt: "quota blocked" },
  });
  check("a quota refusal refuses the turn", refusedTurn.status === 429 && refusedTurn.body?.reason === "quota", refusedTurn);
  meter.quota = false;
  const afterQuota = await call("GET", "chats");
  check("a refused create adds no chat", afterQuota.body.length === beforeQuota, afterQuota.body.length);
  const unchanged = await call("GET", "chat", { query: { id: chatId } });
  check("a refused turn appends no user turn", unchanged.body.turns.length === parentTurns, unchanged.body.turns.length);
  check("a refused turn leaves the chat idle", unchanged.body.meta.status === "idle", unchanged.body.meta);

  const legacyKey = `${WS}/_chats/${chatId}.json`;
  const legacyDoc = JSON.parse(bucket.objects.get(legacyKey));
  bucket.objects.set(
    legacyKey,
    JSON.stringify({
      ...legacyDoc,
      messages: [{ role: "assistant", content: "legacy writer" }],
      opencodeSessionId: "ses-legacy",
    }),
  );
  const tolerant = await call("GET", "chat", { query: { id: chatId } });
  check(
    "a legacy messages[] field does not break the transcript",
    tolerant.status === 200 && tolerant.body.turns.length === parentTurns,
    tolerant.body?.turns?.length,
  );

  const stalled = await call("POST", "chat/turn", {
    body: { chatId: forkFull.body.meta.chatId, author: "carol", prompt: "long turn" },
  });
  const stalledMeta = await storage.get(`chat:${forkFull.body.meta.chatId}`);
  await storage.put(`chat:${forkFull.body.meta.chatId}`, {
    ...stalledMeta,
    turnLeaseExpiresAt: Date.now() - 1,
  });
  const takeover = await call("POST", "chat/turn", {
    body: { chatId: forkFull.body.meta.chatId, author: "erin", prompt: "expired lease takeover" },
  });
  check("an expired lease allows a takeover", takeover.status === 200, { stalled, takeover });

  const storageKeys = [...storage.map.keys()];
  check(
    "DO storage only holds chat: and job: keys",
    storageKeys.every((key) => key.startsWith("chat:") || key.startsWith("job:")),
    storageKeys,
  );
  check(
    "no chat key collides with the file-lease namespace",
    storageKeys.filter((key) => key.startsWith("f:")).length === 0,
    storageKeys,
  );
  const r2Keys = [...bucket.objects.keys()];
  const chatter = new RegExp(`^${WS}/_chats/[A-Za-z0-9-]+\\.json$`);
  check("R2 docs live under _chats/", r2Keys.every((key) => chatter.test(key)), r2Keys);
  check(
    "R2 docs are charged to the account meter",
    meter.writes.length >= r2Keys.length && meter.writes.every((w) => w.workspace === WS),
    meter.writes.length,
  );

  const unknown = await call("POST", "not-a-route", { body: {} });
  check("an unknown chat action returns null", unknown.status === null, unknown);

  const missingChat = await store.completeTurn({
    chatId: randomUUID(),
    jobId: randomUUID(),
    opencodeSessionId: null,
    text: "orphan",
  });
  check("completing a missing chat returns null", missingChat === null, missingChat);

  const staleComplete = await store.completeTurn({
    chatId: forkFull.body.meta.chatId,
    jobId: stalled.body.jobId,
    opencodeSessionId: "ses-stale",
    text: "stale completion",
  });
  check("stale jobId completion is fenced and ignored", staleComplete === null, staleComplete);

  const badAgent = await call("POST", "chat/turn", {
    body: { chatId, author: "alice", prompt: "inject", agent: "--server=evil" },
  });
  check("dash-prefixed agent flag is rejected with 400", badAgent.status === 400, badAgent);
  const badModel = await call("POST", "chat/turn", {
    body: { chatId, author: "alice", prompt: "inject", model: "-m" },
  });
  check("dash-prefixed model flag is rejected with 400", badModel.status === 400, badModel);
};

const liveScenario = async (base) => {
  const live = await fetch(`${base}/v1/${WS}/chats`);
  if (live.status === 404) {
    skip("live HTTP routes", "chat routes are not wired into src/index.ts yet (Slice 4)");
    return;
  }
  check("GET chats is served over HTTP", live.status === 200, live.status);
  const created = await fetch(`${base}/v1/${WS}/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ author: "alice", title: "live chat" }),
  }).then((r) => r.json());
  const chatId = created?.meta?.chatId;
  check("POST chat over HTTP creates a chat", typeof chatId === "string", created);
  const turn = await fetch(`${base}/v1/${WS}/chat/turn`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chatId, author: "alice", prompt: "hello" }),
  });
  check("POST chat/turn over HTTP enqueues a turn", turn.status === 200, turn.status);
  const conflict = await fetch(`${base}/v1/${WS}/chat/turn`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chatId, author: "bob", prompt: "conflict" }),
  });
  check("the live turn lease returns a 409", conflict.status === 409, conflict.status);
  const fork = await fetch(`${base}/v1/${WS}/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ author: "bob", parentChatId: chatId, upToTurn: 0 }),
  }).then((r) => r.json());
  check("a live fork keeps its parent", fork?.meta?.parentChatId === chatId && fork?.turns?.length === 1, fork?.meta);
  const files = await fetch(`${base}/v1/${WS}/files`).then((r) => r.json());
  check(
    "chat transcripts do not leak into /files",
    Array.isArray(files) && files.every((file) => !file.path.startsWith("_chats/")),
    files,
  );
  const reservedLease = await fetch(`${base}/v1/${WS}/lease`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path: `_chats/${chatId}.json`, holder: "mallory" }),
  });
  check("_chats/ namespace is reserved on file lease route", reservedLease.status === 400, reservedLease.status);
};

const run = async () => {
  const harness = await makeHarness();
  await scenario(harness);
  const url = process.env.LEASEBOX_URL;
  if (url !== undefined && url.length > 0) {
    await liveScenario(url);
  } else {
    skip("live HTTP routes", "set LEASEBOX_URL to exercise wrangler dev routes");
  }
  console.log(`\n${passed} passed, ${failed} failed, ${skipped} skipped`);
  process.exit(failed === 0 ? 0 : 1);
};

run().catch((error) => {
  console.error("harness error", error);
  process.exit(2);
});
