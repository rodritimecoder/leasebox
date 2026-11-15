import { execSync, spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const TOKEN = "e2e-secret-token";
const WS = `e2e-${Date.now().toString(36)}`;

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

const loadPlaywright = async () => {
  try {
    return await import("playwright");
  } catch {
    const globalRoot = execSync("npm root -g", { encoding: "utf8" }).trim();
    return await import(pathToFileURL(join(globalRoot, "playwright", "index.mjs")).href);
  }
};

const killProcessGroup = (child) => {
  if (!child || child.killed) return;
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {
      // ignore
    }
  }
};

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

  const deadline = Date.now() + 90_000;
  for (;;) {
    try {
      const res = await fetch(`${base}/v1/__usage`, {
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      if (res.ok) return { child, base, logs };
    } catch {
      // booting
    }
    if (Date.now() > deadline) {
      killProcessGroup(child);
      throw new Error(`wrangler dev failed to start:\n${logs.join("")}`);
    }
    await sleep(400);
  }
};

const createMockOpencode = (binDir, argsLogPath) => {
  const scriptPath = join(binDir, "opencode");
  const script = `#!/usr/bin/env node
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const argv = process.argv.slice(2);
appendFileSync(${JSON.stringify(argsLogPath)}, JSON.stringify(argv) + "\\n");

const isFork = argv.includes("--fork");
const sessionID = isFork ? "ses_fork_e2e_002" : "ses_main_e2e_001";
const prompt = argv.at(-1) || "";

if (!isFork) {
  writeFileSync(join(process.cwd(), "notes/output.md"), "# Output\\nCreated by opencode for: " + prompt + "\\n");
}

const emit = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

emit({ type: "step_start", timestamp: Date.now(), sessionID, part: { id: "prt_1", type: "step-start", sessionID } });
const reply = isFork ? "Forked continuation reply" : "Main chat summary reply";
emit({ type: "text", timestamp: Date.now(), sessionID, part: { id: "prt_t1", type: "text", text: reply.slice(0, 10), sessionID } });
await wait(120);
emit({ type: "text", timestamp: Date.now(), sessionID, part: { id: "prt_t2", type: "text", text: reply.slice(10), sessionID } });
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
    state: { status: "completed", title: "notes/output.md" }
  }
});
emit({ type: "step_finish", timestamp: Date.now(), sessionID, part: { id: "prt_end", type: "step-finish", reason: "stop", sessionID } });
`;
  writeFileSync(scriptPath, script, "utf8");
  chmodSync(scriptPath, 0o755);
  return scriptPath;
};

const run = async () => {
  const { chromium } = await loadPlaywright();
  const tmpRoot = mkdtempSync(join(tmpdir(), "leasebox-e2e-"));
  const persistDir = join(tmpRoot, "persist");
  const repoDir = join(tmpRoot, "repo");
  const binDir = join(tmpRoot, "bin");
  const argsLogPath = join(tmpRoot, "opencode-calls.jsonl");
  mkdirSync(persistDir, { recursive: true });
  mkdirSync(repoDir, { recursive: true });
  mkdirSync(binDir, { recursive: true });

  const mockBin = createMockOpencode(binDir, argsLogPath);
  const worker = await spawnWorker(persistDir);
  const base = worker.base;

  let runnerProc = null;
  let browser = null;
  const runnerLogs = [];

  try {
    runnerProc = spawn(
      process.execPath,
      [new URL("../runner/runner.mjs", import.meta.url).pathname],
      {
        env: {
          ...process.env,
          WORKER_URL: base,
          WORKSPACE: WS,
          LEASEBOX_TOKEN: TOKEN,
          REPO_PATH: repoDir,
          OPENCODE_BIN: mockBin,
          RECONNECT_MS: "200",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    runnerProc.stdout.on("data", (d) => runnerLogs.push(d.toString()));
    runnerProc.stderr.on("data", (d) => runnerLogs.push(d.toString()));

    browser = await chromium.launch({ headless: true });
    const ctxAlice = await browser.newContext();
    const ctxBob = await browser.newContext();
    const pageA = await ctxAlice.newPage();
    const pageB = await ctxBob.newPage();

    const errors = [];
    pageA.on("pageerror", (e) => errors.push(`alice: ${e.message}`));
    pageB.on("pageerror", (e) => errors.push(`bob: ${e.message}`));

    await pageA.goto(`${base}/?ws=${encodeURIComponent(WS)}&name=alice&token=${encodeURIComponent(TOKEN)}`);
    await pageB.goto(`${base}/?ws=${encodeURIComponent(WS)}&name=bob&token=${encodeURIComponent(TOKEN)}`);

    // 1. Token stripped from URL
    check(
      "token stripped from invite URL into localStorage",
      !pageA.url().includes("token=") && !pageB.url().includes("token="),
      { urlA: pageA.url(), urlB: pageB.url() },
    );

    // 2. Runner online pill + both peers in Online roster
    const runnerOnline = await waitFor(async () => {
      const txt = await pageA.locator("#runnerLabel").textContent();
      return txt && txt.includes("online") ? txt : null;
    });
    check("UI displays Runner: online", runnerOnline !== null, runnerOnline);

    const bothOnline = await waitFor(async () => {
      const textA = await pageA.locator("#roster").textContent();
      const textB = await pageB.locator("#roster").textContent();
      return textA?.includes("alice") && textA?.includes("bob") && textB?.includes("alice") ? true : null;
    });
    check("Alice and Bob see each other in live presence roster", bothOnline === true, {
      a: await pageA.locator("#roster").textContent(),
      b: await pageB.locator("#roster").textContent(),
    });

    // 3. Alice creates and saves notes/brief.md; Bob opens it in Preview mode
    await pageA.click("#newfile");
    await pageA.fill("#newFilePath", "notes/brief.md");
    await pageA.click("#newFileCreate");
    await pageA.fill("#editor", "# Brief Title\n\nShared workspace notes.");
    await pageA.click("#save");

    const fileSaved = await waitFor(async () => {
      const txt = await pageA.locator("#files").textContent();
      return txt?.includes("brief.md") ? txt : null;
    });
    check("Alice saves notes/brief.md and sees it in file tree", fileSaved !== null, fileSaved);

    await pageB.click("#refresh");
    const bobSeesFile = await waitFor(async () => {
      const btn = pageB.locator("#files button", { hasText: "brief.md" });
      return (await btn.count()) > 0 ? true : null;
    });
    check("Bob refreshes and sees notes/brief.md in sidebar tree", bobSeesFile === true, bobSeesFile);

    await pageB.locator("#files button", { hasText: "brief.md" }).click();
    const bobPreview = await waitFor(async () => {
      const html = await pageB.locator("#previewMd").innerHTML();
      return html.includes("<h1>Brief Title</h1>") ? html : null;
    });
    check("Bob previews rendered Markdown for notes/brief.md", bobPreview !== null, bobPreview);

    // 4. Alice switches to Chat, tests @file autocomplete, sends turn
    await pageA.click("#tabChat");
    await pageA.click("#newChatBtn");
    const chatInput = pageA.locator("#chatInput");
    await chatInput.fill("Summarise @notes/");
    const atOpen = await waitFor(async () => {
      const cls = await pageA.locator("#atMenu").getAttribute("class");
      return cls && !cls.includes("is-hidden") ? true : null;
    });
    check("@ autocomplete menu opens for workspace files", atOpen === true, atOpen);
    await pageA.locator("#atMenu button", { hasText: "notes/brief.md" }).dispatchEvent("mousedown");
    const pillVisible = await pageA.locator("#attachedPills").textContent();
    check("@ mention attaches file pill", pillVisible?.includes("@notes/brief.md"), pillVisible);

    await chatInput.fill("Summarise @notes/brief.md");
    await pageA.click("#sendTurnBtn");

    const assistantReply = await waitFor(async () => {
      const txt = await pageA.locator("#chatMessages").textContent();
      return txt?.includes("Main chat summary reply") ? txt : null;
    });
    check("Alice receives streamed/persisted opencode reply", assistantReply !== null, assistantReply);

    // Verify runner writeback created notes/output.md in UI file list
    const outputInTree = await waitFor(async () => {
      const txt = await pageA.locator("#files").textContent();
      return txt?.includes("output.md") ? txt : null;
    });
    check("OpenCode file writeback notes/output.md appears in UI tree", outputInTree !== null, outputInTree);

    // 5. Bob sees Alice's chat in Chats(1), opens it, clicks Fork & Continue, sends turn
    await pageB.click("#tabChat");
    const bobSeesChat = await waitFor(async () => {
      const count = await pageB.locator("#chatList .chat-item").count();
      return count >= 1 ? count : null;
    });
    check("Bob sees Alice's chat in workspace chat list", bobSeesChat !== null, bobSeesChat);

    await pageB.locator("#chatList .chat-item").first().click();
    const bobSeesHistory = await waitFor(async () => {
      const txt = await pageB.locator("#chatMessages").textContent();
      return txt?.includes("Main chat summary reply") ? txt : null;
    });
    check("Bob reads Alice's chat history", bobSeesHistory !== null, bobSeesHistory);

    await pageB.click("#forkChatBtn");
    const forkHeader = await waitFor(async () => {
      const txt = await pageB.locator("#activeChatFork").textContent();
      const hidden = await pageB.locator("#activeChatFork").evaluate((el) => el.classList.contains("is-hidden"));
      return !hidden && txt?.includes("forked from") ? txt : null;
    });
    check("Bob forks Alice's chat and sees fork lineage badge", forkHeader !== null, forkHeader);

    await pageB.locator("#chatInput").fill("Continue from Alice");
    await pageB.click("#sendTurnBtn");

    const forkReply = await waitFor(async () => {
      const txt = await pageB.locator("#chatMessages").textContent();
      return txt?.includes("Forked continuation reply") ? txt : null;
    });
    check("Bob receives forked opencode continuation reply", forkReply !== null, forkReply);

    // 6. Verify mock opencode invocations (--session ses_main_e2e_001 --fork on second call)
    const calls = readFileSync(argsLogPath, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    check(
      "Runner invoked opencode twice, with --session ses_main_e2e_001 --fork on fork turn",
      calls.length === 2 &&
        !calls[0].includes("--fork") &&
        calls[1].includes("--fork") &&
        calls[1][calls[1].indexOf("--session") + 1] === "ses_main_e2e_001",
      calls,
    );

    check("Zero uncaught browser page errors", errors.length === 0, errors);
  } finally {
    if (browser) await browser.close();
    if (runnerProc) runnerProc.kill("SIGTERM");
    killProcessGroup(worker.child);
    if (failed > 0) {
      console.log("\nrunner logs:\n" + runnerLogs.join(""));
      console.log("\nworker logs:\n" + worker.logs.join(""));
    }
    rmSync(tmpRoot, { recursive: true, force: true });
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
};

run().catch((err) => {
  console.error("e2e harness error", err);
  process.exit(2);
});
