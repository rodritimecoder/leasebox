import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TOKEN = "multi-runner-test-secret";
const WS = `mr-${Date.now().toString(36)}`;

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

const waitFor = async (predicate, timeoutMs = 20_000, stepMs = 80) => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const val = await predicate();
    if (val) return val;
    if (Date.now() > deadline) return null;
    await sleep(stepMs);
  }
};

const freePort = () =>
  new Promise((resolve, reject) => {
    const s = createNetServer();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const addr = s.address();
      s.close(() => resolve(addr.port));
    });
  });

const children = new Set();
const tempDirs = new Set();

const killGroup = (child) => {
  if (!child || typeof child.pid !== "number") return;
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {}
  }
};

const cleanup = () => {
  for (const child of children) killGroup(child);
  children.clear();
  for (const dir of tempDirs) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {}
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

const spawnWorker = async (persistDir) => {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const logs = [];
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
      persistDir,
      "--var",
      `LEASEBOX_TOKEN:${TOKEN}`,
      "--var",
      `GUARDRAILS:${JSON.stringify({ maxReadsPerMinute: 300 })}`,
    ],
    {
      cwd: new URL("..", import.meta.url).pathname,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    },
  );
  child.stdout.on("data", (d) => logs.push(d.toString()));
  child.stderr.on("data", (d) => logs.push(d.toString()));
  children.add(child);

  const deadline = Date.now() + 90_000;
  for (;;) {
    try {
      const res = await fetch(`${base}/v1/__usage`, {
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      if (res.ok) return { child, base, logs };
    } catch {}
    if (Date.now() > deadline) {
      killGroup(child);
      throw new Error(`wrangler dev failed to start:\n${logs.join("")}`);
    }
    await sleep(400);
  }
};

const api = async (base, method, path, body) => {
  const headers = { authorization: `Bearer ${TOKEN}` };
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`${base}/v1/${WS}${path}`, {
    method,
    headers,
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

const createMockOpencode = (binDir, logPath) => {
  const scriptPath = join(binDir, "opencode");
  const script = `#!/usr/bin/env node
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const argv = process.argv.slice(2);
const prompt = argv[argv.length - 1] ?? "{}";
const spec = JSON.parse(prompt);
const startedAt = Date.now();

if (spec.delayMs) {
  await new Promise((r) => setTimeout(r, spec.delayMs));
}

if (spec.writeFile) {
  const full = join(process.cwd(), spec.writeFile);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, spec.writeContent ?? "", "utf8");
}

const finishedAt = Date.now();
appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({
  runnerId: process.env.RUNNER_ID,
  tag: spec.tag,
  argv,
  startedAt,
  finishedAt,
}) + "\\n");

const sessionID = spec.sessionId || ("ses-" + spec.tag);
process.stdout.write(JSON.stringify({
  type: "text",
  timestamp: finishedAt,
  sessionID,
  part: { id: "prt_1", type: "text", text: "ok:" + spec.tag, sessionID },
}) + "\\n");
process.stdout.write(JSON.stringify({
  type: "step_finish",
  timestamp: finishedAt,
  sessionID,
  part: { id: "prt_end", type: "step-finish", reason: "stop", sessionID },
}) + "\\n");
`;
  writeFileSync(scriptPath, script, "utf8");
  chmodSync(scriptPath, 0o755);
  return scriptPath;
};

const readLog = (logPath) => {
  if (!existsSync(logPath)) return [];
  return readFileSync(logPath, "utf8")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => JSON.parse(l));
};

const spawnRunner = (base, runnerId, repoPath, mockBin) => {
  const logs = [];
  const proc = spawn(
    process.execPath,
    [new URL("../runner/runner.mjs", import.meta.url).pathname],
    {
      env: {
        ...process.env,
        WORKER_URL: base,
        WORKSPACE: WS,
        LEASEBOX_TOKEN: TOKEN,
        RUNNER_ID: runnerId,
        REPO_PATH: repoPath,
        OPENCODE_BIN: mockBin,
        RECONNECT_MS: "200",
      },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    },
  );
  proc.stdout.on("data", (d) => logs.push(d.toString()));
  proc.stderr.on("data", (d) => logs.push(d.toString()));
  children.add(proc);
  return { proc, logs };
};

const run = async () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), "leasebox-mr-test-"));
  tempDirs.add(tmpRoot);
  const persistDir = join(tmpRoot, "persist");
  const binDir = join(tmpRoot, "bin");
  const repoAlpha = join(tmpRoot, "repo-alpha");
  const repoBeta = join(tmpRoot, "repo-beta");
  const logPath = join(tmpRoot, "invocations.jsonl");
  mkdirSync(persistDir, { recursive: true });
  mkdirSync(binDir, { recursive: true });
  mkdirSync(repoAlpha, { recursive: true });
  mkdirSync(repoBeta, { recursive: true });

  const mockBin = createMockOpencode(binDir, logPath);
  const worker = await spawnWorker(persistDir);
  const base = worker.base;
  const wsBase = base.replace(/^http/, "ws");
  let runnerAlpha = null;
  let runnerBeta = null;
  let presenceWs = null;

  try {
    const events = [];
    presenceWs = new WebSocket(
      `${wsBase}/v1/${WS}/presence?name=observer&token=${encodeURIComponent(TOKEN)}`,
    );
    presenceWs.addEventListener("message", (ev) => {
      events.push(JSON.parse(String(ev.data)));
    });
    await new Promise((resolve, reject) => {
      presenceWs.addEventListener("open", resolve);
      presenceWs.addEventListener("error", reject);
    });

    runnerAlpha = spawnRunner(base, "runner-alpha", repoAlpha, mockBin);
    runnerBeta = spawnRunner(base, "runner-beta", repoBeta, mockBin);

    const bothOnline = await waitFor(async () => {
      const st = await api(base, "GET", "/runner/status");
      const ids = (st.body?.runners ?? []).map((r) => r.runnerId);
      return ids.includes("runner-alpha") && ids.includes("runner-beta") ? st.body : null;
    });
    check(
      "/runner/status lists both runner-alpha and runner-beta",
      bothOnline !== null && bothOnline.online === true && bothOnline.runners.length === 2,
      bothOnline,
    );

    const waitTerminal = async (chatId, afterIndex) =>
      waitFor(() =>
        events
          .slice(afterIndex)
          .find((m) => m.type === "chat_event" && m.chatId === chatId && (m.event === "done" || m.event === "error")) ?? null,
      );

    const chatACreated = await api(base, "POST", "/chat", { author: "alice", title: "Chat A" });
    const chatBCreated = await api(base, "POST", "/chat", { author: "bob", title: "Chat B" });
    const chatAId = chatACreated.body?.meta?.chatId;
    const chatBId = chatBCreated.body?.meta?.chatId;

    const markA = events.length;
    await Promise.all([
      api(base, "POST", "/chat/turn", {
        chatId: chatAId,
        author: "alice",
        prompt: JSON.stringify({
          tag: "par-a",
          delayMs: 700,
          writeFile: "notes/from-a.md",
          writeContent: "alpha wrote\n",
          sessionId: "ses-chat-a",
        }),
      }),
      api(base, "POST", "/chat/turn", {
        chatId: chatBId,
        author: "bob",
        prompt: JSON.stringify({
          tag: "par-b",
          delayMs: 700,
          writeFile: "notes/from-b.md",
          writeContent: "beta wrote\n",
          sessionId: "ses-chat-b",
        }),
      }),
    ]);

    const [evA, evB] = await Promise.all([
      waitTerminal(chatAId, markA),
      waitTerminal(chatBId, markA),
    ]);
    check(
      "parallel disjoint turns both complete with done",
      evA?.event === "done" && evB?.event === "done",
      { evA, evB },
    );

    const log1 = readLog(logPath);
    const recA = log1.find((r) => r.tag === "par-a");
    const recB = log1.find((r) => r.tag === "par-b");
    const runnerForA = recA?.runnerId;
    const runnerForB = recB?.runnerId;

    check(
      "parallel disjoint turns execute concurrently across distinct runners",
      recA !== undefined &&
        recB !== undefined &&
        runnerForA !== runnerForB &&
        Math.max(recA.startedAt, recB.startedAt) < Math.min(recA.finishedAt, recB.finishedAt),
      { recA, recB },
    );

    const fileA = await api(base, "GET", "/content?path=notes%2Ffrom-a.md");
    const fileB = await api(base, "GET", "/content?path=notes%2Ffrom-b.md");
    const metaA = await api(base, "GET", "/file?path=notes%2Ffrom-a.md");
    const metaB = await api(base, "GET", "/file?path=notes%2Ffrom-b.md");
    check(
      "disjoint files committed with released leases",
      fileA.body?.content === "alpha wrote\n" &&
        fileB.body?.content === "beta wrote\n" &&
        metaA.body?.holder === null &&
        metaB.body?.holder === null,
      { fileA, fileB, metaA, metaB },
    );

    const seedLease = await api(base, "POST", "/lease", {
      path: "notes/shared.md",
      holder: "alice",
      ttlMs: 30_000,
    });
    await api(base, "PUT", "/file", {
      path: "notes/shared.md",
      holder: "alice",
      expectedEtag: seedLease.body?.etag ?? null,
      content: "v1\n",
    });
    await api(base, "DELETE", "/lease", { path: "notes/shared.md", holder: "alice" });

    const markB = events.length;
    await Promise.all([
      api(base, "POST", "/chat/turn", {
        chatId: chatAId,
        author: "alice",
        prompt: JSON.stringify({
          tag: "race-win",
          delayMs: 150,
          writeFile: "notes/shared.md",
          writeContent: "winner-edit\n",
          sessionId: "ses-chat-a",
        }),
      }),
      api(base, "POST", "/chat/turn", {
        chatId: chatBId,
        author: "bob",
        prompt: JSON.stringify({
          tag: "race-lose",
          delayMs: 900,
          writeFile: "notes/shared.md",
          writeContent: "loser-clobber\n",
          sessionId: "ses-chat-b",
        }),
      }),
    ]);

    const [winEv, loseEv] = await Promise.all([
      waitTerminal(chatAId, markB),
      waitTerminal(chatBId, markB),
    ]);
    check("same-file race winner succeeds with done", winEv?.event === "done", winEv);
    check(
      "same-file race loser fails with 409 stale",
      loseEv?.event === "error" &&
        String(loseEv.meta?.error ?? "").includes("409") &&
        String(loseEv.meta?.error ?? "").includes("stale"),
      loseEv,
    );

    const sharedAfter = await api(base, "GET", "/content?path=notes%2Fshared.md");
    const sharedMeta = await api(base, "GET", "/file?path=notes%2Fshared.md");
    check(
      "winner content preserved and lease released after stale refusal",
      sharedAfter.body?.content === "winner-edit\n" && sharedMeta.body?.holder === null,
      { sharedAfter, sharedMeta },
    );

    const markNew = events.length;
    await Promise.all([
      api(base, "POST", "/chat/turn", {
        chatId: chatAId,
        author: "alice",
        prompt: JSON.stringify({
          tag: "new-win",
          delayMs: 150,
          writeFile: "notes/race-new.md",
          writeContent: "created-first\n",
          sessionId: "ses-chat-a",
        }),
      }),
      api(base, "POST", "/chat/turn", {
        chatId: chatBId,
        author: "bob",
        prompt: JSON.stringify({
          tag: "new-lose",
          delayMs: 900,
          writeFile: "notes/race-new.md",
          writeContent: "created-second\n",
          sessionId: "ses-chat-b",
        }),
      }),
    ]);

    const [newWinEv, newLoseEv] = await Promise.all([
      waitTerminal(chatAId, markNew),
      waitTerminal(chatBId, markNew),
    ]);
    check("concurrent new-file race winner succeeds", newWinEv?.event === "done", newWinEv);
    check(
      "concurrent new-file race loser fails with 409 stale",
      newLoseEv?.event === "error" &&
        String(newLoseEv.meta?.error ?? "").includes("409") &&
        String(newLoseEv.meta?.error ?? "").includes("stale"),
      newLoseEv,
    );
    const raceNewAfter = await api(base, "GET", "/content?path=notes%2Frace-new.md");
    const raceNewMeta = await api(base, "GET", "/file?path=notes%2Frace-new.md");
    check(
      "new-file race preserves winner content and releases lease",
      raceNewAfter.body?.content === "created-first\n" && raceNewMeta.body?.holder === null,
      { raceNewAfter, raceNewMeta },
    );

    for (let i = 1; i <= 3; i += 1) {
      const mA = events.length;
      await api(base, "POST", "/chat/turn", {
        chatId: chatAId,
        author: "alice",
        prompt: JSON.stringify({ tag: `aff-a-${i}`, delayMs: 20, sessionId: "ses-chat-a" }),
      });
      const rA = await waitTerminal(chatAId, mA);
      check(`follow-up chat-a turn ${i} completes`, rA?.event === "done", rA);

      const mB = events.length;
      await api(base, "POST", "/chat/turn", {
        chatId: chatBId,
        author: "bob",
        prompt: JSON.stringify({ tag: `aff-b-${i}`, delayMs: 20, sessionId: "ses-chat-b" }),
      });
      const rB = await waitTerminal(chatBId, mB);
      check(`follow-up chat-b turn ${i} completes`, rB?.event === "done", rB);
    }

    const logAff = readLog(logPath);
    const affARunners = [1, 2, 3].map((i) => logAff.find((r) => r.tag === `aff-a-${i}`)?.runnerId);
    const affBRunners = [1, 2, 3].map((i) => logAff.find((r) => r.tag === `aff-b-${i}`)?.runnerId);
    check(
      "follow-up turns for chat-a preserve runner affinity",
      affARunners.every((id) => id === runnerForA),
      { runnerForA, affARunners },
    );
    check(
      "follow-up turns for chat-b preserve runner affinity",
      affBRunners.every((id) => id === runnerForB),
      { runnerForB, affBRunners },
    );

    const forkRes = await api(base, "POST", "/chat", {
      author: "alice",
      parentChatId: chatAId,
    });
    const forkId = forkRes.body?.meta?.chatId;
    const markFork = events.length;
    await api(base, "POST", "/chat/turn", {
      chatId: forkId,
      author: "alice",
      prompt: JSON.stringify({ tag: "fork-a-1", delayMs: 20, sessionId: "ses-fork-a" }),
    });
    const forkEv = await waitTerminal(forkId, markFork);
    const forkRec = readLog(logPath).find((r) => r.tag === "fork-a-1");
    check(
      "forked chat first turn preserves parent runner affinity",
      forkEv?.event === "done" && forkRec?.runnerId === runnerForA,
      { forkEv, forkRec, runnerForA },
    );

    const ownerProc = runnerForA === "runner-alpha" ? runnerAlpha.proc : runnerBeta.proc;
    const survivorId = runnerForA === "runner-alpha" ? "runner-beta" : "runner-alpha";
    killGroup(ownerProc);
    children.delete(ownerProc);

    const singleRunner = await waitFor(async () => {
      const st = await api(base, "GET", "/runner/status");
      const ids = (st.body?.runners ?? []).map((r) => r.runnerId);
      return ids.length === 1 && ids[0] === survivorId ? st.body : null;
    });
    check("remaining runner stays online after owner disconnects", singleRunner !== null, singleRunner);

    const markFallback = events.length;
    await api(base, "POST", "/chat/turn", {
      chatId: chatAId,
      author: "alice",
      prompt: JSON.stringify({ tag: "fallback-a", delayMs: 20, sessionId: "ses-chat-a" }),
    });
    const fallbackEv = await waitTerminal(chatAId, markFallback);
    const fallbackRec = readLog(logPath).find((r) => r.tag === "fallback-a");
    check(
      "turn falls back to surviving runner when preferred runner is offline",
      fallbackEv?.event === "done" && fallbackRec?.runnerId === survivorId,
      { fallbackEv, fallbackRec, survivorId },
    );
  } finally {
    if (presenceWs) {
      try { presenceWs.close(); } catch {}
    }
    if (runnerAlpha) {
      killGroup(runnerAlpha.proc);
      children.delete(runnerAlpha.proc);
    }
    if (runnerBeta) {
      killGroup(runnerBeta.proc);
      children.delete(runnerBeta.proc);
    }
    killGroup(worker.child);
    if (failed > 0) {
      console.log("\nrunnerAlpha logs:\n" + (runnerAlpha?.logs.join("") ?? ""));
      console.log("\nrunnerBeta logs:\n" + (runnerBeta?.logs.join("") ?? ""));
      console.log("\nworker logs:\n" + worker.logs.join(""));
    }
    rmSync(tmpRoot, { recursive: true, force: true });
    tempDirs.delete(tmpRoot);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
};

run().catch((err) => {
  console.error("harness error", err);
  process.exit(2);
});
