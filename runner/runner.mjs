import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

const num = (name, fallback) => {
  const raw = process.env[name];
  const parsed = raw === undefined ? NaN : Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
};

const config = {
  workerUrl: (process.env.WORKER_URL ?? "http://127.0.0.1:8787").replace(/\/+$/, ""),
  workspace: process.env.WORKSPACE ?? "default",
  token: process.env.LEASEBOX_TOKEN ?? "",
  runnerId: process.env.RUNNER_ID || `runner-${randomUUID().slice(0, 8)}`,
  repoPath: resolve(process.env.REPO_PATH ?? "."),
  backend: (process.env.RUNNER_BACKEND ?? "opencode").toLowerCase() === "pi" ? "pi" : "opencode",
  opencodeBin: process.env.OPENCODE_BIN || "opencode",
  opencodeServer: process.env.OPENCODE_SERVER ?? "",
  piBin: process.env.PI_BIN || "pi",
  piArgs: (process.env.PI_EXTRA_ARGS ?? "").split(/\s+/).filter(Boolean),
  gitPush: process.env.GIT_PUSH === "1",
  baseReconnectMs: num("RECONNECT_MS", 1000),
  maxReconnectMs: num("MAX_RECONNECT_MS", 30000),
  chunkThrottleMs: num("CHUNK_THROTTLE_MS", 400),
};

const IGNORED_DIRS = new Set([".git", "node_modules", "_linked"]);
const IGNORED_FILES = new Set([".leasebox-state.json", ".leasebox-runner-state.json"]);

const isLinkedPath = (path) => path === "_linked" || path.startsWith("_linked/");

const safeAlias = (alias) => {
  if (
    typeof alias !== "string" ||
    !/^[a-zA-Z0-9._-]{1,64}$/.test(alias) ||
    alias === "." ||
    alias === ".." ||
    alias.includes("..") ||
    alias.startsWith("__") ||
    alias === "_chats" ||
    alias === "_linked"
  ) {
    throw new Error(`unsafe link alias: ${alias}`);
  }
  return alias;
};

const safePath = (path) => {
  if (typeof path !== "string" || path.length === 0) throw new Error("empty path");
  if (
    path.startsWith("/") ||
    path.includes("..") ||
    path === "_chats" ||
    path.startsWith("_chats/") ||
    isLinkedPath(path)
  ) {
    throw new Error(`unsafe path: ${path}`);
  }
  return path;
};

const safeCliArg = (value, label) => {
  if (typeof value !== "string" || value.length === 0 || value.startsWith("-") || /[\s\0]/.test(value)) {
    throw new Error(`unsafe ${label}`);
  }
  return value;
};

const sha256Hex = (buf) => createHash("sha256").update(buf).digest("hex");

const snapshotRepo = (root) => {
  const hashes = new Map();
  if (!existsSync(root)) return hashes;

  const walk = (dir) => {
    const entries = readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        walk(join(dir, entry.name));
        continue;
      }
      if (!entry.isFile()) continue;
      if (IGNORED_FILES.has(entry.name)) continue;
      const fullPath = join(dir, entry.name);
      const relPath = relative(root, fullPath).split(sep).join("/");
      hashes.set(relPath, sha256Hex(readFileSync(fullPath)));
    }
  };

  walk(root);
  return hashes;
};

const authHeaders = (extra = {}) => {
  const headers = { ...extra };
  if (config.token.length > 0) {
    headers["authorization"] = `Bearer ${config.token}`;
  }
  return headers;
};

const workerFetch = async (path, options = {}) => {
  const url = `${config.workerUrl}/v1/${encodeURIComponent(config.workspace)}${path}`;
  const res = await fetch(url, {
    ...options,
    headers: authHeaders(options.headers ?? {}),
  });
  const text = await res.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = { raw: text };
  }
  return { ok: res.ok, status: res.status, body };
};

const materializeFile = (relPath, content) => {
  const target = join(config.repoPath, safePath(relPath));
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content, "utf8");
};

const removeLocalFile = (relPath) => {
  const target = join(config.repoPath, safePath(relPath));
  if (existsSync(target)) {
    rmSync(target, { force: true });
  }
};

let cursor = 0;

