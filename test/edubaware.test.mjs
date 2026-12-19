import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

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

let server = null;
let persistDir = null;
let baseUrl = process.env.LEASEBOX_URL || "";

const freePort = () =>
  new Promise((resolve, reject) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const addr = s.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      s.close((err) => (err ? reject(err) : resolve(port)));
    });
    s.on("error", reject);
  });

const startServer = async () => {
  persistDir = mkdtempSync(join(tmpdir(), "leasebox-eduba-"));
  const port = await freePort();
  baseUrl = `http://127.0.0.1:${port}`;
  server = spawn(
    process.execPath,
    ["node_modules/wrangler/bin/wrangler.js", "dev", "--ip", "127.0.0.1", "--port", String(port), "--persist-to", persistDir],
    { stdio: "pipe", detached: true },
  );
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${baseUrl}/v1`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("wrangler dev failed to start for edubaware test");
};

const putFile = async (ws, path, content) => {
  const lease = await fetch(`${baseUrl}/v1/${ws}/lease`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path, holder: "test" }),
  });
  assert.equal(lease.status, 200);
  const l = await lease.json();
  const put = await fetch(`${baseUrl}/v1/${ws}/file`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path, holder: "test", expectedEtag: l.etag, content }),
  });
  assert.equal(put.status, 200);
};

try {
  if (!baseUrl) await startServer();
  const tag = Date.now().toString(36);
  const srcWs = `tpl-${tag}`;
  const impWs = `imp-${tag}`;
  const cloneWs = `cln-${tag}`;

  const uiRes = await fetch(`${baseUrl}/`);
  assert.equal(uiRes.status, 200);
  const uiHtml = await uiRes.text();
  for (const needle of ["leasebox presence", 'id="tabChat"', 'id="tabEditor"', 'id="tabDashboard"', 'id="tabShare"']) {
    assert.ok(uiHtml.includes(needle), `UI missing ${needle}`);
  }

  await putFile(srcWs, "AGENTS.md", "# Rules\nBe concise.");
  await putFile(srcWs, "index.html", "<h1>Hello Dashboard</h1>");
  await putFile(srcWs, "commands/plan.md", "Draft a concise plan.");

  const ctxRes = await fetch(`${baseUrl}/v1/${srcWs}/context`);
  assert.equal(ctxRes.status, 200);
  const ctx = await ctxRes.json();
  assert.deepEqual(ctx.instructionFiles, ["AGENTS.md"]);
  assert.equal(ctx.dashboardPath, "index.html");
  assert.equal(ctx.commands.length, 1);
  assert.equal(ctx.commands[0].name, "plan");

  const expRes = await fetch(`${baseUrl}/v1/${srcWs}/export`);
  assert.equal(expRes.status, 200);
  assert.ok((expRes.headers.get("content-type") || "").includes("application/zip"));
  const zipBytes = new Uint8Array(await expRes.arrayBuffer());
  assert.ok(zipBytes.length > 50);

  const impRes = await fetch(`${baseUrl}/v1/${impWs}/import`, {
    method: "POST",
    headers: { "content-type": "application/zip" },
    body: zipBytes,
  });
  assert.equal(impRes.status, 201);
  const impJson = await impRes.json();
  assert.equal(impJson.imported, 3);

  const checkFile = await fetch(`${baseUrl}/v1/${impWs}/content?path=AGENTS.md`);
  assert.equal(checkFile.status, 200);
  assert.equal((await checkFile.json()).content, "# Rules\nBe concise.");

  const evilTraversal = makeZip([{ path: "../evil.txt", content: "nope" }]);
  const bad1 = await fetch(`${baseUrl}/v1/${impWs}/import`, {
    method: "POST",
    headers: { "content-type": "application/zip" },
    body: evilTraversal,
  });
  assert.equal(bad1.status, 400);

  const evilChat = makeZip([{ path: "_chats/pwn.json", content: "{}" }]);
  const bad2 = await fetch(`${baseUrl}/v1/${impWs}/import`, {
    method: "POST",
    headers: { "content-type": "application/zip" },
    body: evilChat,
  });
  assert.equal(bad2.status, 400);

  const cloneRes = await fetch(`${baseUrl}/v1/${srcWs}/clone`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ target: cloneWs }),
  });
  assert.equal(cloneRes.status, 201);
  const cloneJson = await cloneRes.json();
  assert.equal(cloneJson.cloned, 3);

  const clonedHtml = await fetch(`${baseUrl}/v1/${cloneWs}/content?path=index.html`);
  assert.equal((await clonedHtml.json()).content, "<h1>Hello Dashboard</h1>");

  const invRes = await fetch(`${baseUrl}/v1/${srcWs}/invite`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "alice", role: "builder", ttlMs: 3600_000 }),
  });
  assert.equal(invRes.status, 201);
  const inv = await invRes.json();
  assert.ok(inv.token.startsWith("lbx_"));
  assert.equal(inv.member.role, "builder");
  assert.equal(inv.member.tokenHash, undefined);

  const memRes = await fetch(`${baseUrl}/v1/${srcWs}/members`);
  assert.equal(memRes.status, 200);
  const mems = (await memRes.json()).members;
  assert.equal(mems.length, 1);
  assert.equal(mems[0].tokenHash, undefined);

  const delRes = await fetch(`${baseUrl}/v1/${srcWs}/member`, {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: inv.member.id }),
  });
  assert.equal(delRes.status, 200);

  const memRes2 = await fetch(`${baseUrl}/v1/${srcWs}/members`);
  assert.equal((await memRes2.json()).members.length, 0);

  console.log("PASS: edubaware suite (UI shell, context, zip export/import, negative controls, clone, invites/revoke)");
} finally {
  if (server && server.pid) {
    try { process.kill(-server.pid, "SIGTERM"); } catch {}
    await new Promise((r) => setTimeout(r, 300));
    try { process.kill(-server.pid, "SIGKILL"); } catch {}
  }
  if (persistDir) rmSync(persistDir, { recursive: true, force: true });
}
