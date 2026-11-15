const BASE = process.env.LEASEBOX_URL ?? "http://127.0.0.1:8787";
const WS = process.env.LEASEBOX_WS ?? `t-${Date.now().toString(36)}`;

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

const lease = (path, holder, ttlMs) =>
  call("POST", "/lease", { path, holder, ttlMs });

const write = (path, holder, expectedEtag, content) =>
  call("PUT", "/file", { path, holder, expectedEtag, content });

const read = (path) => call("GET", `/file?path=${encodeURIComponent(path)}`);

const release = (path, holder) => call("DELETE", "/lease", { path, holder });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const run = async () => {
  const health = await call("GET", "/files");
  check("worker responds", health.status === 200, health);

  const a = await lease("notes.md", "agent-a");
  check("A acquires lease on new path", a.status === 200 && a.body.ok === true, a);
  check("new path has null etag", a.body.etag === null, a);

  const b = await lease("notes.md", "agent-b");
  check("B is refused the lease", b.status === 409 && b.body.reason === "held", b);
  check("refusal names the holder", b.body.holder === "agent-a", b);

  const bWrite = await write("notes.md", "agent-b", null, "clobber");
  check(
    "B cannot write while A holds the lease",
    bWrite.status === 423 && bWrite.body.reason === "held-by-other",
    bWrite,
  );
  check("the refusal names the true holder", bWrite.body.holder === "agent-a", bWrite);

  const aWrite = await write("notes.md", "agent-a", null, "# notes\nhello");
  check("A writes with expectedEtag null", aWrite.status === 200 && aWrite.body.version === 1, aWrite);
  const etag1 = aWrite.body.etag;
  check("etag is a 128-bit content digest", typeof etag1 === "string" && etag1.length === 32, aWrite);

  const seen = await read("notes.md");
  check("B sees the committed version", seen.status === 200 && seen.body.version === 1, seen);
  check("lease holder is visible", seen.body.holder === "agent-a", seen);

  const rel = await release("notes.md", "agent-a");
  check("A releases its lease", rel.status === 200 && rel.body.ok === true, rel);

  const bLease = await lease("notes.md", "agent-b");
  check("B now takes the lease", bLease.status === 200 && bLease.body.ok === true, bLease);
  check("B receives the current etag", bLease.body.etag === etag1, bLease);

  const stale = await write("notes.md", "agent-b", "deadbeefdeadbeef", "stale write");
  check("stale etag is refused", stale.status === 409 && stale.body.reason === "stale", stale);
  check("stale refusal reports the current etag", stale.body.currentEtag === etag1, stale);

  const fresh = await write("notes.md", "agent-b", etag1, "# notes\nworld");
  check("fresh etag commits", fresh.status === 200 && fresh.body.version === 2, fresh);

  const racers = await Promise.all(
    Array.from({ length: 25 }, (_, i) => lease(`race/${i}.md`, `racer-${i}`)),
  );
  const granted = racers.filter((r) => r.status === 200).length;
  const refused = racers.filter((r) => r.status === 409).length;
  check("25 parallel leases on 25 distinct paths all grant", granted === 25, { granted, refused });

  const contended = await Promise.all(
    Array.from({ length: 25 }, (_, i) => lease("contended.md", `racer-${i}`)),
  );
  const winners = contended.filter((r) => r.status === 200).length;
  const losers = contended.filter((r) => r.status === 409).length;
  check("25 parallel leases on one path yield exactly one holder", winners === 1, {
    winners,
    losers,
  });

  const short = await lease("ttl.md", "holder-x", 1000);
  check("short lease granted", short.status === 200, short);
  await sleep(1400);
  const takeover = await lease("ttl.md", "holder-y");
  check("expired lease is reclaimable", takeover.status === 200, takeover);

  const zombie = await write("ttl.md", "holder-x", null, "zombie write");
  check(
    "expired holder cannot write after takeover",
    zombie.status === 423 && zombie.body.reason === "held-by-other",
    zombie,
  );

  const files = await call("GET", "/files");
  const paths = files.body.map((f) => f.path);
  check("listing returns committed files", paths.includes("notes.md"), paths);
  check(
    "listing shows the live lease holder",
    files.body.find((f) => f.path === "notes.md").holder === "agent-b",
    files.body,
  );
  check(
    "listing omits leased-but-never-written paths",
    files.body.find((f) => f.path === "ttl.md") === undefined,
    files.body,
  );

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
};

run().catch((err) => {
  console.error("harness error", err);
  process.exit(2);
});
