import { execFile, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

let BASE = process.env.LEASEBOX_URL ?? "";
const WS_ROOT = process.env.WS_ROOT ?? `gr-${Date.now().toString(36)}`;
const CAPS = {
  maxR2Bytes: 1000000,
  maxWorkspaceBytes: 100000,
  maxWorkspaceFiles: 20,
  maxDailyWrites: 8,
  maxDailyMessages: 4,
  maxLogEntries: 3,
  maxFileBytes: 500,
  maxReadsPerMinute: 12,
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const children = new Set();
const tempDirs = new Set();

const killGroup = (child) => {
  if (!child || typeof child.pid !== "number") return;
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {
      // already gone
    }
  }
};

// Every spawned `wrangler dev` is a detached process-group leader, so the
// group kill takes `workerd` with it. This sweep runs on normal exit and on a
// signal, so neither `process.exit()` nor Ctrl-C can leave a server behind.
const cleanup = () => {
  for (const child of children) killGroup(child);
  children.clear();
  for (const dir of tempDirs) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // best effort
    }
  }
  tempDirs.clear();
};

process.on("exit", cleanup);
for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]]) {
  process.on(signal, () => {
    cleanup();
    process.exit(code);
  });
}

const freePort = async () => {
  const net = await import("node:net");
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
};

const spawnServer = async () => {
  if (process.env.LEASEBOX_URL) return null;
  const port = process.env.GUARDRAIL_PORT ? Number(process.env.GUARDRAIL_PORT) : await freePort();
  const base = `http://127.0.0.1:${port}`;
  const persist = mkdtempSync(join(tmpdir(), "leasebox-gr-state-"));
  tempDirs.add(persist);
  const child = spawn(
    "npx",
    [
      "wrangler",
      "dev",
      "--port",
      String(port),
      "--ip",
      "127.0.0.1",
      "--persist-to",
      persist,
      "--var",
      `GUARDRAILS:${JSON.stringify(CAPS)}`,
    ],
    {
      cwd: new URL("..", import.meta.url).pathname,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    },
  );
  children.add(child);
  const deadline = Date.now() + 90_000;
  for (;;) {
    try {
      const res = await fetch(`${base}/v1/__usage`);
      if (res.ok) {
        return { child, base };
      }
    } catch {
      // not up yet
    }
    if (Date.now() > deadline) {
      killGroup(child);
      throw new Error("guardrail server did not start");
    }
    await sleep(500);
  }
};

let passed = 0;
let failed = 0;