const pullLatest = async () => {
  for (;;) {
    const res = await workerFetch(`/changes?since=${cursor}&limit=200`);
    if (res.status === 429) {
      throw new Error("read budget exhausted while pulling changes");
    }
    if (!res.ok) {
      throw new Error(`GET /changes failed (${res.status})`);
    }
    const page = res.body;

    if (page.resync) {
      const filesRes = await workerFetch("/files");
      if (!filesRes.ok) {
        throw new Error(`GET /files failed (${filesRes.status})`);
      }
      const files = Array.isArray(filesRes.body) ? filesRes.body : [];
      const present = new Set();
      for (const file of files) {
        present.add(file.path);
        const target = join(config.repoPath, safePath(file.path));
        if (existsSync(target)) {
          const localEtag = sha256Hex(readFileSync(target)).slice(0, 32);
          if (localEtag === file.etag) continue;
        }
        const contentRes = await workerFetch(`/content?path=${encodeURIComponent(file.path)}`);
        if (contentRes.ok && contentRes.body && typeof contentRes.body.content === "string") {
          materializeFile(file.path, contentRes.body.content);
        }
      }
      const existingSnapshot = snapshotRepo(config.repoPath);
      for (const relPath of existingSnapshot.keys()) {
        if (!present.has(relPath)) {
          removeLocalFile(relPath);
        }
      }
      cursor = page.head;
      return;
    }

    const entries = Array.isArray(page.entries) ? page.entries : [];
    const latestByPath = new Map();
    for (const entry of entries) {
      latestByPath.set(entry.path, entry);
    }

    for (const [path, entry] of latestByPath.entries()) {
      if (entry.op === "delete") {
        removeLocalFile(path);
        continue;
      }
      const target = join(config.repoPath, safePath(path));
      if (existsSync(target) && entry.etag) {
        const localEtag = sha256Hex(readFileSync(target)).slice(0, 32);
        if (localEtag === entry.etag) continue;
      }
      const contentRes = await workerFetch(`/content?path=${encodeURIComponent(path)}`);
      if (contentRes.status === 404) {
        removeLocalFile(path);
        continue;
      }
      if (!contentRes.ok) {
        throw new Error(`GET /content?path=${path} failed (${contentRes.status})`);
      }
      if (contentRes.body && typeof contentRes.body.content === "string") {
        materializeFile(path, contentRes.body.content);
      }
    }

    if (page.hasMore && entries.length > 0) {
      cursor = entries[entries.length - 1].seq;
      continue;
    }
    cursor = page.head;
    break;
  }
};

const makeWritableTree = (dir) => {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      chmodSync(full, 0o755);
      makeWritableTree(full);
    } else if (entry.isFile()) {
      chmodSync(full, 0o644);
    }
  }
};

const pruneStaleLinkedFiles = (dir, root, present) => {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      pruneStaleLinkedFiles(full, root, present);
      if (readdirSync(full).length === 0) {
        rmSync(full, { recursive: true, force: true });
      }
      continue;
    }
    if (!entry.isFile()) continue;
    const rel = relative(root, full).split(sep).join("/");
    if (!present.has(rel)) {
      chmodSync(full, 0o644);
      rmSync(full, { force: true });
    }
  }
};

