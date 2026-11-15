import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

const num = (name, fallback) => {
  const raw = process.env[name];
  const parsed = raw === undefined ? NaN : Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
};

const config = {
  workerUrl: process.env.WORKER_URL ?? "http://127.0.0.1:8787",
  workspace: process.env.WORKSPACE ?? "default",
  repoPath: resolve(process.env.REPO_PATH ?? "."),
  basePollMs: num("POLL_MS", 2000),
  maxPollMs: num("MAX_POLL_MS", 60000),
  dailyPollBudget: num("DAILY_POLL_BUDGET", 20000),
  push: process.env.GIT_PUSH === "1",
  statePath:
    process.env.STATE_PATH ?? join(process.env.REPO_PATH ?? ".", ".leasebox-state.json"),
};

const safePath = (path) => {
  if (path.length === 0) throw new Error("empty path");
  if (path.startsWith("/") || path.includes("..")) throw new Error(`unsafe path: ${path}`);
  return path;
};

const today = () => new Date().toISOString().slice(0, 10);

const readState = () => {
  if (!existsSync(config.statePath)) return { cursor: 0, day: today(), polls: 0, owned: [] };
  try {
    const parsed = JSON.parse(readFileSync(config.statePath, "utf8"));
    return {
      cursor: parsed.cursor ?? 0,
      day: parsed.day ?? today(),
      polls: parsed.polls ?? 0,
      owned: Array.isArray(parsed.owned) ? parsed.owned : [],
    };
  } catch {
    return { cursor: 0, day: today(), polls: 0, owned: [] };
  }
};

const writeState = (state) => {
  writeFileSync(config.statePath, JSON.stringify(state));
};

const git = async (args) => {
  const { stdout } = await run("git", args, { cwd: config.repoPath });
  return stdout.trim();
};

const workerGet = async (path) => {
  const res = await fetch(`${config.workerUrl}${path}`);
  if (res.status === 429) {
    return { limited: true, status: 429, body: await res.json().catch(() => ({})) };
  }
  if (!res.ok) throw new Error(`GET ${path} -> ${res.status}`);
  return { limited: false, status: res.status, body: await res.json() };
};

const fetchChanges = async (since) =>
  workerGet(`/v1/${config.workspace}/changes?since=${since}&limit=200`);

const fetchFiles = async () => (await workerGet(`/v1/${config.workspace}/files`)).body;

const fetchContent = async (path) => {
  const res = await fetch(
    `${config.workerUrl}/v1/${config.workspace}/content?path=${encodeURIComponent(path)}`,
  );
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`content ${res.status}`);
  return res.json();
};

const digest = (content) =>
  createHash("sha256").update(content).digest("hex").slice(0, 32);

const materialize = (path, content) => {
  const target = join(config.repoPath, safePath(path));
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content, "utf8");
  return target;
};

const removeLocal = (path) => {
  const target = join(config.repoPath, safePath(path));
  if (existsSync(target)) {
    rmSync(target, { force: true });
  }
  return target;
};

const commit = async (written, deleted) => {
  const staged = [];
  const skipped = [];
  for (const p of written) {
    try {
      await git(["add", "--", p]);
      staged.push(p);
    } catch {
      skipped.push(p);
    }
  }
  for (const p of deleted) {
    try {
      await git(["rm", "--cached", "--ignore-unmatch", "--", p]);
      staged.push(p);
    } catch {
      skipped.push(p);
    }
  }
  if (staged.length === 0) return null;
  const changed = await git(["diff", "--cached", "--name-only"]);
  if (changed.length === 0) return null;
  const message = `leasebox: sync ${staged.length} file(s)\n\n${changed
    .split("\n")
    .map((p) => `- ${p}`)
    .join("\n")}`;
  await git(["commit", "-m", message]);
  const sha = await git(["rev-parse", "--short", "HEAD"]);
  if (config.push) {
    await git(["push"]);
  }
  return { sha, files: staged.length, skipped };
};

