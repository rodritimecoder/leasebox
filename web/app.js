(() => {
  const qs = new URLSearchParams(location.search);
  const TOKEN_KEY = "leasebox_token";

  const urlToken = qs.get("token");
  if (urlToken) {
    localStorage.setItem(TOKEN_KEY, urlToken);
    qs.delete("token");
    const clean = `${location.pathname}${qs.toString() ? "?" + qs.toString() : ""}`;
    history.replaceState(null, "", clean);
  }

  let workspace = qs.get("ws") || localStorage.getItem("leasebox_ws") || "demo";
  let userName = qs.get("name") || localStorage.getItem("leasebox_name") || `user-${Math.random().toString(36).slice(2, 6)}`;
  localStorage.setItem("leasebox_ws", workspace);
  localStorage.setItem("leasebox_name", userName);

  const el = (id) => document.getElementById(id);

  let files = [];
  let chats = [];
  let context = { instructionFiles: [], dashboardPath: null, commands: [], starterPrompts: [] };
  let activeChatId = null;
  let activeChat = null;
  let streamState = null;
  let currentPath = null;
  let currentEtag = null;
  let subMode = "preview";
  let attachedFiles = [];
  let wsPresence = null;
  let rosterMembers = [];
  let atRange = null;
  let slashActive = false;

  const authHeaders = (extra = {}) => {
    const token = localStorage.getItem(TOKEN_KEY);
    return token ? { ...extra, Authorization: `Bearer ${token}` } : { ...extra };
  };

  const setStatus = (text) => {
    el("status").textContent = text;
  };

  const escapeHtml = (s) =>
    String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

  const renderMarkdown = (src) => {
    const lines = String(src || "").split("\n");
    let out = "";
    let inCode = false;
    let inList = false;
    for (const raw of lines) {
      if (raw.startsWith("```")) {
        if (inList) { out += "</ul>"; inList = false; }
        out += inCode ? "</code></pre>" : "<pre><code>";
        inCode = !inCode;
        continue;
      }
      if (inCode) {
        out += escapeHtml(raw) + "\n";
        continue;
      }
      const line = raw.trimEnd();
      if (!line.trim()) {
        if (inList) { out += "</ul>"; inList = false; }
        continue;
      }
      if (line.startsWith("### ")) { out += `<h3>${inlineMd(line.slice(4))}</h3>`; continue; }
      if (line.startsWith("## ")) { out += `<h2>${inlineMd(line.slice(3))}</h2>`; continue; }
      if (line.startsWith("# ")) { out += `<h1>${inlineMd(line.slice(2))}</h1>`; continue; }
      if (/^[-*] /.test(line)) {
        if (!inList) { out += "<ul>"; inList = true; }
        out += `<li>${inlineMd(line.slice(2))}</li>`;
        continue;
      }
      if (inList) { out += "</ul>"; inList = false; }
      out += `<p>${inlineMd(line)}</p>`;
    }
    if (inList) out += "</ul>";
    if (inCode) out += "</code></pre>";
    return out;
  };

  const inlineMd = (s) =>
    escapeHtml(s)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");

  const api = async (method, path, body) => {
    const opts = { method, headers: authHeaders() };
    if (body !== undefined) {
      opts.headers["content-type"] = "application/json";
      opts.body = JSON.stringify(body);
    }
    const res = await fetch(`/v1/${encodeURIComponent(workspace)}${path}`, opts);
    const ct = res.headers.get("content-type") || "";
    const data = ct.includes("application/json") ? await res.json() : await res.text();
    if (!res.ok) {
      const msg = (data && typeof data === "object" && (data.error || data.reason)) || `HTTP ${res.status}`;
      const err = new Error(String(msg));
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  };

  const setUserHeader = () => {
    el("wsInput").value = workspace;
    el("userNameLabel").textContent = userName;
    el("userAvatar").textContent = (userName[0] || "Y").toUpperCase();
  };

  const switchTab = (name) => {
    const map = {
      chat: ["tabChat", "chatView"],
      editor: ["tabEditor", "editorView"],
      dashboard: ["tabDashboard", "dashboardView"],
      share: ["tabShare", "shareView"],
    };
    for (const [k, [tabId, viewId]] of Object.entries(map)) {
      const active = k === name;
      el(tabId).classList.toggle("tab--active", active);
      el(tabId).setAttribute("aria-selected", active ? "true" : "false");
      el(viewId).classList.toggle("is-hidden", !active);
    }
    if (name === "dashboard") loadDashboard();
    if (name === "share") {
      loadMembers();
      loadLinks();
    }
  };

  const loadFiles = async () => {
    files = await api("GET", "/files");
    el("fileCount").textContent = String(files.length);
    renderFileTree();
  };

  const loadContext = async () => {
    try {
      context = await api("GET", "/context");
    } catch {
      context = { instructionFiles: [], dashboardPath: null, commands: [], starterPrompts: [] };
    }
    renderFileTree();
    if (!activeChatId) renderChatMessages();
    el("dashboardPathBadge").textContent = context.dashboardPath || "none detected";
  };

  const renderFileTree = () => {
    const box = el("fileTree");
    box.innerHTML = "";
    const ctxSet = new Set(context.instructionFiles || []);
    const sorted = [...files].sort((a, b) => {
      const ac = ctxSet.has(a.path) ? 0 : 1;
      const bc = ctxSet.has(b.path) ? 0 : 1;
      if (ac !== bc) return ac - bc;
      return a.path.localeCompare(b.path);
    });
    if (sorted.length === 0) {
      box.innerHTML = '<div class="muted" style="padding:6px 8px;font-size:12px;">Empty workspace. Create a file or import a .zip.</div>';
      return;
    }
    for (const f of sorted) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "tree-item" + (f.path === currentPath ? " tree-item--active" : "") + (ctxSet.has(f.path) ? " tree-item--ctx" : "");
      btn.innerHTML = `<span class="tree-dot" aria-hidden="true"></span><span class="tree-item__name">${escapeHtml(f.path)}</span>${f.holder ? `<span class="tree-lock">${escapeHtml(f.holder)}</span>` : ""}`;
      btn.onclick = () => openFile(f.path);
      box.appendChild(btn);
    }
  };

  const openFile = async (path) => {
    switchTab("editor");
    setStatus(`loading ${path}`);
    try {
      const data = await api("GET", `/content?path=${encodeURIComponent(path)}`);
      currentPath = data.path;
      currentEtag = data.etag;
      el("currentPath").textContent = data.path;
      el("meta").textContent = `v${data.version} · ${data.etag.slice(0, 8)}`;
      el("editor").value = data.content;
      const rec = files.find((f) => f.path === path);
      const badge = el("fileLeaseBadge");
      if (rec && rec.holder) {
        badge.textContent = `leased by ${rec.holder}`;
        badge.classList.remove("is-hidden");
      } else {
        badge.classList.add("is-hidden");
      }
      renderFilePreview(data.path, data.content);
      renderFileTree();
      sendFocus(path);
      setStatus("ready");
    } catch (err) {
      setStatus(err.message);
    }
  };

  const renderFilePreview = (path, content) => {
    const isHtml = path.toLowerCase().endsWith(".html");
    el("previewMd").classList.toggle("is-hidden", subMode !== "preview" || isHtml);
    el("previewHtml").classList.toggle("is-hidden", subMode !== "preview" || !isHtml);
    el("editor").classList.toggle("is-hidden", subMode !== "edit");
    if (isHtml) {
      el("previewHtml").srcdoc = content;
    } else {
      el("previewMd").innerHTML = renderMarkdown(content) || '<p class="muted">(empty file)</p>';
    }
  };

  const setSubMode = (mode) => {
    subMode = mode;
    el("subPreview").classList.toggle("seg--active", mode === "preview");
    el("subEdit").classList.toggle("seg--active", mode === "edit");
    renderFilePreview(currentPath || "", el("editor").value);
  };

  const saveFile = async () => {
    if (!currentPath) return;
    setStatus(`saving ${currentPath}`);
    try {
      await api("POST", "/lease", { path: currentPath, holder: userName, ttlMs: 30000 });
      const res = await api("PUT", "/file", {
        path: currentPath,
        holder: userName,
        expectedEtag: currentEtag,
        content: el("editor").value,
      });
      await api("DELETE", "/lease", { path: currentPath, holder: userName }).catch(() => {});
      currentEtag = res.etag;
      el("meta").textContent = `v${res.version} · ${res.etag.slice(0, 8)}`;
      renderFilePreview(currentPath, el("editor").value);
      await loadFiles();
      await loadContext();
      setStatus("saved");
    } catch (err) {
      setStatus(`save failed: ${err.message}`);
    }
  };

  const deleteFile = async () => {
    if (!currentPath) return;
    try {
      await api("POST", "/lease", { path: currentPath, holder: userName, ttlMs: 30000 });
      await api("DELETE", "/file", { path: currentPath, holder: userName });
      currentPath = null;
      currentEtag = null;
      el("currentPath").textContent = "no file selected";
      el("editor").value = "";
      el("previewMd").innerHTML = '<p class="muted">Select a file from the left tree.</p>';
      el("deleteConfirm").classList.add("is-hidden");
      await loadFiles();
      await loadContext();
      setStatus("deleted");
    } catch (err) {
      setStatus(`delete failed: ${err.message}`);
    }
  };

  const createNewFile = async () => {
    const p = el("newFilePath").value.trim();
    if (!p) return;
    try {
      await api("POST", "/lease", { path: p, holder: userName, ttlMs: 30000 });
      await api("PUT", "/file", { path: p, holder: userName, expectedEtag: null, content: `# ${p}\n` });
      await api("DELETE", "/lease", { path: p, holder: userName }).catch(() => {});
      el("newFilePath").value = "";
      el("newFileBar").classList.add("is-hidden");
      await loadFiles();
      await loadContext();
      await openFile(p);
      setSubMode("edit");
    } catch (err) {
      setStatus(err.message);
    }
  };

  const loadChats = async () => {
    try {
      const data = await api("GET", "/chats");
      chats = Array.isArray(data) ? data : (data.chats || []);
    } catch {
      chats = [];
    }
    el("chatRailCount").textContent = String(chats.length);
    renderChatList();
  };

  const renderChatList = () => {
    const box = el("chatList");
    box.innerHTML = "";
    if (chats.length === 0) {
      box.innerHTML = '<div class="muted" style="padding:6px 8px;font-size:12px;">No chats yet. Send a prompt to start.</div>';
      return;
    }
    for (const c of chats) {
      const cid = c.chatId || c.id;
      const title = c.title || "Untitled chat";
      const badge = (title.trim()[0] || c.author?.[0] || "C").toUpperCase();
      const status = c.status || "idle";
      const dotCls = status === "done" ? " chat-status-dot--done" : status === "error" ? " chat-status-dot--error" : status === "idle" ? " chat-status-dot--idle" : "";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "chat-item" + (cid === activeChatId ? " chat-item--active" : "");
      btn.innerHTML = `<span class="chat-badge" aria-hidden="true">${escapeHtml(badge)}</span><span class="chat-item__title">${escapeHtml(title)}</span><span class="chat-status-dot${dotCls}" aria-hidden="true"></span>`;
      btn.onclick = () => openChat(cid);
      box.appendChild(btn);
    }
  };

  const loadActiveChat = async (id) => {
    activeChatId = id;
    if (streamState && streamState.chatId !== id) streamState = null;
    try {
      activeChat = await api("GET", `/chat?id=${encodeURIComponent(id)}`);
      const meta = activeChat.meta || activeChat.chat || activeChat;
      el("activeChatTitle").textContent = meta.title || "Untitled chat";
      const authorChip = el("activeChatAuthor");
      if (meta.author) {
        authorChip.textContent = meta.author;
        authorChip.classList.remove("is-hidden");
      } else {
        authorChip.classList.add("is-hidden");
      }
      const forkChip = el("activeChatFork");
      if (meta.parentChatId) {
        forkChip.textContent = `forked from ${meta.parentChatId.slice(0, 6)}`;
        forkChip.classList.remove("is-hidden");
      } else {
        forkChip.classList.add("is-hidden");
      }
      const stChip = el("activeChatStatus");
      stChip.textContent = meta.status || "idle";
      stChip.classList.remove("is-hidden");
      if (meta.status !== "running" && streamState && streamState.chatId === id) {
        streamState = null;
      }
      if (meta.status === "error" && meta.error) {
        el("chatNotice").textContent = String(meta.error);
        el("chatNotice").classList.remove("is-hidden");
      } else {
        el("chatNotice").classList.add("is-hidden");
      }
      el("forkChatBtn").classList.remove("is-hidden");
      renderChatMessages();
      renderChatList();
    } catch (err) {
      setStatus(err.message);
    }
  };

  const openChat = async (id) => {
    switchTab("chat");
    return loadActiveChat(id);
  };

  const toolLabel = (ev) => ev.title || ev.label || ev.tool || ev.kind || "tool";

  const renderStreamingMessage = () => {
    if (!activeChatId || !streamState || streamState.chatId !== activeChatId) return;
    if (!streamState.text && streamState.toolEvents.length === 0) return;
    const box = el("chatMessages");
    const existing = el("streamingMsg");
    if (!existing) {
      renderChatMessages();
      return;
    }
    const textEl = existing.querySelector(".msg__text");
    if (textEl) textEl.textContent = streamState.text;
    const bodyEl = existing.querySelector(".msg__body");
    if (bodyEl) {
      let toolsEl = existing.querySelector(".msg__tools");
      if (streamState.toolEvents.length > 0) {
        const html = streamState.toolEvents
          .map((ev) => `<span class="tool-pill">${escapeHtml(toolLabel(ev))}</span>`)
          .join("");
        if (!toolsEl) {
          toolsEl = document.createElement("div");
          toolsEl.className = "msg__tools";
          bodyEl.appendChild(toolsEl);
        }
        toolsEl.innerHTML = html;
      }
    }
    box.scrollTop = box.scrollHeight;
  };

  const renderChatMessages = () => {
    const box = el("chatMessages");
    const turns = (activeChat && activeChat.turns) || [];
    const hasStream =
      activeChatId &&
      streamState &&
      streamState.chatId === activeChatId &&
      (streamState.text.length > 0 || streamState.toolEvents.length > 0);
    if (!activeChatId || (turns.length === 0 && !hasStream)) {
      const starters = (context.starterPrompts && context.starterPrompts.length > 0)
        ? context.starterPrompts
        : ["Summarize this workspace", "What should I look at first?", "Draft a plan"];
      box.innerHTML = `
        <div class="welcome">
          <div class="welcome__badge"><span class="welcome__badge-dot" aria-hidden="true"></span><span>${escapeHtml(workspace)}</span></div>
          <h2>What should we build?</h2>
          <p>Shared workspace chat. Type <code>@</code> to attach files or <code>/</code> for commands.</p>
          <div class="starter-grid">
            ${starters.map((p) => `<button type="button" class="starter-chip" data-prompt="${escapeHtml(p)}">${escapeHtml(p)}</button>`).join("")}
          </div>
        </div>
      `;
      box.querySelectorAll(".starter-chip").forEach((btn) => {
        btn.addEventListener("click", () => {
          el("chatInput").value = btn.getAttribute("data-prompt") || "";
          el("chatInput").focus();
        });
      });
      return;
    }

    box.innerHTML = "";
    for (const t of turns) {
      const role = t.role === "assistant" ? "assistant" : "user";
      const author = role === "assistant" ? "Assistant" : (t.author || "user");
      const wrap = document.createElement("div");
      wrap.className = `msg msg--${role}`;
      const tools = Array.isArray(t.toolEvents) && t.toolEvents.length > 0
        ? `<div class="msg__tools">${t.toolEvents.map((ev) => `<span class="tool-pill">${escapeHtml(toolLabel(ev))}</span>`).join("")}</div>`
        : "";
      wrap.innerHTML = `
        <span class="avatar">${escapeHtml((author[0] || "A").toUpperCase())}</span>
        <div class="msg__body">
          <div class="msg__head">
            <span class="msg__author">${escapeHtml(author)}</span>
            <span class="msg__time">${t.createdAt ? new Date(t.createdAt).toLocaleTimeString() : (t.at ? new Date(t.at).toLocaleTimeString() : "")}</span>
          </div>
          <div class="msg__text">${escapeHtml(t.content || t.text || t.prompt || "")}</div>
          ${tools}
        </div>
      `;
      box.appendChild(wrap);
    }
    if (hasStream) {
      const wrap = document.createElement("div");
      wrap.id = "streamingMsg";
      wrap.className = "msg msg--assistant msg--streaming";
      const tools = streamState.toolEvents.length > 0
        ? `<div class="msg__tools">${streamState.toolEvents.map((ev) => `<span class="tool-pill">${escapeHtml(toolLabel(ev))}</span>`).join("")}</div>`
        : "";
      wrap.innerHTML = `
        <span class="avatar">A</span>
        <div class="msg__body">
          <div class="msg__head">
            <span class="msg__author">Assistant</span>
            <span class="msg__time">streaming</span>
          </div>
          <div class="msg__text">${escapeHtml(streamState.text)}</div>
          ${tools}
        </div>
      `;
      box.appendChild(wrap);
    }
    box.scrollTop = box.scrollHeight;
  };

  const startNewChat = () => {
    activeChatId = null;
    activeChat = null;
    streamState = null;
    el("activeChatTitle").textContent = "New Chat";
    el("activeChatAuthor").classList.add("is-hidden");
    el("activeChatFork").classList.add("is-hidden");
    el("activeChatStatus").classList.add("is-hidden");
    el("forkChatBtn").classList.add("is-hidden");
    el("chatNotice").classList.add("is-hidden");
    renderChatMessages();
    renderChatList();
    el("chatInput").focus();
  };

  const sendTurn = async () => {
    const prompt = el("chatInput").value.trim();
    if (!prompt) return;
    el("chatNotice").classList.add("is-hidden");
    try {
      if (!activeChatId) {
        const created = await api("POST", "/chat", {
          author: userName,
          title: prompt.slice(0, 48),
        });
        activeChatId = (created.meta && created.meta.chatId) || (created.chat && created.chat.id) || created.chatId || created.id;
      }
      const payload = {
        chatId: activeChatId,
        author: userName,
        prompt,
        files: attachedFiles,
      };
      const agent = el("chatAgent").value.trim();
      const model = el("chatModel").value.trim();
      if (agent) payload.agent = agent;
      if (model) payload.model = model;
      await api("POST", "/chat/turn", payload);
      el("chatInput").value = "";
      attachedFiles = [];
      renderAttachedPills();
      await loadChats();
      await openChat(activeChatId);
    } catch (err) {
      el("chatNotice").textContent = err.message;
      el("chatNotice").classList.remove("is-hidden");
    }
  };

  const forkActiveChat = async () => {
    if (!activeChatId) return;
    try {
      const currentMeta = activeChat && (activeChat.meta || activeChat.chat);
      const forked = await api("POST", "/chat", {
        author: userName,
        title: `Fork: ${(currentMeta && currentMeta.title) || "chat"}`,
        parentChatId: activeChatId,
      });
      const newId = (forked.meta && forked.meta.chatId) || (forked.chat && forked.chat.id) || forked.chatId || forked.id;
      await loadChats();
      await openChat(newId);
    } catch (err) {
      el("chatNotice").textContent = err.message;
      el("chatNotice").classList.remove("is-hidden");
    }
  };

  const renderAttachedPills = () => {
    const box = el("attachedPills");
    if (attachedFiles.length === 0) {
      box.classList.add("is-hidden");
      box.innerHTML = "";
      return;
    }
    box.classList.remove("is-hidden");
    box.innerHTML = attachedFiles
      .map((p) => `<span class="attach-pill">@${escapeHtml(p)} <button type="button" data-rm="${escapeHtml(p)}">&times;</button></span>`)
      .join("");
    box.querySelectorAll("button").forEach((b) => {
      b.onclick = () => {
        const target = b.getAttribute("data-rm");
        attachedFiles = attachedFiles.filter((f) => f !== target);
        renderAttachedPills();
      };
    });
  };

  const handleComposerInput = () => {
    const input = el("chatInput");
    const val = input.value;
    const pos = input.selectionStart || val.length;
    const before = val.slice(0, pos);

    const slashMatch = /(^|\s)\/([a-z0-9_-]*)$/i.exec(before);
    const slashMenu = el("slashMenu");
    if (slashMatch && (context.commands || []).length > 0) {
      const q = (slashMatch[2] || "").toLowerCase();
      const hits = context.commands.filter((c) => c.name.includes(q));
      if (hits.length > 0) {
        slashActive = true;
        slashMenu.innerHTML = hits
          .map((c) => `<button type="button" class="popup-item" data-cmd="/${escapeHtml(c.name)}"><span>/${escapeHtml(c.name)}</span><span class="popup-item__desc">${escapeHtml(c.description)}</span></button>`)
          .join("");
        slashMenu.classList.remove("is-hidden");
        slashMenu.querySelectorAll(".popup-item").forEach((btn) => {
          btn.onclick = () => {
            const cmd = btn.getAttribute("data-cmd") || "";
            const start = pos - (slashMatch[2] || "").length - 1;
            input.value = val.slice(0, start) + cmd + " " + val.slice(pos);
            slashMenu.classList.add("is-hidden");
            slashActive = false;
            input.focus();
          };
        });
      } else {
        slashMenu.classList.add("is-hidden");
        slashActive = false;
      }
    } else {
      slashMenu.classList.add("is-hidden");
      slashActive = false;
    }

    const atMatch = /@([^\s@]*)$/.exec(before);
    const atMenu = el("atMenu");
    if (atMatch && !slashActive) {
      const q = (atMatch[1] || "").toLowerCase();
      const hits = files.filter((f) => f.path.toLowerCase().includes(q)).slice(0, 12);
      if (hits.length > 0) {
        atRange = [pos - (atMatch[1] || "").length - 1, pos];
        atMenu.innerHTML = hits
          .map((f) => `<button type="button" class="popup-item" data-path="${escapeHtml(f.path)}"><span class="mono-pill">${escapeHtml(f.path)}</span></button>`)
          .join("");
        atMenu.classList.remove("is-hidden");
        atMenu.querySelectorAll(".popup-item").forEach((btn) => {
          btn.onclick = () => {
            const p = btn.getAttribute("data-path");
            if (p && !attachedFiles.includes(p)) {
              attachedFiles.push(p);
              renderAttachedPills();
            }
            if (atRange) {
              input.value = val.slice(0, atRange[0]) + val.slice(atRange[1]);
              atRange = null;
            }
            atMenu.classList.add("is-hidden");
            input.focus();
          };
        });
      } else {
        atMenu.classList.add("is-hidden");
      }
    } else {
      atMenu.classList.add("is-hidden");
    }
  };

  const loadDashboard = async () => {
    const p = context.dashboardPath;
    const frame = el("dashboardFrame");
    const empty = el("dashboardEmpty");
    el("dashboardPathBadge").textContent = p || "none detected";
    if (!p) {
      frame.classList.add("is-hidden");
      empty.classList.remove("is-hidden");
      return;
    }
    try {
      const data = await api("GET", `/content?path=${encodeURIComponent(p)}`);
      frame.srcdoc = data.content;
      frame.classList.remove("is-hidden");
      empty.classList.add("is-hidden");
    } catch {
      frame.classList.add("is-hidden");
      empty.classList.remove("is-hidden");
    }
  };

  const applyRunnerStatus = (st) => {
    const pill = el("runnerPill");
    pill.classList.remove("pill--online", "pill--running", "pill--offline");
    if (st && st.online && st.activeJobId) {
      pill.classList.add("pill--running");
      el("runnerText").textContent = "runner busy";
    } else if (st && st.online) {
      pill.classList.add("pill--online");
      el("runnerText").textContent = "runner online";
    } else {
      pill.classList.add("pill--offline");
      el("runnerText").textContent = "runner off";
    }
  };

  const loadRunnerStatus = async () => {
    try {
      const st = await api("GET", "/runner/status");
      applyRunnerStatus(st);
    } catch {
      applyRunnerStatus({ online: false, activeJobId: null });
    }
  };

  const exportZip = async () => {
    try {
      const res = await fetch(`/v1/${encodeURIComponent(workspace)}/export`, { headers: authHeaders() });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${workspace}.zip`;
      a.click();
      URL.revokeObjectURL(url);
      setStatus("exported zip");
    } catch (err) {
      setStatus(`export failed: ${err.message}`);
    }
  };

  const importZip = async (file) => {
    if (!file) return;
    const box = el("zipResult");
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("holder", userName);
      const res = await fetch(`/v1/${encodeURIComponent(workspace)}/import`, {
        method: "POST",
        headers: authHeaders(),
        body: form,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      box.textContent = `Imported ${data.imported} files into ${workspace}`;
      box.classList.remove("is-hidden");
      await loadFiles();
      await loadContext();
      setStatus(`imported ${data.imported} files`);
    } catch (err) {
      box.textContent = `Import failed: ${err.message}`;
      box.classList.remove("is-hidden");
      setStatus(`import failed: ${err.message}`);
    }
  };

  const cloneWorkspace = async () => {
    const target = el("cloneTargetInput").value.trim();
    const box = el("cloneResult");
    if (!target) return;
    try {
      const res = await api("POST", "/clone", { target, holder: userName });
      box.textContent = `Cloned ${res.cloned} files → ${res.target}`;
      box.classList.remove("is-hidden");
      setStatus(`cloned to ${res.target}`);
    } catch (err) {
      box.textContent = `Clone failed: ${err.message}`;
      box.classList.remove("is-hidden");
    }
  };

  const loadMembers = async () => {
    const box = el("membersList");
    try {
      const data = await api("GET", "/members");
      const list = data.members || [];
      if (list.length === 0) {
        box.innerHTML = '<div class="muted">No scoped invites yet. Using workspace bearer token.</div>';
        return;
      }
      box.innerHTML = "";
      for (const m of list) {
        const row = document.createElement("div");
        row.className = "member-row";
        row.innerHTML = `
          <div class="member-row__info">
            <span class="avatar avatar--sm">${escapeHtml((m.name[0] || "U").toUpperCase())}</span>
            <span>${escapeHtml(m.name)}</span>
            <span class="chip">${escapeHtml(m.role)}</span>
            ${m.expired ? '<span class="chip chip--amber">expired</span>' : ""}
          </div>
          <button type="button" class="btn btn--danger btn--sm">Revoke</button>
        `;
        row.querySelector("button").onclick = async () => {
          try {
            await api("DELETE", "/member", { id: m.id });
            await loadMembers();
          } catch (err) {
            setStatus(err.message);
          }
        };
        box.appendChild(row);
      }
    } catch (err) {
      box.innerHTML = `<div class="muted">${escapeHtml(err.message)}</div>`;
    }
  };

  const createInvite = async () => {
    const name = el("inviteNameInput").value.trim();
    const role = el("inviteRoleSelect").value;
    const ttlRaw = Number(el("inviteTtlSelect").value);
    const box = el("inviteResult");
    if (!name) return;
    try {
      const payload = { name, role };
      if (ttlRaw > 0) payload.ttlMs = ttlRaw;
      const res = await api("POST", "/invite", payload);
      const link = `${location.origin}/?ws=${encodeURIComponent(workspace)}&name=${encodeURIComponent(name)}&token=${encodeURIComponent(res.token)}`;
      box.textContent = link;
      box.classList.remove("is-hidden");
      el("inviteNameInput").value = "";
      await loadMembers();
    } catch (err) {
      box.textContent = `Invite failed: ${err.message}`;
      box.classList.remove("is-hidden");
    }
  };

  const loadLinks = async () => {
    const box = el("linksList");
    try {
      const data = await api("GET", "/links");
      const list = Array.isArray(data.links) ? data.links : [];
      if (list.length === 0) {
        box.innerHTML = '<div class="muted">No linked workspaces yet.</div>';
        return;
      }
      box.innerHTML = "";
      for (const link of list) {
        const row = document.createElement("div");
        row.className = "member-row";
        row.innerHTML = `
          <div class="member-row__info">
            <span class="mono-pill">_linked/${escapeHtml(link.alias)}</span>
            <span class="chip">${escapeHtml(link.target)}</span>
            <span class="chip chip--mint">read-only</span>
          </div>
          <button type="button" class="btn btn--danger btn--sm">Remove</button>
        `;
        row.querySelector("button").onclick = async () => {
          try {
            await api("DELETE", "/link", { target: link.target });
            await loadLinks();
          } catch (err) {
            el("linkResult").textContent = `Remove failed: ${err.message}`;
            el("linkResult").classList.remove("is-hidden");
            setStatus(err.message);
          }
        };
        box.appendChild(row);
      }
    } catch (err) {
      box.innerHTML = `<div class="muted">${escapeHtml(err.message)}</div>`;
    }
  };

  const addLink = async () => {
    const target = el("linkTargetInput").value.trim();
    const alias = el("linkAliasInput").value.trim();
    const box = el("linkResult");
    if (!target) return;
    try {
      const payload = alias ? { target, alias } : { target };
      const res = await api("POST", "/link", payload);
      const linked = res.link || { alias: alias || target, target };
      box.textContent = `Linked ${linked.target} at _linked/${linked.alias}/ (read-only)`;
      box.classList.remove("is-hidden");
      el("linkTargetInput").value = "";
      el("linkAliasInput").value = "";
      await loadLinks();
    } catch (err) {
      box.textContent = `Link failed: ${err.message}`;
      box.classList.remove("is-hidden");
    }
  };

  const connectPresence = () => {
    if (wsPresence) {
      try { wsPresence.close(); } catch {}
    }
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const token = localStorage.getItem(TOKEN_KEY);
    const tq = token ? `&token=${encodeURIComponent(token)}` : "";
    const url = `${proto}//${location.host}/v1/${encodeURIComponent(workspace)}/presence?name=${encodeURIComponent(userName)}${tq}`;
    wsPresence = new WebSocket(url);
    wsPresence.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === "roster") {
          rosterMembers = msg.members || [];
          renderRoster();
        } else if (msg.type === "chat_event") {
          const evType = msg.event;
          const meta = msg.meta || {};
          if (evType === "chunk") {
            if (activeChatId && msg.chatId === activeChatId) {
              const jobId = meta.jobId || null;
              if (!streamState || streamState.chatId !== msg.chatId || (jobId && streamState.jobId !== jobId)) {
                streamState = { chatId: msg.chatId, jobId, text: "", toolEvents: [] };
              }
              if (typeof meta.text === "string" && meta.text.length > 0) {
                streamState.text += meta.text;
              }
              if (Array.isArray(meta.toolEvents) && meta.toolEvents.length > 0) {
                streamState.toolEvents.push(...meta.toolEvents);
              }
              const stChip = el("activeChatStatus");
              stChip.textContent = "running";
              stChip.classList.remove("is-hidden");
              renderStreamingMessage();
            }
          } else if (evType === "updated" || evType === "done" || evType === "error") {
            if (
              streamState &&
              streamState.chatId === msg.chatId &&
              (evType === "done" || evType === "error" || (evType === "updated" && meta.status && meta.status !== "running"))
            ) {
              streamState = null;
            }
            loadChats();
            loadRunnerStatus();
            if (evType === "done") loadFiles();
            if (activeChatId && (!msg.chatId || msg.chatId === activeChatId)) {
              if (evType === "error" && meta.error) {
                el("chatNotice").textContent = String(meta.error);
                el("chatNotice").classList.remove("is-hidden");
              } else if (evType === "done") {
                el("chatNotice").classList.add("is-hidden");
              }
              loadActiveChat(activeChatId);
            }
          }
        } else if (msg.type === "runner_status") {
          applyRunnerStatus(msg);
        }
      } catch {}
    };
    wsPresence.onclose = () => setTimeout(connectPresence, 4000);
  };

  const sendFocus = (focus) => {
    if (wsPresence && wsPresence.readyState === WebSocket.OPEN) {
      wsPresence.send(JSON.stringify({ focus }));
    }
  };

  const renderRoster = () => {
    el("rosterCount").textContent = String(rosterMembers.length);
    const box = el("roster");
    box.innerHTML = "";
    for (const m of rosterMembers) {
      const row = document.createElement("div");
      row.className = "roster-row";
      row.innerHTML = `<span class="avatar avatar--sm">${escapeHtml((m.name[0] || "U").toUpperCase())}</span><span>${escapeHtml(m.name)}</span>${m.focus ? `<span class="roster-row__focus">${escapeHtml(m.focus)}</span>` : ""}`;
      box.appendChild(row);
    }
  };

  const switchWorkspace = async (next) => {
    const clean = next.trim();
    if (!clean) return;
    workspace = clean;
    localStorage.setItem("leasebox_ws", workspace);
    currentPath = null;
    currentEtag = null;
    activeChatId = null;
    activeChat = null;
    streamState = null;
    el("linkResult").classList.add("is-hidden");
    el("inviteResult").classList.add("is-hidden");
    el("cloneResult").classList.add("is-hidden");
    el("zipResult").classList.add("is-hidden");
    setUserHeader();
    connectPresence();
    const tasks = [loadFiles(), loadContext(), loadChats(), loadRunnerStatus()];
    if (!el("shareView").classList.contains("is-hidden")) {
      tasks.push(loadMembers(), loadLinks());
    }
    await Promise.all(tasks);
    renderChatMessages();
  };

  el("tabChat").onclick = () => switchTab("chat");
  el("tabEditor").onclick = () => switchTab("editor");
  el("tabDashboard").onclick = () => switchTab("dashboard");
  el("tabShare").onclick = () => switchTab("share");

  el("wsGoBtn").onclick = () => switchWorkspace(el("wsInput").value);
  el("wsInput").onkeydown = (e) => { if (e.key === "Enter") switchWorkspace(el("wsInput").value); };

  el("userBadgeBtn").onclick = () => {
    const next = prompt("Display name", userName);
    if (next && next.trim()) {
      userName = next.trim();
      localStorage.setItem("leasebox_name", userName);
      setUserHeader();
      connectPresence();
    }
  };

  el("newFileBtn").onclick = () => {
    el("newFileBar").classList.toggle("is-hidden");
    el("newFilePath").focus();
  };
  el("newFileCreateBtn").onclick = createNewFile;
  el("newFilePath").onkeydown = (e) => { if (e.key === "Enter") createNewFile(); };

  el("newChatBtn").onclick = startNewChat;
  el("sendTurnBtn").onclick = sendTurn;
  el("forkChatBtn").onclick = forkActiveChat;
  el("chatInput").oninput = handleComposerInput;
  el("chatInput").onkeydown = (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendTurn();
    }
  };

  el("subPreview").onclick = () => setSubMode("preview");
  el("subEdit").onclick = () => setSubMode("edit");
  el("save").onclick = saveFile;
  el("delete").onclick = () => { if (currentPath) el("deleteConfirm").classList.remove("is-hidden"); };
  el("deleteNo").onclick = () => el("deleteConfirm").classList.add("is-hidden");
  el("deleteYes").onclick = deleteFile;

  el("dashboardReloadBtn").onclick = loadDashboard;
  el("zipExportBtn").onclick = exportZip;
  el("shareZipExport").onclick = exportZip;
  el("zipImportInput").onchange = (e) => importZip(e.target.files[0]);
  el("shareZipImport").onchange = (e) => importZip(e.target.files[0]);
  el("cloneBtn").onclick = cloneWorkspace;
  el("inviteCreateBtn").onclick = createInvite;
  el("linkAddBtn").onclick = addLink;
  el("linkTargetInput").onkeydown = (e) => { if (e.key === "Enter") addLink(); };
  el("linkAliasInput").onkeydown = (e) => { if (e.key === "Enter") addLink(); };

  setUserHeader();
  switchWorkspace(workspace);
})();