const syncLinkedWorkspaces = async () => {
  const res = await workerFetch("/links");
  if (res.status === 404) return;
  if (res.status === 429) {
    throw new Error("read budget exhausted while listing links");
  }
  if (!res.ok) {
    throw new Error(`GET /links failed (${res.status})`);
  }
  const links = Array.isArray(res.body?.links) ? res.body.links : [];
  const linkedRoot = join(config.repoPath, "_linked");
  if (links.length === 0) {
    if (existsSync(linkedRoot)) {
      makeWritableTree(linkedRoot);
      rmSync(linkedRoot, { recursive: true, force: true });
    }
    return;
  }

  mkdirSync(linkedRoot, { recursive: true });
  const activeAliases = new Set();

  for (const link of links) {
    const alias = safeAlias(link.alias ?? link.target);
    activeAliases.add(alias);
    const filesRes = await workerFetch(`/linked/${encodeURIComponent(alias)}/files`);
    if (filesRes.status === 429) {
      throw new Error(`read budget exhausted while listing linked workspace ${alias}`);
    }
    if (!filesRes.ok) {
      throw new Error(`GET /linked/${alias}/files failed (${filesRes.status})`);
    }
    const files = Array.isArray(filesRes.body) ? filesRes.body : [];
    const aliasDir = join(linkedRoot, alias);
    mkdirSync(aliasDir, { recursive: true });
    const present = new Set();

    for (const file of files) {
      const rel = safePath(file.path);
      present.add(rel);
      const target = join(aliasDir, rel);
      if (existsSync(target) && file.etag) {
        const localEtag = sha256Hex(readFileSync(target)).slice(0, 32);
        if (localEtag === file.etag) {
          chmodSync(target, 0o444);
          continue;
        }
      }
      const contentRes = await workerFetch(
        `/linked/${encodeURIComponent(alias)}/content?path=${encodeURIComponent(rel)}`,
      );
      if (contentRes.status === 404) continue;
      if (contentRes.status === 429) {
        throw new Error(`read budget exhausted while reading linked file ${alias}/${rel}`);
      }
      if (!contentRes.ok) {
        throw new Error(`GET /linked/${alias}/content?path=${rel} failed (${contentRes.status})`);
      }
      if (contentRes.body && typeof contentRes.body.content === "string") {
        mkdirSync(dirname(target), { recursive: true });
        if (existsSync(target)) {
          chmodSync(target, 0o644);
        }
        writeFileSync(target, contentRes.body.content, "utf8");
        chmodSync(target, 0o444);
      }
    }

    pruneStaleLinkedFiles(aliasDir, aliasDir, present);
  }

  for (const entry of readdirSync(linkedRoot, { withFileTypes: true })) {
    if (!activeAliases.has(entry.name)) {
      const sub = join(linkedRoot, entry.name);
      if (entry.isDirectory()) makeWritableTree(sub);
      else if (entry.isFile()) chmodSync(sub, 0o644);
      rmSync(sub, { recursive: true, force: true });
    }
  }
};

const acquireLease = async (relPath, holder) => {
  const maxAttempts = 8;
  let last = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const leaseRes = await workerFetch("/lease", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: relPath, holder, ttlMs: 30000 }),
    });
    last = leaseRes;
    if (leaseRes.ok && leaseRes.body?.ok) return leaseRes;
    if (
      leaseRes.status === 409 &&
      leaseRes.body?.reason === "held" &&
      typeof leaseRes.body?.holder === "string" &&
      leaseRes.body.holder.startsWith("runner:") &&
      attempt < maxAttempts
    ) {
      await new Promise((r) => setTimeout(r, 60));
      continue;
    }
    break;
  }
  return last;
};

const pushDiffs = async (chatId, before, after) => {
  const holder = `runner:${config.runnerId}:${chatId}`;

  const toWrite = [];
  for (const [relPath, afterHash] of after.entries()) {
    if (isLinkedPath(relPath)) continue;
    if (before.get(relPath) !== afterHash) {
      toWrite.push(relPath);
    }
  }

  const toDelete = [];
  for (const relPath of before.keys()) {
    if (isLinkedPath(relPath)) continue;
    if (!after.has(relPath)) {
      toDelete.push(relPath);
    }
  }

  for (const relPath of toWrite) {
    const beforeHash = before.get(relPath);
    const expectedEtag = beforeHash !== undefined ? beforeHash.slice(0, 32) : null;
    const content = readFileSync(join(config.repoPath, relPath), "utf8");
    const leaseRes = await acquireLease(relPath, holder);
    if (!leaseRes?.ok || !leaseRes.body?.ok) {
      throw new Error(`lease failed for ${relPath}: ${JSON.stringify(leaseRes?.body)}`);
    }
    try {
      const writeRes = await workerFetch("/file", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          path: relPath,
          holder,
          expectedEtag,
          content,
        }),
      });
      if (!writeRes.ok || !writeRes.body?.ok) {
        throw new Error(
          `write failed (${writeRes.status} ${writeRes.body?.reason ?? "error"}) for ${relPath}: ${JSON.stringify(writeRes.body)}`,
        );
      }
    } finally {
      await workerFetch("/lease", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ path: relPath, holder }),
      }).catch(() => {});
    }
  }

  for (const relPath of toDelete) {
    const beforeHash = before.get(relPath);
    const expectedEtag = beforeHash !== undefined ? beforeHash.slice(0, 32) : null;
    const leaseRes = await acquireLease(relPath, holder);
    if (!leaseRes?.ok || !leaseRes.body?.ok) {
      throw new Error(`delete lease failed for ${relPath}: ${JSON.stringify(leaseRes?.body)}`);
    }
    try {
      if (leaseRes.body.etag !== null) {
        if (expectedEtag !== null && leaseRes.body.etag !== expectedEtag) {
          throw new Error(
            `delete failed (409 stale) for ${relPath}: currentEtag=${leaseRes.body.etag} expectedEtag=${expectedEtag}`,
          );
        }
        const delRes = await workerFetch("/file", {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ path: relPath, holder }),
        });
        if (!delRes.ok || !delRes.body?.ok) {
          throw new Error(`delete failed for ${relPath}: ${JSON.stringify(delRes.body)}`);
        }
      }
    } finally {
      await workerFetch("/lease", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ path: relPath, holder }),
      }).catch(() => {});
    }
  }
};

