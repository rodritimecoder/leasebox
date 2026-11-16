import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const BASE = process.env.LEASEBOX_URL ?? "http://127.0.0.1:8787";
const COMMITTER = new URL("../committer/committer.mjs", import.meta.url).pathname;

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

const TEMP_DIRS = [];
process.on("exit", () => {
  for (const dir of TEMP_DIRS) rmSync(dir, { recursive: true, force: true });
});

const makeRepo = () => {
  const repo = mkdtempSync(join(tmpdir(), "leasebox-cg-"));
  TEMP_DIRS.push(repo);
  writeFileSync(join(repo, "README.md"), "# repo\n");
  return repo;
};

const startCommitter = (repo, env) =>
  spawn(process.execPath, [COMMITTER, "run"], {
    env: {
      ...process.env,
      WORKER_URL: BASE,
      WORKSPACE: `cg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      REPO_PATH: repo,
      STATE_PATH: join(repo, ".leasebox-state.json"),
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });

const stop = (child) => {
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
};

const readState = (repo) => {
  const path = join(repo, ".leasebox-state.json");
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf8"));
};

const run = async () => {
  const repoA = makeRepo();
  const childA = startCommitter(repoA, { POLL_MS: "1500", MAX_POLL_MS: "60000" });
  try {
    await sleep(15_000);
    const state = readState(repoA);
    check("an idle committer keeps a poll record", state !== null, state);
    check(
      "an idle committer backs off instead of polling flat out",
      state !== null && state.polls <= 7,
      { polls: state?.polls, windowSeconds: 15 },
    );
    check(
      "a naive 1.5s poller would have made 10 calls in that window",
      state !== null && state.polls < 10,
      { polls: state?.polls },
    );
  } finally {
    stop(childA);
  }

  const repoB = makeRepo();
  const childB = startCommitter(repoB, { POLL_MS: "200", DAILY_POLL_BUDGET: "3" });
  try {
    await sleep(6000);
    const state = readState(repoB);
    check("a budgeted committer records its polls", state !== null, state);
    check(
      "the committer stops at its daily poll budget",
      state !== null && state.polls <= 4,
      { polls: state?.polls, budget: 3 },
    );
  } finally {
    stop(childB);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
};

run().catch((err) => {
  console.error("harness error", err);
  process.exit(2);
});
