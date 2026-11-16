// Hermetic metering invariants: byte deltas on overwrite, read budget on every
// DO-reading GET, expectedEtag omission, maxFileBytes, and unparsed oversized bodies.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const WS_ROOT = `mi-${Date.now().toString(36)}`;
const FILE_BYTES = 10_000;
const SHRUNK_BYTES = 1_000;
const CAPS = {
  maxR2Bytes: 1_000_000,
  maxWorkspaceBytes: 100_000,
  maxWorkspaceFiles: 50,
  maxDailyWrites: 100,
  maxDailyMessages: 100,
  maxDailyReads: 500,
  maxWorkspaceDailyReads: 400,
  maxLogEntries: 50,
  maxFileBytes: 12_000,
  maxReadsPerMinute: 2,
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

const killGroup = (child) => {
  if (child === null) return;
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

let logs = "";
const collect = (chunk) => {
  logs = `${logs}${chunk}`.slice(-20_000);
};

const spawnServer = async () => {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const persist = mkdtempSync(join(tmpdir(), "leasebox-meter-state-"));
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
  child.stdout.on("data", (d) => collect(d.toString()));
  child.stderr.on("data", (d) => collect(d.toString()));
  const server = { child, base, persist };
  const deadline = Date.now() + 90_000;
  for (;;) {
    try {
      const res = await fetch(`${base}/v1/__usage`);
      if (res.ok) return server;
    } catch {
      // not up yet
    }
    if (Date.now() > deadline) {
      stopServer(server);
      throw new Error(`meter server did not start\n${logs}`);
    }
    await sleep(500);
  }
};

const stopServer = (server) => {
  if (server === null) return;
  killGroup(server.child);
  try {
    rmSync(server.persist, { recursive: true, force: true });
  } catch {
    // best effort
  }
};

let passed = 0;
let failed = 0;
let server = null;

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
  const res = await fetch(`${server.base}/v1/${path}`, {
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
  call("POST", `${ws}/lease`, { path, holder, ttlMs: 30_000 });

const write = (ws, path, holder, expectedEtag, content) => {
  const payload = { path, holder, content };
  if (expectedEtag !== undefined) payload.expectedEtag = expectedEtag;
  return call("PUT", `${ws}/file`, payload);
};

const usage = async (ws) =>
  fetch(`${server.base}/v1/__usage?ws=${encodeURIComponent(ws)}`).then((r) => r.json());

const scenario = async () => {
  const before = await usage(`${WS_ROOT}-overwrite`);
  check(
    "GUARDRAILS var is parsed into the limits",
    before.limits.maxFileBytes === CAPS.maxFileBytes &&
      before.limits.maxReadsPerMinute === CAPS.maxReadsPerMinute,
    before.limits,
  );

  // --- delta accounting on rewrite -----------------------------------------
  const ws = `${WS_ROOT}-overwrite`;
  const content = "x".repeat(FILE_BYTES);
  const leased = await lease(ws, "big.txt", "agent-a");
  check("the overwrite target is leased", leased.status === 200, leased);

  const first = await write(ws, "big.txt", "agent-a", null, content);
  check("the first write is accepted", first.status === 200, first);

  let etag = first.body.etag;
  for (let i = 2; i <= 5; i += 1) {
    const again = await write(ws, "big.txt", "agent-a", etag, content);
    check(`overwrite ${i} of the same bytes is accepted`, again.status === 200, again);
    etag = again.body.etag;
  }

  const grown = await usage(ws);
  check(
    "five writes of one 10 kB file leave workspace.bytes at the file size",
    grown.workspace.bytes === FILE_BYTES,
    { workspace: grown.workspace, expected: FILE_BYTES },
  );
  check(
    "five writes of one file leave workspace.files at one",
    grown.workspace.files === 1,
    grown.workspace,
  );
  check(
    "the account byte counter moved by one file size, not five",
    grown.account.r2Bytes - before.account.r2Bytes === FILE_BYTES,
    { delta: grown.account.r2Bytes - before.account.r2Bytes, account: grown.account },
  );
  check(
    "the account bytes-written counter moved by one file size",
    grown.account.bytesWritten - before.account.bytesWritten === FILE_BYTES,
    { delta: grown.account.bytesWritten - before.account.bytesWritten },
  );

  const stored = await call("GET", `${ws}/content?path=big.txt`);
  check(
    "the rewritten object still holds exactly one file of bytes",
    stored.status === 200 && stored.body.content.length === FILE_BYTES,
    { status: stored.status, length: stored.body.content?.length },
  );

  // --- a shrinking overwrite credits exactly the delta and clamps at 0 ----
  const shrunk = await write(ws, "big.txt", "agent-a", etag, "y".repeat(SHRUNK_BYTES));
  check("a shrinking overwrite is accepted", shrunk.status === 200, shrunk);
  const afterShrink = await usage(ws);
  check(
    "a shrinking overwrite lowers workspace.bytes to the new size",
    afterShrink.workspace.bytes === SHRUNK_BYTES,
    afterShrink.workspace,
  );
  check(
    "a shrinking overwrite lowers the account byte counter by the delta",
    afterShrink.account.r2Bytes - before.account.r2Bytes === SHRUNK_BYTES,
    { delta: afterShrink.account.r2Bytes - before.account.r2Bytes },
  );

  const emptied = await write(ws, "big.txt", "agent-a", shrunk.body.etag, "");
  check("writing an empty file is accepted", emptied.status === 200, emptied);
  const afterEmpty = await usage(ws);
  check(
    "counters clamp at zero instead of crediting quota",
    afterEmpty.workspace.bytes === 0 &&
      afterEmpty.account.r2Bytes - before.account.r2Bytes === 0 &&
      afterEmpty.account.r2Bytes >= 0 &&
      afterEmpty.account.bytesWritten >= 0,
    { workspace: afterEmpty.workspace, account: afterEmpty.account },
  );

  // --- the read budget covers every DO-reading GET -------------------------
  const seed = async (wsId, path) => {
    const l = await lease(wsId, path, "agent-a");
    const w = await write(wsId, path, "agent-a", null, "seed\n");
    return l.status === 200 && w.status === 200;
  };

  const routes = [
    { name: "/files", ws: `${WS_ROOT}-reads-files`, path: "seed.md", target: "files" },
    { name: "/file", ws: `${WS_ROOT}-reads-file`, path: "seed.md", target: "file?path=seed.md" },
    {
      name: "/content",
      ws: `${WS_ROOT}-reads-content`,
      path: "seed.md",
      target: "content?path=seed.md",
    },
    { name: "/changes", ws: `${WS_ROOT}-reads-changes`, path: "seed.md", target: "changes?since=0" },
  ];

  for (const route of routes) {
    check(`${route.name} workspace is seeded`, await seed(route.ws, route.path), route.ws);
    const seen = [];
    for (let i = 0; i < CAPS.maxReadsPerMinute + 1; i += 1) {
      seen.push(await call("GET", `${route.ws}/${route.target}`));
    }
    check(
      `GET ${route.name} is served inside the read budget`,
      seen[0].status === 200,
      seen[0],
    );
    check(
      `GET ${route.name} is refused once the read budget is spent`,
      seen[CAPS.maxReadsPerMinute].status === 429,
      seen[CAPS.maxReadsPerMinute],
    );
    check(
      `GET ${route.name} explains the read refusal`,
      seen[CAPS.maxReadsPerMinute].body.error === "read budget exhausted" &&
        seen[CAPS.maxReadsPerMinute].body.limits?.maxReadsPerMinute === CAPS.maxReadsPerMinute,
      seen[CAPS.maxReadsPerMinute].body,
    );
  }

  const usageHits = [];
  for (let i = 0; i < 6; i += 1) {
    usageHits.push(await fetch(`${server.base}/v1/__usage`).then((r) => r.status));
  }
  check(
    "the observability surface stays unmetered",
    usageHits.every((status) => status === 200),
    usageHits,
  );

  // --- a PUT may omit the expectedEtag key entirely ------------------------
  const fresh = `${WS_ROOT}-etag`;
  await lease(fresh, "new.md", "agent-a");
  const noKey = await write(fresh, "new.md", "agent-a", undefined, "brand new\n");
  check("a PUT without the expectedEtag key creates the file", noKey.status === 200, noKey);
  const created = await call("GET", `${fresh}/file?path=new.md`);
  check(
    "the created file is version 1",
    created.status === 200 && created.body.version === 1,
    created,
  );
  const badEtag = await write(fresh, "new.md", "agent-a", 7, "nope\n");
  check(
    "an explicit non-string expectedEtag is still a 400",
    badEtag.status === 400 && badEtag.body.error === "expectedEtag must be a string or null",
    badEtag,
  );

  // --- a chunked body without a content-length header is still accepted ---
  const chunked = `${WS_ROOT}-chunked`;
  await lease(chunked, "streamed.md", "agent-a");
  const chunkedPayload = new TextEncoder().encode(
    JSON.stringify({ path: "streamed.md", holder: "agent-a", content: "streamed in\n" }),
  );
  let offset = 0;
  const chunkedBody = new ReadableStream({
    pull(controller) {
      if (offset >= chunkedPayload.byteLength) {
        controller.close();
        return;
      }
      controller.enqueue(chunkedPayload.subarray(offset, offset + 32));
      offset += 32;
    },
  });
  const chunkedRes = await fetch(`${server.base}/v1/${chunked}/file`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: chunkedBody,
    duplex: "half",
  });
  const chunkedJson = await chunkedRes.json();
  check(
    "a chunked body with no content-length is accepted",
    chunkedRes.status === 200 && chunkedJson.version === 1,
    { status: chunkedRes.status, body: chunkedJson },
  );

  // --- maxFileBytes from the GUARDRAILS var is the enforced limit ----------
  const capped = `${WS_ROOT}-file-cap`;
  await lease(capped, "huge.txt", "agent-a");
  const tooBig = await write(capped, "huge.txt", "agent-a", null, "z".repeat(20_000));
  check(
    "a body above maxFileBytes is a 413 too-large",
    tooBig.status === 413 && tooBig.body.reason === "too-large",
    tooBig,
  );
  const notStored = await call("GET", `${capped}/file?path=huge.txt`);
  check("a refused oversized write stores nothing", notStored.status === 404, notStored);

  // --- a body above the parse guard is refused before JSON.parse ----------
  const guarded = `${WS_ROOT}-body-cap`;
  const oversized = await write(guarded, "bulk.txt", "agent-a", null, "w".repeat(700_000));
  check(
    "a body above 600 kB is a 413 too-large",
    oversized.status === 413 && oversized.body.reason === "too-large",
    { status: oversized.status, body: oversized.body },
  );
  const alive = await fetch(`${server.base}/v1/__usage`).then((r) => r.status);
  check("the worker survives the oversized body", alive === 200, alive);
};

const run = async () => {
  server = await spawnServer();
  try {
    await scenario();
  } finally {
    stopServer(server);
    server = null;
  }
};

process.on("SIGINT", () => {
  stopServer(server);
  process.exit(130);
});

process.on("SIGTERM", () => {
  stopServer(server);
  process.exit(143);
});

run()
  .then(() => {
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed === 0 ? 0 : 1);
  })
  .catch((err) => {
    console.error("harness error", err);
    if (logs.length > 0) console.error(logs.slice(-4_000));
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(2);
  });