const resync = async (state) => {
  const files = await fetchFiles();
  const present = new Set(files.map((f) => f.path));
  const written = [];
  const deleted = [];

  for (const file of files) {
    const content = await fetchContent(file.path);
    if (content === null) continue;
    materialize(file.path, content.content);
    written.push(file.path);
  }
  for (const path of state.owned) {
    if (!present.has(path)) {
      removeLocal(path);
      deleted.push(path);
    }
  }

  const result = await commit(written, deleted);
  return { owned: [...present], result };
};

const syncOnce = async (state) => {
  const page = await fetchChanges(state.cursor);
  if (page.limited) {
    return { state, changed: false, limited: true };
  }
  const body = page.body;

  if (body.resync) {
    const result = await resync(state);
    const next = { ...state, cursor: body.head, owned: result.owned };
    writeState(next);
    return { state: next, changed: result.result !== null, commit: result.result };
  }

  if (body.entries.length === 0) {
    return { state, changed: false };
  }

  const written = [];
  const deleted = [];
  const touched = new Set();
  const owned = new Set(state.owned);

  for (const entry of body.entries) {
    if (touched.has(entry.path)) continue;
    touched.add(entry.path);
    if (entry.op === "delete") {
      removeLocal(entry.path);
      owned.delete(entry.path);
      deleted.push(entry.path);
      continue;
    }
    const content = await fetchContent(entry.path);
    if (content === null) {
      removeLocal(entry.path);
      owned.delete(entry.path);
      deleted.push(entry.path);
      continue;
    }
    materialize(entry.path, content.content);
    owned.add(entry.path);
    written.push(entry.path);
  }

  const result = await commit(written, deleted);
  const next = { ...state, cursor: body.head, owned: [...owned] };
  writeState(next);
  return { state: next, changed: result !== null, commit: result };
};

const verify = async () => {
  const files = await fetchFiles();
  const drift = [];
  for (const file of files) {
    const target = join(config.repoPath, safePath(file.path));
    if (!existsSync(target)) {
      drift.push({ path: file.path, problem: "missing locally" });
      continue;
    }
    const local = readFileSync(target, "utf8");
    if (digest(local) !== file.etag) {
      drift.push({ path: file.path, problem: "content differs" });
    }
  }
  return { checked: files.length, drift };
};

const loop = async () => {
  let state = readState();
  let backoff = config.basePollMs;
  console.log(
    `committer: repo=${config.repoPath} ws=${config.workspace} cursor=${state.cursor} ` +
      `poll=${config.basePollMs}ms max=${config.maxPollMs}ms budget=${config.dailyPollBudget}/day`,
  );
  for (;;) {
    if (state.day !== today()) {
      state = { ...state, day: today(), polls: 0 };
      writeState(state);
    }
    if (state.polls >= config.dailyPollBudget) {
      console.error(
        `committer: daily poll budget exhausted (${state.polls}/${config.dailyPollBudget}); sleeping 5m`,
      );
      await new Promise((r) => setTimeout(r, 300_000));
      continue;
    }
    try {
      const result = await syncOnce(state);
      state = result.state;
      if (result.changed) {
        console.log(`committer: committed ${result.commit.sha} (${result.commit.files} files)`);
        backoff = config.basePollMs;
      } else if (result.limited) {
        console.error("committer: read budget exhausted by the worker; backing off");
        backoff = config.maxPollMs;
      } else {
        backoff = Math.min(backoff * 2, config.maxPollMs);
      }
    } catch (err) {
      console.error(`committer: ${err.message}`);
      backoff = Math.min(backoff * 2, config.maxPollMs);
    }
    state.polls += 1;
    writeState(state);
    const jitter = Math.floor(backoff * 0.2 * (Math.random() * 2 - 1));
    await new Promise((r) => setTimeout(r, Math.max(250, backoff + jitter)));
  }
};

const mode = process.argv[2] ?? "run";

if (mode === "verify") {
  const result = await verify();
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.drift.length === 0 ? 0 : 1);
} else if (mode === "once") {
  const state = readState();
  const result = await syncOnce(state);
  console.log(JSON.stringify(result, null, 2));
} else {
  await loop();
}
