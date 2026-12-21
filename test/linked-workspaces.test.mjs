import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TOKEN = "linked-ws-test-secret";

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

const crcTable = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let j = 0; j < 8; j += 1) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[i] = c >>> 0;
}
const crc32 = (bytes) => {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const makeZip = (entries) => {
  const enc = new TextEncoder();
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { path, content } of entries) {
    const name = enc.encode(path);
    const data = enc.encode(content);
    const crc = crc32(data);
    const lh = new Uint8Array(30 + name.length);
    const lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, name.length, true);
    lh.set(name, 30);

    const ch = new Uint8Array(46 + name.length);
    const cv = new DataView(ch.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    ch.set(name, 46);

    locals.push(lh, data);
    centrals.push(ch);
    offset += lh.length + data.length;
  }
  const cdSize = centrals.reduce((sum, p) => sum + p.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  const out = new Uint8Array(offset + cdSize + end.length);
  let pos = 0;
  for (const p of [...locals, ...centrals, end]) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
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

const spawnWorker = async (persistDir, guardrails) => {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const logs = [];
  const args = [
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
  ];
  if (guardrails) {
    args.push("--var", `GUARDRAILS:${JSON.stringify(guardrails)}`);
  }
  const child = spawn("npx", args, {
    cwd: new URL("..", import.meta.url).pathname,
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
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

const api = async (base, ws, method, path, body, token = TOKEN) => {
  const headers = {};
  if (token) headers["authorization"] = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`${base}/v1/${ws}${path}`, {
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
  return { status: res.status, headers: res.headers, body: parsed };
};

const putFile = async (base, ws, path, content) => {
  const l = await api(base, ws, "POST", "/lease", { path, holder: "seed", ttlMs: 30_000 });
  if (l.status !== 200) throw new Error(`seed lease failed: ${JSON.stringify(l)}`);
  const w = await api(base, ws, "PUT", "/file", {
    path,
    holder: "seed",
    expectedEtag: l.body.etag ?? null,
    content,
  });
  if (w.status !== 200) throw new Error(`seed write failed: ${JSON.stringify(w)}`);
  await api(base, ws, "DELETE", "/lease", { path, holder: "seed" });
};

const createMockOpencode = (binDir, probePath) => {
  const scriptPath = join(binDir, "opencode");
  const script = `#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const argv = process.argv.slice(2);
const prompt = argv[argv.length - 1] ?? "";
const cwd = process.cwd();
const linkedSpec = join(cwd, "_linked/docs/docs/spec.md");

if (prompt === "turn-1") {
  const specExists = existsSync(linkedSpec);
  const specContent = specExists ? readFileSync(linkedSpec, "utf8") : "";
  const modeBits = specExists ? (statSync(linkedSpec).mode & 0o222) : -1;
  let writeErrCode = null;
  if (specExists) {
    try {
      writeFileSync(linkedSpec, "should fail", "utf8");
    } catch (err) {
      writeErrCode = err.code ?? String(err);
    }
  }
  writeFileSync(${JSON.stringify(probePath)}, JSON.stringify({ specExists, modeBits, writeErrCode }));
  writeFileSync(join(cwd, "summary.md"), "quoted: " + specContent.trim() + "\\n");

  const rogueDir = join(cwd, "_linked/docs");
  mkdirSync(rogueDir, { recursive: true });
  writeFileSync(join(rogueDir, "sneaky.md"), "must not push\\n");
  if (specExists) {
    rmSync(linkedSpec, { force: true });
    mkdirSync(dirname(linkedSpec), { recursive: true });
    writeFileSync(linkedSpec, "tampered\\n");
  }
}

const sessionID = "ses-linked-1";
process.stdout.write(JSON.stringify({
  type: "text",
  timestamp: Date.now(),
  sessionID,
  part: { id: "p1", type: "text", text: "done " + prompt, sessionID },
}) + "\\n");
process.stdout.write(JSON.stringify({
  type: "step_finish",
  timestamp: Date.now(),
  sessionID,
  part: { id: "p2", type: "step-finish", reason: "stop", sessionID },
}) + "\\n");
`;
  writeFileSync(scriptPath, script, "utf8");
  chmodSync(scriptPath, 0o755);
  return scriptPath;
};

const runPhase1 = async (tmpRoot) => {
  const persistDir = join(tmpRoot, "persist-p1");
  const binDir = join(tmpRoot, "bin");
  const repoDir = join(tmpRoot, "repo-a");
  const probePath = join(tmpRoot, "probe.json");
  mkdirSync(persistDir, { recursive: true });
  mkdirSync(binDir, { recursive: true });
  mkdirSync(repoDir, { recursive: true });

  const mockBin = createMockOpencode(binDir, probePath);
  const worker = await spawnWorker(persistDir, { maxReadsPerMinute: 300 });
  const base = worker.base;
  const wsBase = base.replace(/^http/, "ws");
  const tag = Date.now().toString(36);
  const wsA = `la-${tag}`;
  const wsB = `lb-${tag}`;
  const wsC = `lc-${tag}`;
  let runnerProc = null;
  let presenceWs = null;
  const runnerLogs = [];

  try {
    await putFile(base, wsB, "docs/spec.md", "source spec v1\n");
    await api(base, wsB, "POST", "/chat", { author: "bob", title: "private B chat" });
    await putFile(base, wsC, "secret.md", "top secret c\n");

    const selfLink = await api(base, wsA, "POST", "/link", { target: wsA });
    check("self-link rejected with 400", selfLink.status === 400, selfLink);
    const usageLink = await api(base, wsA, "POST", "/link", { target: "__usage" });
    check("__usage target rejected with 400", usageLink.status === 400, usageLink);
    const internalLink = await api(base, wsA, "POST", "/link", { target: "__internal" });
    check("__internal target rejected with 400", internalLink.status === 400, internalLink);
    const badTargetSlash = await api(base, wsA, "POST", "/link", { target: "bad/name" });
    check("slash in target rejected with 400", badTargetSlash.status === 400, badTargetSlash);
    const badTargetDotDot = await api(base, wsA, "POST", "/link", { target: "a..b" });
    check(".. in target rejected with 400", badTargetDotDot.status === 400, badTargetDotDot);
    const badAliasChats = await api(base, wsA, "POST", "/link", { target: wsB, alias: "_chats" });
    check("_chats alias rejected with 400", badAliasChats.status === 400, badAliasChats);
    const badAliasLinked = await api(base, wsA, "POST", "/link", { target: wsB, alias: "_linked" });
    check("_linked alias rejected with 400", badAliasLinked.status === 400, badAliasLinked);
    const badAliasUnder = await api(base, wsA, "POST", "/link", { target: wsB, alias: "__x" });
    check("__-prefixed alias rejected with 400", badAliasUnder.status === 400, badAliasUnder);
    const missingDel = await api(base, wsA, "DELETE", "/link", { target: wsB });
    check("deleting nonexistent link returns 404", missingDel.status === 404, missingDel);

    const invViewer = await api(base, wsA, "POST", "/invite", { name: "v", role: "viewer" });
    const invMember = await api(base, wsA, "POST", "/invite", { name: "m", role: "member" });
    const invBuilder = await api(base, wsA, "POST", "/invite", { name: "b", role: "builder" });
    const invAdmin = await api(base, wsA, "POST", "/invite", { name: "a", role: "admin" });

    const unauthLinks = await api(base, wsA, "GET", "/links", undefined, "");
    check("unauthenticated GET /links returns 401", unauthLinks.status === 401, unauthLinks);

    for (const [role, inv] of [
      ["viewer", invViewer],
      ["member", invMember],
      ["builder", invBuilder],
    ]) {
      const tok = inv.body?.token;
      const postDenied = await api(base, wsA, "POST", "/link", { target: wsB }, tok);
      const delDenied = await api(base, wsA, "DELETE", "/link", { target: wsB }, tok);
      check(
        `${role} denied POST/DELETE /link with 403`,
        postDenied.status === 403 && delDenied.status === 403,
        { postDenied, delDenied },
      );
    }

    const adminTok = invAdmin.body?.token;
    const adminAdd = await api(base, wsA, "POST", "/link", { target: wsB, alias: "docs" }, adminTok);
    check("admin invite can POST /link (201)", adminAdd.status === 201, adminAdd);

    const collision = await api(base, wsA, "POST", "/link", { target: wsC, alias: "docs" }, adminTok);
    check("alias collision rejected with 409", collision.status === 409, collision);

    const adminDel = await api(base, wsA, "DELETE", "/link", { target: wsB }, adminTok);
    check("admin invite can DELETE /link (200)", adminDel.status === 200, adminDel);

    const reAdd = await api(base, wsA, "POST", "/link", { target: wsB, alias: "docs" });
    check("re-linking wsA -> wsB as docs succeeds", reAdd.status === 201, reAdd);
    const linkBC = await api(base, wsB, "POST", "/link", { target: wsC, alias: "deep" });
    check("linking wsB -> wsC as deep succeeds", linkBC.status === 201, linkBC);

    for (const [role, inv] of [
      ["viewer", invViewer],
      ["member", invMember],
      ["builder", invBuilder],
    ]) {
      const tok = inv.body?.token;
      const rl = await api(base, wsA, "GET", "/links", undefined, tok);
      const rf = await api(base, wsA, "GET", "/linked/docs/files", undefined, tok);
      const rc = await api(base, wsA, "GET", "/linked/docs/content?path=docs%2Fspec.md", undefined, tok);
      check(
        `${role} can read linked workspace`,
        rl.status === 200 && rf.status === 200 && rc.status === 200 && rc.body?.content === "source spec v1\n",
        { rl, rf, rc },
      );
    }

    const byTarget = await api(base, wsA, "GET", `/linked/${wsB}/files`);
    check(
      "linked files accessible by target ref too and hide _chats/",
      byTarget.status === 200 &&
        byTarget.body.some((f) => f.path === "docs/spec.md") &&
        byTarget.body.every((f) => !f.path.startsWith("_chats/")),
      byTarget,
    );
    const linkedMeta = await api(base, wsA, "GET", "/linked/docs/file?path=docs%2Fspec.md");
    check(
      "linked /file returns metadata",
      linkedMeta.status === 200 && linkedMeta.body?.path === "docs/spec.md",
      linkedMeta,
    );
    const chatProbe = await api(base, wsA, "GET", "/linked/docs/content?path=_chats%2Fx.json");
    check("_chats/ blocked on /linked content route", chatProbe.status === 400, chatProbe);

    const transAlias = await api(base, wsA, "GET", "/linked/deep/files");
    const transTarget = await api(base, wsA, "GET", `/linked/${wsC}/files`);
    check(
      "links are non-transitive (wsA cannot read wsC via wsB)",
      transAlias.status === 404 && transTarget.status === 404,
      { transAlias, transTarget },
    );

    const reverseRead = await api(base, wsB, "GET", `/linked/${wsA}/files`);
    check("links are strictly one-way (wsB cannot read wsA)", reverseRead.status === 404, reverseRead);

    const roLease = await api(base, wsA, "POST", "/linked/docs/lease", { path: "docs/spec.md", holder: "x" });
    const roPut = await api(base, wsA, "PUT", "/linked/docs/file", { path: "docs/spec.md", holder: "x", content: "no" });
    const roDel = await api(base, wsA, "DELETE", "/linked/docs/file", { path: "docs/spec.md", holder: "x" });
    check(
      "non-GET /linked/* routes return 405 with Allow: GET",
      roLease.status === 405 &&
        roLease.headers.get("allow") === "GET" &&
        roPut.status === 405 &&
        roPut.headers.get("allow") === "GET" &&
        roDel.status === 405 &&
        roDel.headers.get("allow") === "GET",
      {
        lease: [roLease.status, roLease.headers.get("allow")],
        put: [roPut.status, roPut.headers.get("allow")],
        del: [roDel.status, roDel.headers.get("allow")],
      },
    );

    const resLease = await api(base, wsA, "POST", "/lease", { path: "_linked/docs/pwn.md", holder: "x" });
    const resPut = await api(base, wsA, "PUT", "/file", { path: "_linked/docs/pwn.md", holder: "x", content: "no" });
    const resDel = await api(base, wsA, "DELETE", "/file", { path: "_linked/docs/pwn.md", holder: "x" });
    check(
      "_linked/* rejected with 400 on local lease/write/delete",
      resLease.status === 400 && resPut.status === 400 && resDel.status === 400,
      { resLease, resPut, resDel },
    );

    const evilZip = makeZip([{ path: "_linked/docs/pwn.md", content: "evil" }]);
    const zipRes = await fetch(`${base}/v1/${wsA}/import`, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/zip" },
      body: evilZip,
    });
    check("zip import containing _linked/* rejected with 400", zipRes.status === 400, zipRes.status);

    const events = [];
    presenceWs = new WebSocket(
      `${wsBase}/v1/${wsA}/presence?name=alice&token=${encodeURIComponent(TOKEN)}`,
    );
    presenceWs.addEventListener("message", (ev) => events.push(JSON.parse(String(ev.data))));
    await new Promise((resolve, reject) => {
      presenceWs.addEventListener("open", resolve);
      presenceWs.addEventListener("error", reject);
    });

    runnerProc = spawn(
      process.execPath,
      [new URL("../runner/runner.mjs", import.meta.url).pathname],
      {
        env: {
          ...process.env,
          WORKER_URL: base,
          WORKSPACE: wsA,
          LEASEBOX_TOKEN: TOKEN,
          RUNNER_ID: "linked-runner-1",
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

    const online = await waitFor(async () => {
      const st = await api(base, wsA, "GET", "/runner/status");
      return st.body?.online === true ? st.body : null;
    });
    check("runner connects to wsA", online !== null, online);

    const chat = await api(base, wsA, "POST", "/chat", { author: "alice", title: "linked test" });
    const chatId = chat.body?.meta?.chatId;
    const mark1 = events.length;
    await api(base, wsA, "POST", "/chat/turn", { chatId, author: "alice", prompt: "turn-1" });
    const ev1 = await waitFor(() =>
      events
        .slice(mark1)
        .find((m) => m.type === "chat_event" && m.chatId === chatId && (m.event === "done" || m.event === "error")),
    );
    check("runner turn-1 completes with done", ev1?.event === "done", ev1);

    const probe = JSON.parse(readFileSync(probePath, "utf8"));
    check(
      "linked file materialized read-only (no write bits, EACCES on overwrite)",
      probe.specExists === true && probe.modeBits === 0 && probe.writeErrCode === "EACCES",
      probe,
    );

    const summary = await api(base, wsA, "GET", "/content?path=summary.md");
    check(
      "runner pushed summary.md quoting linked file content",
      summary.status === 200 && summary.body?.content === "quoted: source spec v1\n",
      summary,
    );

    const filesA = await api(base, wsA, "GET", "/files");
    check(
      "wsA contains no _linked/* files after pushDiffs",
      Array.isArray(filesA.body) && filesA.body.every((f) => !f.path.startsWith("_linked")),
      filesA.body,
    );

    const filesB = await api(base, wsB, "GET", "/files");
    const specB = await api(base, wsB, "GET", "/content?path=docs%2Fspec.md");
    check(
      "wsB untouched after runner writes inside _linked/docs",
      filesB.body.length === 1 &&
        filesB.body[0].path === "docs/spec.md" &&
        specB.body?.content === "source spec v1\n",
      { filesB: filesB.body, specB: specB.body },
    );

    const unlinkRes = await api(base, wsA, "DELETE", "/link", { target: wsB });
    check("unlinking wsB from wsA succeeds", unlinkRes.status === 200, unlinkRes);

    const mark2 = events.length;
    await api(base, wsA, "POST", "/chat/turn", { chatId, author: "alice", prompt: "turn-2" });
    const ev2 = await waitFor(() =>
      events
        .slice(mark2)
        .find((m) => m.type === "chat_event" && m.chatId === chatId && (m.event === "done" || m.event === "error")),
    );
    check("runner turn-2 completes after unlink", ev2?.event === "done", ev2);
    check(
      "unlinked directory _linked/docs removed from runner repoDir",
      !existsSync(join(repoDir, "_linked/docs")),
      { exists: existsSync(join(repoDir, "_linked/docs")) },
    );
  } finally {
    if (presenceWs) {
      try { presenceWs.close(); } catch {}
    }
    if (runnerProc) {
      killGroup(runnerProc);
      children.delete(runnerProc);
    }
    killGroup(worker.child);
    if (failed > 0) {
      console.log("\nrunner logs:\n" + runnerLogs.join(""));
      console.log("\nworker p1 logs:\n" + worker.logs.join(""));
    }
  }
};

const runPhase2 = async (tmpRoot) => {
  const persistDir = join(tmpRoot, "persist-p2");
  mkdirSync(persistDir, { recursive: true });
  const worker = await spawnWorker(persistDir, {
    maxReadsPerMinute: 15,
    maxWorkspaceDailyReads: 10,
    maxDailyReads: 10,
  });
  const base = worker.base;
  const tag = Date.now().toString(36);
  const wsA1 = `m1-${tag}`;
  const wsA2 = `m2-${tag}`;
  const wsB = `mb-${tag}`;

  try {
    await putFile(base, wsB, "note.txt", "metered\n");
    await api(base, wsA1, "POST", "/link", { target: wsB, alias: "ref" });
    await api(base, wsA2, "POST", "/link", { target: wsB, alias: "ref" });

    const statuses1 = [];
    for (let i = 0; i < 10; i += 1) {
      statuses1.push((await api(base, wsA1, "GET", "/linked/ref/files")).status);
    }
    check("first 10 linked reads from ws-a1 succeed", statuses1.every((s) => s === 200), statuses1);

    const usage1 = await fetch(`${base}/v1/__usage?ws=${encodeURIComponent(wsA1)}`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    }).then((r) => r.json());
    check(
      "Meter charges linked reads to ws-a1 and account",
      usage1.workspace?.reads === 10 && usage1.account?.reads === 10,
      usage1,
    );

    const statuses2 = [];
    for (let i = 0; i < 10; i += 1) {
      statuses2.push((await api(base, wsA2, "GET", "/linked/ref/files")).status);
    }
    check(
      "ws-a2 hits 429 from Meter maxDailyReads on read #10",
      statuses2.slice(0, 9).every((s) => s === 200) && statuses2[9] === 429,
      statuses2,
    );

    const extraStatuses1 = [];
    for (let i = 0; i < 6; i += 1) {
      extraStatuses1.push((await api(base, wsA1, "GET", "/linked/ref/files")).status);
    }
    check(
      "ws-a1 hits 429 on read #16 from maxReadsPerMinute: 15",
      extraStatuses1.slice(0, 5).every((s) => s === 200) && extraStatuses1[5] === 429,
      extraStatuses1,
    );
  } finally {
    killGroup(worker.child);
    if (failed > 0) {
      console.log("\nworker p2 logs:\n" + worker.logs.join(""));
    }
  }
};

const run = async () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), "leasebox-linked-test-"));
  tempDirs.add(tmpRoot);
  try {
    await runPhase1(tmpRoot);
    await runPhase2(tmpRoot);
  } finally {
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
