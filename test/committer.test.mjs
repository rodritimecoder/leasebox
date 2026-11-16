import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

const BASE = process.env.LEASEBOX_URL ?? "http://127.0.0.1:8787";
const WS = `git-${Date.now().toString(36)}`;
const REPO = mkdtempSync(join(tmpdir(), "leasebox-repo-"));
process.on("exit", () => rmSync(REPO, { recursive: true, force: true }));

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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const call = async (method, path, body) => {
  const res = await fetch(`${BASE}/v1/${WS}${path}`, {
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

const lease = (path, holder) => call("POST", "/lease", { path, holder, ttlMs: 30000 });
const write = (path, holder, expectedEtag, content) =>
  call("PUT", "/file", { path, holder, expectedEtag, content });

const git = async (args) => {
  const { stdout } = await exec("git", args, { cwd: REPO });
  return stdout.trim();
};

const waitFor = async (predicate, timeoutMs = 20000, stepMs = 400) => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await predicate();
    if (value) return value;
    if (Date.now() > deadline) return null;
    await sleep(stepMs);
  }
};

const scenario = async () => {
  await git(["init", "-q"]);
  await git(["config", "user.email", "committer@test"]);
  await git(["config", "user.name", "committer"]);
  writeFileSync(join(REPO, "README.md"), "# repo\n");
  await git(["add", "-A"]);
  await git(["commit", "-q", "-m", "initial"]);

  const { spawn } = await import("node:child_process");
  const committer = spawn(
    process.execPath,
    [new URL("../committer/committer.mjs", import.meta.url).pathname, "run"],
    {
      env: {
        ...process.env,
        WORKER_URL: BASE,
        WORKSPACE: WS,
        REPO_PATH: REPO,
        STATE_PATH: join(REPO, ".leasebox-state.json"),
        POLL_MS: "300",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const committerLog = [];
  committer.stdout.on("data", (d) => committerLog.push(d.toString()));
  committer.stderr.on("data", (d) => committerLog.push(d.toString()));

  try {
    const a = await lease("notes/a.md", "agent-a");
    check("agent A leases notes/a.md", a.status === 200, a);
    const w1 = await write("notes/a.md", "agent-a", null, "hello from a\n");
    check("agent A commits its content", w1.status === 200, w1);

    const b = await lease("notes/b.md", "agent-b");
    check("agent B leases notes/b.md", b.status === 200, b);
    const w2 = await write("notes/b.md", "agent-b", null, "hello from b\n");
    check("agent B commits its content", w2.status === 200, w2);

    const committed = await waitFor(async () => {
      const log = await git(["log", "--oneline"]);
      return log.split("\n").length > 1 ? log : null;
    });
    check("git gains a commit from the worker", committed !== null, { committed });

    const touched = await git(["log", "--name-only", "--pretty=format:"]);
    check("git history contains notes/a.md", touched.includes("notes/a.md"), { touched });
    check("git history contains notes/b.md", touched.includes("notes/b.md"), { touched });

    const aPath = join(REPO, "notes/a.md");
    const bPath = join(REPO, "notes/b.md");
    check("notes/a.md lands on disk", existsSync(aPath), { aPath });
    check("notes/b.md lands on disk", existsSync(bPath), { bPath });
    check(
      "notes/a.md content matches what the agent wrote",
      readFileSync(aPath, "utf8") === "hello from a\n",
      { content: readFileSync(aPath, "utf8") },
    );
    check(
      "notes/b.md content matches what the agent wrote",
      readFileSync(bPath, "utf8") === "hello from b\n",
      { content: readFileSync(bPath, "utf8") },
    );

    const head = await git(["rev-parse", "--short", "HEAD"]);
    await sleep(2000);
    const headLater = await git(["rev-parse", "--short", "HEAD"]);
    check("an idle committer makes no extra commits", head === headLater, { head, headLater });

    const w3 = await write("notes/a.md", "agent-a", w1.body.etag, "hello from a again\n");
    check("agent A rewrites with the current etag", w3.status === 200, w3);

    const rewritten = await waitFor(async () => {
      if (!existsSync(aPath)) return null;
      const content = readFileSync(aPath, "utf8");
      return content === "hello from a again\n" ? content : null;
    });
    check("the working tree picks up the rewrite", rewritten !== null, { rewritten });

    const second = await waitFor(async () => {
      const log = await git(["log", "--oneline"]);
      return log.split("\n").length > 2 ? log : null;
    });
    check("the rewrite lands as its own commit", second !== null, { second });

    const verify = await exec(process.execPath, [
      new URL("../committer/committer.mjs", import.meta.url).pathname,
      "verify",
    ], {
      env: {
        ...process.env,
        WORKER_URL: BASE,
        WORKSPACE: WS,
        REPO_PATH: REPO,
        STATE_PATH: join(REPO, ".leasebox-state.json"),
      },
    }).catch((err) => err);
    const verified = JSON.parse(verify.stdout);
    check("verify reports no drift between worker and git", verified.drift.length === 0, verified);
    check("verify checked both files", verified.checked === 2, verified);
  } finally {
    committer.kill("SIGTERM");
    if (failed > 0) console.log("committer log:\n" + committerLog.join(""));
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
};

scenario().catch((err) => {
  console.error("harness error", err);
  process.exit(2);
});
