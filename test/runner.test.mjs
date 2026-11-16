import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TOKEN = "runner-test-secret";
const WS_NAME = `run-${Date.now().toString(36)}`;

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

const waitFor = async (predicate, timeoutMs = 20_000, stepMs = 100) => {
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
    const server = createNetServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      server.close(() => resolve(addr.port));
    });
  });

const children = new Set();
const tempDirs = new Set();

const killProcessGroup = (child) => {
  if (!child || typeof child.pid !== "number") return;
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {
      // already dead
    }
  }
};

// The worker is spawned detached, so a group kill reaches `workerd` too. This
// runs on `process.exit()` and on signals so a failure mid-suite cannot leave
// a `wrangler dev` or a runner process behind.
const cleanup = () => {
  for (const child of children) killProcessGroup(child);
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
      if (res.ok) {
        return { child, base, logs };
      }
    } catch {
      // starting up
    }
    if (Date.now() > deadline) {
      killProcessGroup(child);
      throw new Error(`wrangler dev failed to start:\n${logs.join("")}`);
    }
    await sleep(400);
  }
};

const api = async (base, method, path, body, useAuth = true) => {
  const headers = {};
  if (useAuth) headers["authorization"] = `Bearer ${TOKEN}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`${base}/v1/${WS_NAME}${path}`, {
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

const createMockOpencode = (binDir, argsLogPath) => {
  const scriptPath = join(binDir, "opencode");
  const script = `#!/usr/bin/env node
import { writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";

const argv = process.argv.slice(2);
writeFileSync(${JSON.stringify(argsLogPath)}, JSON.stringify(argv));

const cwd = process.cwd();
const briefPath = join(cwd, "notes/brief.md");
const briefExists = existsSync(briefPath);
const briefContent = briefExists ? readFileSync(briefPath, "utf8") : "";

// Mutate workspace files on disk
writeFileSync(join(cwd, "notes/output.md"), "generated from: " + briefContent.trim() + "\\n");
if (existsSync(join(cwd, "notes/stale.md"))) {
  rmSync(join(cwd, "notes/stale.md"));
}

const sessionID = "ses_forked_mock_001";
const emit = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

emit({ type: "step_start", timestamp: Date.now(), sessionID, part: { id: "prt_1", type: "step-start", sessionID } });
// Emit rapid text chunks to exercise >=400ms throttling
for (let i = 1; i <= 6; i += 1) {
  emit({
    type: "text",
    timestamp: Date.now(),
    sessionID,
    part: { id: "prt_txt_" + i, type: "text", text: "chunk-" + i + " ", sessionID },
  });
  await wait(80);
}
emit({
  type: "tool_use",
  timestamp: Date.now(),
  sessionID,
  part: {
    id: "prt_tool_1",
    callID: "call_1",
    type: "tool",
    tool: "write",
    sessionID,
    state: { status: "completed", title: "Wrote notes/output.md", input: { filePath: "notes/output.md" } },
  },
});
emit({ type: "step_finish", timestamp: Date.now(), sessionID, part: { id: "prt_end", type: "step-finish", reason: "stop", sessionID } });
`;
  writeFileSync(scriptPath, script, "utf8");
  chmodSync(scriptPath, 0o755);
  return scriptPath;
};

const testReconnectBackoff = async (tmpRoot) => {
  const port = await freePort();
  const connectTimes = [];

  const openSockets = new Set();
  const server = createServer((_req, res) => {
    res.writeHead(404);
    res.end();
  });

  server.on("upgrade", (req, socket) => {
    openSockets.add(socket);
    socket.on("close", () => openSockets.delete(socket));
    const key = req.headers["sec-websocket-key"];
    if (!key) {
      socket.destroy();
      return;
    }
    const accept = createHash("sha1")
      .update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
      .digest("base64");
    socket.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${accept}`,
        "",
        "",
      ].join("\r\n"),
    );
    connectTimes.push(Date.now());
    const attempt = connectTimes.length;
    if (attempt < 4) {
      setTimeout(() => {
        // Send WebSocket close frame (0x88, 0x00) and end socket
        try {
          socket.write(Buffer.from([0x88, 0x00]));
          socket.end();
        } catch {
          socket.destroy();
        }
      }, 20);
    }
  });

  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));

  const repoDir = join(tmpRoot, "reconnect-repo");
  mkdirSync(repoDir, { recursive: true });

  const runnerProc = spawn(
    process.execPath,
    [new URL("../runner/runner.mjs", import.meta.url).pathname],
    {
      env: {
        ...process.env,
        WORKER_URL: `http://127.0.0.1:${port}`,
        WORKSPACE: "backoff-test",
        LEASEBOX_TOKEN: TOKEN,
        REPO_PATH: repoDir,
        RECONNECT_MS: "200",
        MAX_RECONNECT_MS: "1200",
      },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    },
  );
  children.add(runnerProc);

  try {
    const reconnected = await waitFor(() => (connectTimes.length >= 4 ? true : null), 8000, 50);
    check("runner reconnects repeatedly after socket close", reconnected === true, {
      attempts: connectTimes.length,
    });
    if (connectTimes.length >= 4) {
      const d1 = connectTimes[1] - connectTimes[0];
      const d2 = connectTimes[2] - connectTimes[1];
      const d3 = connectTimes[3] - connectTimes[2];
      // Base 200ms -> 200±20% [160..240], then 400±20% [320..480], then 800±20% [640..960]
      check(
        "reconnect uses exponential backoff with jitter",
        d1 >= 120 && d2 >= 260 && d3 >= 500 && d3 > d1,
        { d1, d2, d3 },
      );
    }
  } finally {
    killProcessGroup(runnerProc);
    children.delete(runnerProc);
    for (const sock of openSockets) sock.destroy();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
};