const buildOpencodeArgs = (job) => {
  const args = ["run", "--format", "json"];
  if (config.opencodeServer) {
    args.push("--server", config.opencodeServer);
  }
  if (job.opencodeSessionId) {
    args.push("--session", job.opencodeSessionId);
  } else if (job.isForkFirstTurn && job.parentSessionId) {
    args.push("--session", job.parentSessionId, "--fork");
  }
  if (Array.isArray(job.files)) {
    for (const f of job.files) {
      if (typeof f === "string" && f.length > 0) {
        args.push("--file", safePath(f));
      }
    }
  }
  if (job.agent) {
    args.push("--agent", safeCliArg(job.agent, "agent"));
  }
  if (job.model) {
    args.push("--model", safeCliArg(job.model, "model"));
  }
  if (typeof job.prompt === "string" && job.prompt.startsWith("-")) {
    args.push("--", job.prompt);
  } else {
    args.push(job.prompt);
  }
  return args;
};

const buildPiArgs = (job) => {
  const args = ["--print", "--mode", "json", ...config.piArgs];
  if (job.opencodeSessionId) {
    args.push("--session", safeCliArg(job.opencodeSessionId, "sessionId"));
  } else if (job.isForkFirstTurn && job.parentSessionId) {
    args.push("--fork", safeCliArg(job.parentSessionId, "parentSessionId"));
  }
  if (job.model) {
    args.push("--model", safeCliArg(job.model, "model"));
  }
  args.push("--");
  if (Array.isArray(job.files)) {
    for (const f of job.files) {
      if (typeof f === "string" && f.length > 0) {
        args.push(`@${safePath(f)}`);
      }
    }
  }
  args.push(job.prompt);
  return args;
};

const extractPiTextContent = (content) => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block) => block && block.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join("");
};

let activeWs = null;
const pendingOutbound = [];

const sendWs = (payload) => {
  const encoded = JSON.stringify(payload);
  if (activeWs && activeWs.readyState === WebSocket.OPEN) {
    activeWs.send(encoded);
    return true;
  }
  if (payload.type === "done" || payload.type === "error") {
    pendingOutbound.push(encoded);
  }
  return false;
};

