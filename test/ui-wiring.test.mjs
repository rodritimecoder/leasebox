import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";

const TOKEN = "ui-wiring-test-secret";
const WS = `ui-${Date.now().toString(36)}`;
const TARGET_WS = `ui-tgt-${Date.now().toString(36)}`;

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

const waitFor = async (predicate, timeoutMs = 15_000, stepMs = 50) => {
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

const decodeEntities = (str) =>
  str
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&times;/g, "\u00d7")
    .replace(/&amp;/g, "&");

const parseAttrs = (raw) => {
  const attrs = {};
  const re = /([a-zA-Z0-9_:-]+)(?:="([^"]*)")?/g;
  let m;
  while ((m = re.exec(raw)) !== null) {
    attrs[m[1]] = m[2] !== undefined ? decodeEntities(m[2]) : "";
  }
  return attrs;
};

const VOID_TAGS = new Set(["input", "br", "hr", "img", "meta", "link"]);

const matchesSelector = (node, sel) => {
  if (!node || node.nodeType !== 1) return false;
  if (sel.startsWith("#")) return node.id === sel.slice(1);
  if (sel.startsWith(".")) return node.classList.contains(sel.slice(1));
  return node.tagName.toLowerCase() === sel.toLowerCase();
};

class ClassList {
  constructor(el) {
    this.el = el;
  }
  _set() {
    return new Set((this.el.className || "").split(/\s+/).filter(Boolean));
  }
  _write(set) {
    this.el.className = [...set].join(" ");
  }
  add(...names) {
    const s = this._set();
    for (const n of names) if (n) s.add(n);
    this._write(s);
  }
  remove(...names) {
    const s = this._set();
    for (const n of names) s.delete(n);
    this._write(s);
  }
  toggle(name, force) {
    const s = this._set();
    const shouldAdd = force !== undefined ? Boolean(force) : !s.has(name);
    if (shouldAdd) s.add(name);
    else s.delete(name);
    this._write(s);
    return shouldAdd;
  }
  contains(name) {
    return this._set().has(name);
  }
}

class TextNode {
  constructor(text) {
    this.nodeType = 3;
    this._text = String(text);
  }
  get textContent() {
    return this._text;
  }
  set textContent(v) {
    this._text = String(v);
  }
}

class Element {
  constructor(tagName) {
    this.nodeType = 1;
    this.tagName = String(tagName).toUpperCase();
    this.id = "";
    this.className = "";
    this.classList = new ClassList(this);
    this.attrs = {};
    this.children = [];
    this.value = "";
    this.srcdoc = "";
    this.selectionStart = 0;
    this.scrollTop = 0;
    this.scrollHeight = 0;
    this.files = [];
    this.listeners = new Map();
    this.onclick = null;
    this.oninput = null;
    this.onkeydown = null;
    this.onchange = null;
    this._rawInner = "";
  }
  setAttribute(k, v) {
    const sv = String(v);
    this.attrs[k] = sv;
    if (k === "id") this.id = sv;
    if (k === "class") this.className = sv;
    if (k === "value") this.value = sv;
  }
  getAttribute(k) {
    if (k === "id") return this.id || null;
    if (k === "class") return this.className || null;
    return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null;
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  focus() {}
  click() {
    if (typeof this.onclick === "function") this.onclick({});
  }
  appendChild(child) {
    this.children.push(child);
    return child;
  }
  get textContent() {
    return this.children.map((c) => c.textContent).join("");
  }
  set textContent(v) {
    const s = String(v ?? "");
    this.children = s.length > 0 ? [new TextNode(s)] : [];
    this._rawInner = s;
  }
  get innerHTML() {
    return this._rawInner;
  }
  set innerHTML(html) {
    const src = String(html ?? "");
    this._rawInner = src;
    this.children = [];
    if (!src) return;
    const stack = [this];
    const tokenRe = /(<\/?[a-zA-Z0-9-]+(?:\s+[^>]*)?\/?>)|([^<]+)/g;
    let m;
    while ((m = tokenRe.exec(src)) !== null) {
      if (m[2] !== undefined) {
        const text = decodeEntities(m[2]);
        if (text.length > 0) stack[stack.length - 1].appendChild(new TextNode(text));
        continue;
      }
      const tag = m[1];
      if (tag.startsWith("</")) {
        if (stack.length > 1) stack.pop();
        continue;
      }
      const selfClose = tag.endsWith("/>");
      const inner = tag.slice(1, selfClose ? -2 : -1).trim();
      const spIdx = inner.search(/\s/);
      const name = spIdx === -1 ? inner : inner.slice(0, spIdx);
      const attrRaw = spIdx === -1 ? "" : inner.slice(spIdx + 1);
      const node = new Element(name);
      const attrs = parseAttrs(attrRaw);
      for (const [k, v] of Object.entries(attrs)) {
        node.setAttribute(k, v);
      }
      stack[stack.length - 1].appendChild(node);
      if (!selfClose && !VOID_TAGS.has(name.toLowerCase())) {
        stack.push(node);
      }
    }
  }
  _walk(pred, out) {
    for (const c of this.children) {
      if (c.nodeType !== 1) continue;
      if (pred(c)) out.push(c);
      c._walk(pred, out);
    }
  }
  querySelectorAll(sel) {
    const out = [];
    this._walk((n) => matchesSelector(n, sel), out);
    return out;
  }
  querySelector(sel) {
    const out = this.querySelectorAll(sel);
    return out[0] ?? null;
  }
}

const buildDomFromHtml = (html) => {
  const staticEls = new Map();
  const tagRe = /<([a-zA-Z0-9-]+)([^>]*\bid="([^"]+)"[^>]*)>/g;
  let m;
  while ((m = tagRe.exec(html)) !== null) {
    const node = new Element(m[1]);
    const attrs = parseAttrs(m[2]);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    staticEls.set(m[3], node);
  }
  const findDynamic = (id) => {
    for (const root of staticEls.values()) {
      const hit = root.querySelector(`#${id}`);
      if (hit) return hit;
    }
    return null;
  };
  const doc = {
    getElementById(id) {
      return staticEls.get(id) ?? findDynamic(id);
    },
    createElement(tag) {
      return new Element(tag);
    },
  };
  return { doc, staticEls };
};