const check = (name, condition, detail) => {
  if (condition) {
    passed += 1;
    console.log(`PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`FAIL  ${name} :: ${JSON.stringify(detail)}`);
  }
};

const call = async (method, path, body) => {
  const res = await fetch(`${BASE}/v1/${path}`, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = { raw: text };
  }
  return { status: res.status, body: parsed };
};

const lease = (ws, path, holder) =>
  call("POST", `${ws}/lease`, { path, holder, ttlMs: 30000 });

const write = (ws, path, holder, expectedEtag, content) =>
  call("PUT", `${ws}/file`, { path, holder, expectedEtag, content });



const run = async () => {
  const server = await spawnServer();
  if (server !== null) BASE = server.base;
  try {
    await scenario();
  } finally {
    if (server !== null) killGroup(server.child);
  }
  return failed === 0 ? 0 : 1;
};

const scenario = async () => {
  const limits = (
    await fetch(`${BASE}/v1/__usage`).then((r) => r.json())
  ).limits;
  check("the server reports its limits", limits.maxDailyWrites === 8, limits);

  const w1 = `${WS_ROOT}-w1`;
  for (let i = 1; i <= 5; i += 1) {
    const l = await lease(w1, `f${i}.md`, "agent-a");
    const w = await write(w1, `f${i}.md`, "agent-a", null, `content ${i}\n`);
    check(`write ${i} is accepted`, w.status === 200, w);
  }

  const page = await call("GET", `${w1}/changes?since=0`);
  check("a stale cursor is told to resync", page.body.resync === true, page.body);
  check("the log reports its oldest retained entry", page.body.oldestRetained === 3, page.body);
  const caughtUp = await call("GET", `${w1}/changes?since=4`);
  check("a cursor inside the window does not resync", caughtUp.body.resync === false, caughtUp.body);

  const w2 = `${WS_ROOT}-w2`;
  let dailyRefusal = null;
  for (let i = 1; i <= 6; i += 1) {
    await lease(w2, `g${i}.md`, "agent-b");
    const w = await write(w2, `g${i}.md`, "agent-b", null, `g ${i}\n`);
    if (w.status === 429) {
      dailyRefusal = w;
      break;
    }
  }
  check(
    "the daily write cap refuses the write",
    dailyRefusal !== null && dailyRefusal.body.reason === "quota",
    dailyRefusal,
  );
  check(
    "the refusal names the limit it hit",
    dailyRefusal?.body.limits?.maxDailyWrites === 8,
    dailyRefusal?.body,
  );
  check("the refusal is a 429", dailyRefusal?.status === 429, dailyRefusal?.status);

  const usage = await fetch(`${BASE}/v1/__usage?ws=${w1}`).then((r) => r.json());
  check("the account counter stopped at the cap", usage.account.writes === 8, usage.account);
  check("the account byte counter is tracked", usage.account.r2Bytes > 0, usage.account);
  check("the workspace byte counter is tracked", usage.workspace.bytes > 0, usage.workspace);

  const w3 = `${WS_ROOT}-w3`;
  // Every read route now spends the same per-workspace burst budget, so the
  // probe derives its length from the cap the server reports instead of
  // hardcoding it: one read over the cap must be the one that is refused.
  const readCap = limits.maxReadsPerMinute;
  const reads = [];
  for (let i = 0; i < readCap + 1; i += 1) {
    reads.push(await call("GET", `${w3}/changes?since=0`));
  }
  check("the read budget allows the first reads", reads[0].status === 200, reads[0]);
  check("the read budget refuses the excess read", reads[readCap].status === 429, reads[readCap]);
  check(
    "the read refusal explains itself",
    reads[readCap].body.error === "read budget exhausted",
    reads[readCap].body,
  );

  const refused = await write(w2, "blocked.md", "agent-b", null, "never stored\n");
  const blocked = await call("GET", `${w2}/content?path=blocked.md`);
  check(
    "a refused write leaves no content behind",
    blocked.status === 404,
    { status: blocked.status, refused: refused.status },
  );

  const repo = mkdtempSync(join(tmpdir(), "leasebox-gr-"));
  tempDirs.add(repo);
  await exec("git", ["init", "-q"], { cwd: repo });
  await exec("git", ["config", "user.email", "gr@test"], { cwd: repo });
  await exec("git", ["config", "user.name", "gr"], { cwd: repo });
  writeFileSync(join(repo, "README.md"), "# repo\n");
  await exec("git", ["add", "-A"], { cwd: repo });
  await exec("git", ["commit", "-q", "-m", "initial"], { cwd: repo });

  await exec(
    process.execPath,
    [new URL("../committer/committer.mjs", import.meta.url).pathname, "once"],
    {
      env: {
        ...process.env,
        WORKER_URL: BASE,
        WORKSPACE: w1,
        REPO_PATH: repo,
        STATE_PATH: join(repo, ".leasebox-state.json"),
      },
    },
  );
  const tracked = (await exec("git", ["ls-files"], { cwd: repo })).stdout.trim().split("\n");
  check(
    "a committer with a stale cursor resyncs the whole workspace",
    [1, 2, 3, 4, 5].every((i) => tracked.includes(`f${i}.md`)),
    { tracked },
  );
  check(
    "the resynced file has the right bytes",
    readFileSync(join(repo, "f3.md"), "utf8") === "content 3\n",
    { content: readFileSync(join(repo, "f3.md"), "utf8") },
  );

  const socket = new WebSocket(
    `${BASE.replace(/^http/, "ws")}/v1/${WS_ROOT}-w4/presence?name=watcher`,
  );
  const messages = [];
  socket.addEventListener("message", (e) => messages.push(JSON.parse(e.data)));
  await new Promise((resolve) => socket.addEventListener("open", resolve));
  await sleep(300);
  for (let i = 1; i <= 8; i += 1) {
    socket.send(JSON.stringify({ focus: `file-${i}.md` }));
    await sleep(120);
  }
  await sleep(400);
  check(
    "the websocket message cap stops the broadcast",
    messages.length <= limits.maxDailyMessages,
    { received: messages.length, cap: limits.maxDailyMessages },
  );
  socket.close();

  console.log(`\n${passed} passed, ${failed} failed`);
};

run()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error("harness error", err);
    process.exit(2);
  });