const run = async () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), "leasebox-runner-test-"));
  tempDirs.add(tmpRoot);
  const persistDir = join(tmpRoot, "persist");
  const repoDir = join(tmpRoot, "repo");
  const binDir = join(tmpRoot, "bin");
  const argsLogPath = join(tmpRoot, "opencode-args.json");
  mkdirSync(persistDir, { recursive: true });
  mkdirSync(repoDir, { recursive: true });
  mkdirSync(binDir, { recursive: true });

  const mockBin = createMockOpencode(binDir, argsLogPath);
  const worker = await spawnWorker(persistDir);
  const base = worker.base;
  const wsBase = base.replace(/^http/, "ws");
  let runnerProc = null;
  const runnerLogs = [];
  let presenceWs = null;

  try {
    // 1. Auth enforcement
    const unauthStatus = await api(base, "GET", "/runner/status", undefined, false);
    check("unauthenticated /runner/status returns 401", unauthStatus.status === 401, unauthStatus);

    const initialStatus = await api(base, "GET", "/runner/status");
    check(
      "initial /runner/status reports offline",
      initialStatus.status === 200 &&
        initialStatus.body.online === false &&
        initialStatus.body.activeJobId === null,
      initialStatus,
    );

    // 2. Seed files into leasebox before runner executes job
    const l1 = await api(base, "POST", "/lease", {
      path: "notes/brief.md",
      holder: "alice",
      ttlMs: 30_000,
    });
    check("alice leases notes/brief.md", l1.status === 200, l1);
    const w1 = await api(base, "PUT", "/file", {
      path: "notes/brief.md",
      holder: "alice",
      expectedEtag: null,
      content: "shared multiplayer brief\n",
    });
    check("alice writes notes/brief.md", w1.status === 200, w1);
    await api(base, "DELETE", "/lease", { path: "notes/brief.md", holder: "alice" });

    // Also create a stale file locally & in leasebox to verify delete writeback
    const l2 = await api(base, "POST", "/lease", {
      path: "notes/stale.md",
      holder: "alice",
      ttlMs: 30_000,
    });
    await api(base, "PUT", "/file", {
      path: "notes/stale.md",
      holder: "alice",
      expectedEtag: l2.body.etag ?? null,
      content: "to be deleted\n",
    });
    await api(base, "DELETE", "/lease", { path: "notes/stale.md", holder: "alice" });

    // 3. Connect presence WebSocket for Alice
    const presenceEvents = [];
    presenceWs = new WebSocket(
      `${wsBase}/v1/${WS_NAME}/presence?name=alice&token=${encodeURIComponent(TOKEN)}`,
    );
    presenceWs.addEventListener("message", (ev) => {
      presenceEvents.push(JSON.parse(ev.data));
    });
    await new Promise((resolve, reject) => {
      presenceWs.addEventListener("open", resolve);
      presenceWs.addEventListener("error", reject);
    });

    // 4. Start local runner.mjs
    runnerProc = spawn(
      process.execPath,
      [new URL("../runner/runner.mjs", import.meta.url).pathname],
      {
        env: {
          ...process.env,
          WORKER_URL: base,
          WORKSPACE: WS_NAME,
          LEASEBOX_TOKEN: TOKEN,
          REPO_PATH: repoDir,
          OPENCODE_BIN: mockBin,
          RECONNECT_MS: "200",
        },
        stdio: ["ignore", "pipe", "pipe"],
        detached: true,
      },
    );
    runnerProc.stdout.on("data", (d) => runnerLogs.push(d.toString()));
    runnerProc.stderr.on("data", (d) => runnerLogs.push(d.toString()));
    children.add(runnerProc);

    const onlineStatus = await waitFor(async () => {
      const res = await api(base, "GET", "/runner/status");
      return res.body?.online === true ? res.body : null;
    });
    check(
      "/runner/status shows online: true with connectedAt",
      onlineStatus !== null &&
        typeof onlineStatus.connectedAt === "number" &&
        onlineStatus.activeJobId === null,
      onlineStatus,
    );

    const rosterRes = await api(base, "GET", "/presence");
    check(
      "presence roster excludes runner socket",
      rosterRes.status === 200 &&
        Array.isArray(rosterRes.body.members) &&
        rosterRes.body.members.length === 1 &&
        rosterRes.body.members[0].name === "alice",
      rosterRes.body,
    );

    // 5. Enqueue a fork-first-turn job
    const jobRes = await api(base, "POST", "/runner/test-job", {
      chatId: "chat-42",
      jobId: "job-101",
      prompt: "Summarize brief and write output",
      isForkFirstTurn: true,
      parentSessionId: "ses_parent_999",
      files: ["notes/brief.md"],
      agent: "build",
      model: "opencode-go/beam-free",
    });
    check("test-job enqueues and dispatches", jobRes.status === 200 && jobRes.body.ok === true, jobRes);

    const doneEvent = await waitFor(() =>
      presenceEvents.find(
        (m) => m.type === "chat_event" && m.chatId === "chat-42" && m.event === "done",
      ),
    );
    check("presence socket receives chat_event done", doneEvent !== null, { presenceEvents });
    check(
      "done meta carries opencodeSessionId, full text, and toolEvents",
      doneEvent?.meta?.opencodeSessionId === "ses_forked_mock_001" &&
        doneEvent?.meta?.text === "chunk-1 chunk-2 chunk-3 chunk-4 chunk-5 chunk-6 " &&
        Array.isArray(doneEvent?.meta?.toolEvents) &&
        doneEvent.meta.toolEvents.length === 1 &&
        doneEvent.meta.toolEvents[0].tool === "write",
      doneEvent,
    );

    const chunkEvents = presenceEvents.filter(
      (m) => m.type === "chat_event" && m.chatId === "chat-42" && m.event === "chunk",
    );
    check(
      "chunk broadcasts are throttled/batched (fewer broadcasts than 6 raw chunks)",
      chunkEvents.length >= 1 && chunkEvents.length < 6,
      { count: chunkEvents.length, chunkEvents },
    );

    // 6. Verify mock opencode CLI args
    const recordedArgs = JSON.parse(readFileSync(argsLogPath, "utf8"));
    const expectedSubseq = [
      "run",
      "--format",
      "json",
      "--session",
      "ses_parent_999",
      "--fork",
      "--file",
      "notes/brief.md",
      "--agent",
      "build",
      "--model",
      "opencode-go/beam-free",
      "Summarize brief and write output",
    ];
    check(
      "opencode invoked with --session <parent> --fork --file --agent --model and prompt",
      JSON.stringify(recordedArgs) === JSON.stringify(expectedSubseq),
      { recordedArgs, expectedSubseq },
    );

    // 7. Verify writeback and lease release in leasebox
    const outputContent = await api(base, "GET", "/content?path=notes%2Foutput.md");
    check(
      "GET /v1/:ws/content reflects OpenCode created/edited file",
      outputContent.status === 200 &&
        outputContent.body.content === "generated from: shared multiplayer brief\n",
      outputContent,
    );

    const outputMeta = await api(base, "GET", "/file?path=notes%2Foutput.md");
    check(
      "runner released its write lease on notes/output.md",
      outputMeta.status === 200 && outputMeta.body.holder === null,
      outputMeta,
    );

    const deletedCheck = await api(base, "GET", "/content?path=notes%2Fstale.md");
    check(
      "runner propagated local file deletion back to leasebox",
      deletedCheck.status === 404,
      deletedCheck,
    );

    const afterStatus = await api(base, "GET", "/runner/status");
    check(
      "/runner/status clears activeJobId after completion",
      afterStatus.status === 200 &&
        afterStatus.body.online === true &&
        afterStatus.body.activeJobId === null,
      afterStatus,
    );

    // 8. Reconnect backoff test
    await testReconnectBackoff(tmpRoot);
  } finally {
    if (presenceWs) {
      try {
        presenceWs.close();
      } catch {
        // ignore
      }
    }
    if (runnerProc) {
      killProcessGroup(runnerProc);
      children.delete(runnerProc);
    }
    killProcessGroup(worker.child);
    if (failed > 0) {
      console.log("\nrunner logs:\n" + runnerLogs.join(""));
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