const runOpencodeJob = (job) =>
  new Promise((resolveRun) => {
    const isPi = config.backend === "pi";
    const bin = isPi ? config.piBin : config.opencodeBin;
    const args = isPi ? buildPiArgs(job) : buildOpencodeArgs(job);
    const child = spawn(bin, args, {
      cwd: config.repoPath,
      stdio: ["ignore", "pipe", "pipe"],
      env: process.env,
    });

    let opencodeSessionId = job.opencodeSessionId ?? null;
    let fullText = "";
    const allToolEvents = [];
    const seenTextParts = new Map();
    let errorMsg = null;
    let stderrText = "";
    let lineBuf = "";

    let pendingText = "";
    let pendingTools = [];
    let lastChunkSentAt = 0;
    let chunkTimer = null;

    const flushChunk = () => {
      if (chunkTimer) {
        clearTimeout(chunkTimer);
        chunkTimer = null;
      }
      if (pendingText.length === 0 && pendingTools.length === 0) return;
      const chunkPayload = {
        type: "chunk",
        chatId: job.chatId,
        jobId: job.jobId,
        text: pendingText,
        toolEvents: pendingTools,
      };
      pendingText = "";
      pendingTools = [];
      lastChunkSentAt = Date.now();
      sendWs(chunkPayload);
    };

    const scheduleChunk = () => {
      if (pendingText.length === 0 && pendingTools.length === 0) return;
      const elapsed = Date.now() - lastChunkSentAt;
      if (elapsed >= config.chunkThrottleMs) {
        flushChunk();
      } else if (!chunkTimer) {
        chunkTimer = setTimeout(flushChunk, Math.max(10, config.chunkThrottleMs - elapsed));
      }
    };

    const handleLine = (rawLine) => {
      const line = rawLine.trim();
      if (!line) return;
      let ev;
      try {
        ev = JSON.parse(line);
      } catch {
        return;
      }
      if (typeof ev !== "object" || ev === null) return;

      const sid = ev.type === "session" && typeof ev.id === "string"
        ? ev.id
        : (ev.sessionID ?? ev.sessionId ?? ev.part?.sessionID ?? ev.part?.sessionId);
      if (typeof sid === "string" && sid.length > 0) {
        opencodeSessionId = sid;
      }

      if (isPi) {
        if (
          ev.type === "message_update" &&
          ev.assistantMessageEvent?.type === "text_delta" &&
          typeof ev.assistantMessageEvent.delta === "string"
        ) {
          const delta = ev.assistantMessageEvent.delta;
          if (delta.length > 0) {
            fullText += delta;
            pendingText += delta;
          }
        } else if (ev.type === "message_end" && ev.message?.role === "assistant" && fullText.length === 0) {
          const finalText = extractPiTextContent(ev.message.content);
          if (finalText.length > 0) {
            fullText += finalText;
            pendingText += finalText;
          }
        } else if (ev.type === "tool_execution_end" && typeof ev.toolName === "string") {
          const toolEv = {
            id: ev.toolCallId,
            tool: ev.toolName,
            status: ev.isError ? "error" : "completed",
            title: ev.toolName,
            output: extractPiTextContent(ev.result?.content),
          };
          allToolEvents.push(toolEv);
          pendingTools.push(toolEv);
        } else if (ev.type === "agent_settled" && ev.aborted) {
          errorMsg = errorMsg ?? "pi agent run aborted";
        } else if (ev.type === "error") {
          errorMsg = ev.error?.message ?? ev.message ?? JSON.stringify(ev.error ?? ev);
        }
        scheduleChunk();
        return;
      }

      let delta = "";
      if (ev.type === "text" && typeof ev.part?.text === "string") {
        const partId = ev.part.id;
        if (typeof partId === "string" && partId.length > 0) {
          const prev = seenTextParts.get(partId) ?? "";
          delta = ev.part.text.startsWith(prev)
            ? ev.part.text.slice(prev.length)
            : ev.part.text;
          seenTextParts.set(partId, ev.part.text);
        } else {
          delta = ev.part.text;
        }
      } else if (typeof ev.delta === "string") {
        delta = ev.delta;
      } else if (ev.type === "text" && typeof ev.text === "string") {
        delta = ev.text;
      }

      if (delta.length > 0) {
        fullText += delta;
        pendingText += delta;
      }

      if (ev.type === "tool_use" || ev.type === "tool" || ev.part?.type === "tool") {
        const toolName = ev.part?.tool ?? ev.tool ?? ev.name;
        if (typeof toolName === "string" && toolName.length > 0) {
          const toolEv = {
            id: ev.part?.callID ?? ev.part?.id ?? ev.id,
            tool: toolName,
            status: ev.part?.state?.status ?? ev.status ?? "completed",
            title: ev.part?.state?.title ?? ev.title,
            input: ev.part?.state?.input ?? ev.input,
            output: typeof ev.part?.state?.output === "string" ? ev.part.state.output : ev.output,
          };
          allToolEvents.push(toolEv);
          pendingTools.push(toolEv);
        }
      }

      if (ev.type === "error") {
        errorMsg =
          ev.error?.data?.message ??
          ev.error?.message ??
          ev.message ??
          JSON.stringify(ev.error ?? ev);
      }

      scheduleChunk();
    };

    child.stdout.on("data", (chunk) => {
      lineBuf += chunk.toString("utf8");
      for (;;) {
        const idx = lineBuf.indexOf("\n");
        if (idx === -1) break;
        const line = lineBuf.slice(0, idx);
        lineBuf = lineBuf.slice(idx + 1);
        handleLine(line);
      }
    });

    child.stderr.on("data", (chunk) => {
      stderrText += chunk.toString("utf8");
    });

    child.on("error", (err) => {
      if (chunkTimer) clearTimeout(chunkTimer);
      resolveRun({
        ok: false,
        error: err.message,
        opencodeSessionId,
        text: fullText,
        toolEvents: allToolEvents,
      });
    });

    child.on("close", (code) => {
      if (lineBuf.trim().length > 0) {
        handleLine(lineBuf);
        lineBuf = "";
      }
      if (chunkTimer) {
        clearTimeout(chunkTimer);
        chunkTimer = null;
      }
      if (code === 0 && errorMsg === null) {
        resolveRun({
          ok: true,
          opencodeSessionId,
          text: fullText,
          toolEvents: allToolEvents,
        });
      } else {
        resolveRun({
          ok: false,
          error: errorMsg || stderrText.trim() || `opencode exited with code ${code}`,
          opencodeSessionId,
          text: fullText,
          toolEvents: allToolEvents,
        });
      }
    });
  });

