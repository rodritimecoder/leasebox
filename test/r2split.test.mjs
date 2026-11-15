import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

const BASE = process.env.LEASEBOX_URL ?? "http://127.0.0.1:8787";
const WS = `r2-${Date.now().toString(36)}`;
const REPO = mkdtempSync(join(tmpdir(), "leasebox-r2-"));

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

const git = async (args) => {
  const { stdout } = await exec("git", args, { cwd: REPO });
  return stdout.trim();
};

const run = async () => {
  await git(["init", "-q"]);
  await git(["config", "user.email", "r2@test"]);
  await git(["config", "user.name", "r2"]);
  writeFileSync(join(REPO, "README.md"), "# repo\n");
  await git(["add", "-A"]);
  await git(["commit", "-q", "-m", "initial"]);

  const leased = await call("POST", "/lease", { path: "docs/big.md", holder: "agent-a" });
  check("lease granted", leased.status === 200, leased);

  const payload = "# big\n" + "x".repeat(4096) + "\n";
  const written = await call("PUT", "/file", {
    path: "docs/big.md",
    holder: "agent-a",
    expectedEtag: null,
    content: payload,
  });
  check("write accepted", written.status === 200, written);

  const changes = await call("GET", "/changes?since=0");
  const entry = changes.body.entries?.[0];
  check("the change log records the write", entry?.op === "write", changes.body);
  check("the change log carries no bytes", entry !== undefined && !("content" in entry), entry);
  check("the change log carries the etag", entry?.etag === written.body.etag, entry);
  check("the change log carries the size", entry?.size === payload.length, entry);
  check(
    "the change log carries no payload-sized field",
    Object.values(entry ?? {}).every((v) => typeof v !== "string" || v.length < 256),
    entry,
  );

  const listed = await call("GET", "/files");
  check("the file list holds metadata only", listed.status === 200 && listed.body[0].size === payload.length, listed.body);
  check("the file list exposes no content field", !("content" in (listed.body[0] ?? {})), listed.body);

  const content = await call("GET", "/content?path=docs%2Fbig.md");
  check("content is served from the blob store", content.status === 200 && content.body.content === payload, {
    status: content.status,
    length: content.body?.content?.length,
  });

  const removed = await call("DELETE", "/file", { path: "docs/big.md", holder: "agent-a" });
  check("delete accepted under the lease", removed.status === 200, removed);

  const gone = await call("GET", "/content?path=docs%2Fbig.md");
  check("the blob is gone after delete", gone.status === 404, gone);

  const afterDelete = await call("GET", "/changes?since=0");
  const ops = afterDelete.body.entries.map((e) => e.op);
  check("the change log records the delete", ops.includes("delete"), ops);

  const second = await call("POST", "/lease", { path: "docs/keep.md", holder: "agent-b" });
  check("second lease granted", second.status === 200, second);
  await call("PUT", "/file", {
    path: "docs/keep.md",
    holder: "agent-b",
    expectedEtag: null,
    content: "keep me\n",
  });

  const sync = await exec(
    process.execPath,
    [new URL("../committer/committer.mjs", import.meta.url).pathname, "once"],
    {
      env: {
        ...process.env,
        WORKER_URL: BASE,
        WORKSPACE: WS,
        REPO_PATH: REPO,
        STATE_PATH: join(REPO, ".leasebox-state.json"),
      },
    },
  );
  check("the committer ran", sync.stdout.includes("changed"), sync.stdout);

  const keepPath = join(REPO, "docs/keep.md");
  check("the surviving file is materialized", existsSync(keepPath), { keepPath });
  check(
    "the surviving file has the right bytes",
    existsSync(keepPath) && readFileSync(keepPath, "utf8") === "keep me\n",
    { content: existsSync(keepPath) ? readFileSync(keepPath, "utf8") : null },
  );
  check("the deleted file is not materialized", !existsSync(join(REPO, "docs/big.md")), {
    big: join(REPO, "docs/big.md"),
  });

  const tree = await git(["ls-files"]);
  check("git tracks only the surviving file", tree.includes("docs/keep.md") && !tree.includes("docs/big.md"), { tree });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
};

run().catch((err) => {
  console.error("harness error", err);
  process.exit(2);
});