const api = async (base, ws, method, path, body) => {
  const headers = { authorization: `Bearer ${TOKEN}` };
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
  return { status: res.status, body: parsed };
};

const run = async () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), "leasebox-ui-test-"));
  tempDirs.add(tmpRoot);
  const worker = await spawnWorker(join(tmpRoot, "persist"));
  const base = worker.base;
  const wsBase = base.replace(/^http/, "ws");
  const sockets = new Set();
  const timers = new Set();
  let runnerWs = null;

  try {
    const pageRes = await fetch(`${base}/`);
    check("GET / serves built UI", pageRes.status === 200, pageRes.status);
    const html = await pageRes.text();

    const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(html);
    check("built UI contains inline script", scriptMatch !== null, null);
    const inlineJs = scriptMatch ? scriptMatch[1] : "";

    check("built UI does not read st.activeJob", !inlineJs.includes("st.activeJob)"), true);
    check("built UI does not read st.connected", !inlineJs.includes("st.connected"), true);
    check("built UI does not listen for chat_update", !inlineJs.includes('"chat_update"'), true);
    check("built UI does not listen for turn_done", !inlineJs.includes('"turn_done"'), true);
    check("built UI does not listen for turn_error", !inlineJs.includes('"turn_error"'), true);

    const { doc } = buildDomFromHtml(html);
    const storageMap = new Map();
    const TrackedWebSocket = class extends WebSocket {
      constructor(url, protocols) {
        super(url, protocols);
        sockets.add(this);
        this.addEventListener("close", () => sockets.delete(this));
      }
    };
    const sandbox = {
      document: doc,
      location: {
        search: `?ws=${encodeURIComponent(WS)}&name=alice&token=${encodeURIComponent(TOKEN)}`,
        pathname: "/",
        protocol: "http:",
        host: new URL(base).host,
        origin: base,
      },
      history: { replaceState() {} },
      localStorage: {
        getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
        setItem: (k, v) => storageMap.set(k, String(v)),
        removeItem: (k) => storageMap.delete(k),
      },
      URLSearchParams,
      URL,
      encodeURIComponent,
      decodeURIComponent,
      FormData,
      Blob,
      WebSocket: TrackedWebSocket,
      fetch: (url, opts) => {
        const full = typeof url === "string" && url.startsWith("/") ? `${base}${url}` : url;
        return fetch(full, opts);
      },
      prompt: () => null,
      console,
      setTimeout: (fn, ms) => {
        const id = setTimeout(() => {
          timers.delete(id);
          fn();
        }, ms);
        timers.add(id);
        return id;
      },
      clearTimeout: (id) => {
        timers.delete(id);
        clearTimeout(id);
      },
    };
    vm.runInNewContext(inlineJs, sandbox);

    const el = (id) => doc.getElementById(id);

    const offlineSeen = await waitFor(() => {
      const pill = el("runnerPill");
      return pill.classList.contains("pill--offline") && el("runnerText").textContent === "runner off";
    });
    check("runner pill shows offline initially", offlineSeen === true, {
      cls: el("runnerPill").className,
      text: el("runnerText").textContent,
    });

    const runnerJobs = [];
    runnerWs = new WebSocket(
      `${wsBase}/v1/${WS}/runner?runnerId=ui-r1&token=${encodeURIComponent(TOKEN)}`,
    );
    runnerWs.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.type === "job" && msg.job) runnerJobs.push(msg.job);
    });
    await new Promise((resolve, reject) => {
      runnerWs.addEventListener("open", resolve);
      runnerWs.addEventListener("error", reject);
    });

    const onlineSeen = await waitFor(() =>
      el("runnerPill").classList.contains("pill--online") &&
      el("runnerText").textContent === "runner online",
    );
    check("runner pill flips to online on live runner_status", onlineSeen === true, {
      cls: el("runnerPill").className,
      text: el("runnerText").textContent,
    });

    el("chatInput").value = "hello live stream";
    el("sendTurnBtn").click();

    const job1 = await waitFor(() => runnerJobs[0] ?? null);
    check("mock runner receives first turn job from UI", job1 !== null, runnerJobs);

    const liveStatus1 = await api(base, WS, "GET", "/runner/status");
    check(
      "live /runner/status exposes online and activeJobId",
      liveStatus1.body?.online === true && liveStatus1.body?.activeJobId === job1?.jobId,
      liveStatus1.body,
    );

    const busySeen = await waitFor(() =>
      el("runnerPill").classList.contains("pill--running") &&
      el("runnerText").textContent === "runner busy",
    );
    check("runner pill flips to busy when activeJobId is set", busySeen === true, {
      cls: el("runnerPill").className,
      text: el("runnerText").textContent,
    });

    runnerWs.send(
      JSON.stringify({
        type: "chunk",
        chatId: job1.chatId,
        jobId: job1.jobId,
        text: "Hello ",
        toolEvents: [{ tool: "read", title: "Read AGENTS.md", status: "completed" }],
      }),
    );

    const chunk1Seen = await waitFor(() => {
      const s = el("streamingMsg");
      if (!s) return false;
      const t = s.querySelector(".msg__text")?.textContent ?? "";
      return t.includes("Hello ") && s.textContent.includes("Read AGENTS.md");
    });
    check("live chunk renders streaming message and tool pill before done", chunk1Seen === true, {
      stream: el("streamingMsg")?.textContent ?? null,
    });

    runnerWs.send(
      JSON.stringify({
        type: "chunk",
        chatId: job1.chatId,
        jobId: job1.jobId,
        text: "world!",
        toolEvents: [],
      }),
    );

    const chunk2Seen = await waitFor(() => {
      const s = el("streamingMsg");
      return s?.querySelector(".msg__text")?.textContent === "Hello world!";
    });
    check("subsequent chunk appends live text to streaming message", chunk2Seen === true, {
      text: el("streamingMsg")?.querySelector(".msg__text")?.textContent ?? null,
    });

    runnerWs.send(
      JSON.stringify({
        type: "done",
        chatId: job1.chatId,
        jobId: job1.jobId,
        opencodeSessionId: "ses-ui-1",
        text: "Hello world!",
        toolEvents: [{ tool: "read", title: "Read AGENTS.md", status: "completed" }],
      }),
    );

    const doneSeen = await waitFor(() =>
      el("streamingMsg") === null &&
      el("chatMessages").textContent.includes("Hello world!") &&
      el("activeChatStatus").textContent === "idle" &&
      el("runnerPill").classList.contains("pill--online") &&
      el("runnerText").textContent === "runner online",
    );
    check("done clears stream, renders persisted turn, and resets status", doneSeen === true, {
      streaming: el("streamingMsg") !== null,
      status: el("activeChatStatus").textContent,
      pill: el("runnerPill").className,
      runnerText: el("runnerText").textContent,
    });

    el("chatInput").value = "trigger failure";
    el("sendTurnBtn").click();
    const job2 = await waitFor(() => runnerJobs[1] ?? null);
    check("mock runner receives second turn job", job2 !== null, runnerJobs);

    runnerWs.send(
      JSON.stringify({
        type: "error",
        chatId: job2.chatId,
        jobId: job2.jobId,
        error: "mock failure boom",
      }),
    );

    const errorSeen = await waitFor(() =>
      !el("chatNotice").classList.contains("is-hidden") &&
      el("chatNotice").textContent.includes("mock failure boom") &&
      el("activeChatStatus").textContent === "error",
    );
    check("error event surfaces chat notice and error status", errorSeen === true, {
      hidden: el("chatNotice").classList.contains("is-hidden"),
      notice: el("chatNotice").textContent,
      status: el("activeChatStatus").textContent,
    });

    el("tabEditor").click();
    check(
      "Files tab becomes active",
      !el("editorView").classList.contains("is-hidden") &&
        el("chatView").classList.contains("is-hidden"),
      { editor: el("editorView").className, chat: el("chatView").className },
    );

    const extChat = await api(base, WS, "POST", "/chat", {
      author: "bob",
      title: "External chat",
    });
    const extChatId = extChat.body?.meta?.chatId;
    const extTurn = await api(base, WS, "POST", "/chat/turn", {
      chatId: extChatId,
      author: "bob",
      prompt: "external ping",
    });
    const job3 = await waitFor(() => runnerJobs[2] ?? null);
    check("external turn dispatched to runner", extTurn.status === 200 && job3 !== null, extTurn);

    const listRefreshed = await waitFor(() =>
      el("chatList").textContent.includes("External chat") &&
      el("chatRailCount").textContent === "2",
    );
    check("chat_event updated refreshes chat list without yanking active tab", listRefreshed === true && !el("editorView").classList.contains("is-hidden"), {
      chatRailCount: el("chatRailCount").textContent,
      editorHidden: el("editorView").classList.contains("is-hidden"),
      chatHidden: el("chatView").classList.contains("is-hidden"),
    });

    runnerWs.send(
      JSON.stringify({
        type: "done",
        chatId: job3.chatId,
        jobId: job3.jobId,
        opencodeSessionId: "ses-ui-2",
        text: "external ok",
        toolEvents: [],
      }),
    );

    el("tabShare").click();
    const emptyLinks = await waitFor(() =>
      el("linksList").textContent.includes("No linked workspaces yet."),
    );
    check("Share tab loads empty linked workspaces list", emptyLinks === true, {
      linksList: el("linksList").textContent,
    });

    el("linkTargetInput").value = TARGET_WS;
    el("linkAliasInput").value = "ext";
    el("linkAddBtn").click();

    const addedLink = await waitFor(() =>
      el("linksList").textContent.includes("_linked/ext") &&
      el("linksList").textContent.includes(TARGET_WS),
    );
    check("Share tab links workspace and updates list", addedLink === true, {
      linksList: el("linksList").textContent,
      result: el("linkResult").textContent,
    });

    const serverLinks1 = await api(base, WS, "GET", "/links");
    check(
      "GET /links reflects UI-added link",
      serverLinks1.status === 200 &&
        serverLinks1.body?.links?.length === 1 &&
        serverLinks1.body.links[0].target === TARGET_WS &&
        serverLinks1.body.links[0].alias === "ext",
      serverLinks1.body,
    );

    const removeBtn = el("linksList").querySelector("button");
    check("link row renders Remove button", removeBtn !== null, el("linksList").innerHTML);
    removeBtn.click();

    const removedLink = await waitFor(() =>
      el("linksList").textContent.includes("No linked workspaces yet."),
    );
    check("Remove button unlinks workspace in UI", removedLink === true, {
      linksList: el("linksList").textContent,
    });

    const serverLinks2 = await api(base, WS, "GET", "/links");
    check(
      "GET /links is empty after UI removal",
      serverLinks2.status === 200 && serverLinks2.body?.links?.length === 0,
      serverLinks2.body,
    );
  } finally {
    for (const id of timers) clearTimeout(id);
    timers.clear();
    if (runnerWs) {
      try { runnerWs.close(); } catch {}
    }
    for (const ws of sockets) {
      try { ws.close(); } catch {}
    }
    sockets.clear();
    killGroup(worker.child);
    if (failed > 0) {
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