const handleJob = async (job) => {
  try {
    mkdirSync(config.repoPath, { recursive: true });
    await pullLatest();
    await syncLinkedWorkspaces();
    const before = snapshotRepo(config.repoPath);
    const result = await runOpencodeJob(job);

    if (!result.ok) {
      sendWs({
        type: "error",
        chatId: job.chatId,
        jobId: job.jobId,
        error: result.error,
      });
      return;
    }

    const after = snapshotRepo(config.repoPath);
    await pushDiffs(job.chatId, before, after);

    sendWs({
      type: "done",
      chatId: job.chatId,
      jobId: job.jobId,
      opencodeSessionId: result.opencodeSessionId,
      text: result.text,
      toolEvents: result.toolEvents,
    });
  } catch (err) {
    sendWs({
      type: "error",
      chatId: job.chatId,
      jobId: job.jobId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};

let jobChain = Promise.resolve();
let backoff = config.baseReconnectMs;
let reconnectTimer = null;
let shuttingDown = false;

const runnerWsUrl = () => {
  const wsBase = config.workerUrl.replace(/^http:/, "ws:").replace(/^https:/, "wss:");
  const base = `${wsBase}/v1/${encodeURIComponent(config.workspace)}/runner`;
  const params = new URLSearchParams({ runnerId: config.runnerId });
  if (config.token.length > 0) params.set("token", config.token);
  return `${base}?${params.toString()}`;
};

const scheduleReconnect = () => {
  if (shuttingDown || reconnectTimer !== null) return;
  const jitter = Math.floor(backoff * 0.2 * (Math.random() * 2 - 1));
  const delay = Math.max(100, backoff + jitter);
  backoff = Math.min(backoff * 2, config.maxReconnectMs);
  console.log(`runner: reconnecting in ${delay}ms`);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, delay);
};

const STABLE_CONNECTION_MS = num("STABLE_CONNECTION_MS", 5000);

const connect = () => {
  if (shuttingDown) return;
  const url = runnerWsUrl();
  const ws = new WebSocket(url);
  activeWs = ws;
  let openedAt = null;

  ws.addEventListener("open", () => {
    openedAt = Date.now();
    console.log(`runner: connected ws=${config.workspace} repo=${config.repoPath}`);
    while (pendingOutbound.length > 0 && ws.readyState === WebSocket.OPEN) {
      ws.send(pendingOutbound.shift());
    }
  });

  ws.addEventListener("message", (event) => {
    const raw = typeof event.data === "string" ? event.data : String(event.data);
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (msg && msg.type === "job" && msg.job) {
      const job = msg.job;
      jobChain = jobChain.then(() => handleJob(job));
    }
  });

  ws.addEventListener("close", () => {
    if (activeWs === ws) activeWs = null;
    if (openedAt !== null && Date.now() - openedAt >= STABLE_CONNECTION_MS) {
      backoff = config.baseReconnectMs;
    }
    scheduleReconnect();
  });

  ws.addEventListener("error", (err) => {
    console.error(`runner: ws error ${err.message ?? ""}`);
  });
};

const shutdown = () => {
  shuttingDown = true;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (activeWs) {
    try {
      activeWs.close(1000, "shutdown");
    } catch {
      // ignore
    }
  }
  process.exit(0);
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

console.log(
  `runner: starting worker=${config.workerUrl} ws=${config.workspace} repo=${config.repoPath} bin=${config.opencodeBin}`,
);
connect();
