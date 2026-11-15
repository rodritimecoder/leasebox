export const PRESENCE_PAGE: string = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>leasebox presence</title>
<style>
:root {
  --ink-950: #0a0b10;
  --ink-900: #0e1118;
  --ink-800: #12131c;
  --ink-700: #181a26;
  --ink-600: #222433;
  --ink-500: #2b2e40;
  --rule:    #3a3b48;

  --paper:       #fef2da;
  --paper-2:     #f3e4c3;
  --spawn-flash: #f2f3f8;

  --text:      #e5e4eb;
  --text-2:    #b4b4c0;
  --dim:       #8c8c98;
  --on-accent: #12131c;

  --coral:    #e17c51;
  --coral-hi: #f39f7e;
  --blue:     #62a5ea;
  --pink:     #dd6b95;
  --mint:     #6fcbbf;
  --yellow:   #f2c94c;
  --violet:   #7848f6;
  --red:      #ee3d19;
  --sol-face: #fbdab2;

  --dot-pink:   #fb4274;
  --dot-yellow: #f6d354;
  --dot-mint:   #6fcbbf;
  --ground:     #7dabf3;
  --ground-dot: #5468b8;

  --font-mono: "FantasqueSansM Nerd Font Mono", "Fantasque Sans Mono",
               ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace;
  --font-display: var(--font-mono);

  --fs-2xs: 10px;
  --fs-xs:  12px;
  --fs-sm:  14px;
  --fs-md:  16px;
  --fs-lg:  18px;
  --fs-xl:  22px;
  --fs-2xl: 28px;
  --fs-3xl: 36px;

  --lh-tight: 1.15;
  --lh: 1.45;
  --track-label: 0.12em;

  --s-1: 2px;
  --s-2: 4px;
  --s-3: 6px;
  --s-4: 8px;
  --s-5: 12px;
  --s-6: 16px;
  --s-7: 24px;
  --s-8: 32px;
  --s-9: 48px;
  --s-10: 64px;

  --r-0: 0px;
  --r-1: 2px;
  --b-1: 1px;
  --b-2: 2px;
  --b-3: 3px;

  --shadow-card: 8px 8px 0 var(--ink-950);
  --shadow-hard: 4px 4px 0 var(--ink-950);

  --snap: 33ms;
  --hold-min: 100ms;
  --hold-typical: 363ms;
  --hold-max: 726ms;
  --step-action: 84ms;
  --step-flash: 90ms;
  --spawn-total: 759ms;
  --scroll: 1200ms;

  --sprite-scale: 6px;
  --sprite-w: 22;
  --sprite-h: 18;
}

* { box-sizing: border-box; margin: 0; padding: 0; }

html, body {
  background: var(--ink-900);
  color: var(--text);
  font-family: var(--font-mono);
  font-size: var(--fs-sm);
  line-height: var(--lh);
  max-width: 100%;
  overflow-x: hidden;
  -webkit-font-smoothing: antialiased;
}

::selection { background: var(--yellow); color: var(--on-accent); }

.app-shell {
  display: flex;
  flex-direction: column;
  min-height: 100vh;
  max-width: 100%;
  background: var(--ink-900);
  padding: var(--s-3);
  gap: var(--s-3);
}

@media (min-width: 900px) and (min-height: 520px) {
  .app-shell {
    height: 100vh;
    overflow: hidden;
  }
}

.console {
  background: var(--ink-800);
  border: var(--b-2) solid var(--ink-950);
  box-shadow: var(--shadow-hard);
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  min-width: 0;
}

/* ── top paper titlebar + connection bar ──────────────────────────── */
.paper-bar {
  background: var(--paper);
  border-bottom: var(--b-2) solid var(--ink-950);
  color: var(--ink-950);
  padding: var(--s-3) var(--s-4);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--s-3);
  flex-wrap: wrap;
}

.brand-group {
  display: flex;
  align-items: center;
  gap: var(--s-3);
  min-width: 0;
  flex-wrap: wrap;
}

.win__dots {
  display: flex;
  align-items: center;
  gap: var(--s-3);
  flex: none;
}

.win__dot {
  width: 11px;
  height: 11px;
  border: var(--b-2) solid var(--ink-950);
  background: var(--dim);
  display: block;
  flex: none;
}

.win__dot--pink   { background: var(--dot-pink); }
.win__dot--yellow { background: var(--dot-yellow); }
.win__dot--mint   { background: var(--dot-mint); }

.brand-title {
  color: var(--ink-950);
  font-size: var(--fs-sm);
  font-weight: 700;
  white-space: nowrap;
}

.topbar-meta {
  display: flex;
  align-items: center;
  gap: var(--s-2);
  flex-wrap: wrap;
  min-width: 0;
}

.conn-bar {
  background: var(--ink-700);
  border-bottom: var(--b-1) solid var(--rule);
  padding: var(--s-3) var(--s-4);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--s-3);
  flex-wrap: wrap;
}

.conn-fields {
  display: flex;
  align-items: center;
  gap: var(--s-2);
  flex-wrap: wrap;
  min-width: 0;
  flex: 1 1 auto;
}

.conn-actions {
  display: flex;
  align-items: center;
  gap: var(--s-2);
  flex-wrap: wrap;
  min-width: 0;
}

.field-wrap {
  display: inline-flex;
  align-items: center;
  gap: var(--s-1);
  min-width: 0;
  max-width: 100%;
}

.field-lbl {
  color: var(--dim);
  font-size: var(--fs-2xs);
  letter-spacing: var(--track-label);
  text-transform: uppercase;
  white-space: nowrap;
}

input, textarea, select {
  background: var(--ink-900);
  color: var(--text);
  border: var(--b-1) solid var(--rule);
  border-radius: var(--r-0);
  font-family: var(--font-mono);
  font-size: var(--fs-xs);
  padding: var(--s-2) var(--s-3);
  min-width: 0;
  max-width: 100%;
  transition: none;
}

input::placeholder, textarea::placeholder {
  color: var(--dim);
  opacity: 1;
}

input:focus, textarea:focus, select:focus {
  outline: var(--b-1) solid var(--yellow);
  outline-offset: 0px;
  border-color: var(--yellow);
}

.inp-sm { width: 96px; }
.inp-md { width: 128px; }

/* ── glitch-console controls & chips ──────────────────────────────── */
.ctl {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--s-2);
  font-family: var(--font-mono);
  font-size: var(--fs-xs);
  font-weight: 700;
  letter-spacing: 0.04em;
  color: var(--text);
  background: var(--ink-800);
  border: var(--b-1) solid var(--rule);
  border-radius: var(--r-0);
  padding: var(--s-2) var(--s-3);
  cursor: pointer;
  white-space: nowrap;
  max-width: 100%;
  transition: none;
}

.ctl:hover {
  color: var(--yellow);
  border-color: var(--coral);
}

.ctl:active {
  transform: translateY(1px);
  color: var(--coral-hi);
}

.ctl:focus-visible {
  outline: var(--b-1) solid var(--yellow);
  outline-offset: 1px;
}

.ctl--primary {
  background: var(--ink-900);
  color: var(--mint);
  border-color: var(--mint);
}

.ctl--primary:hover {
  background: var(--mint);
  color: var(--on-accent);
}

.ctl--coral {
  background: var(--ink-800);
  color: var(--coral);
  border-color: var(--coral);
}

.ctl--coral:hover {
  background: var(--coral);
  color: var(--on-accent);
}

.ctl--paper-dark {
  background: var(--ink-800);
  color: var(--paper);
  border: var(--b-2) solid var(--ink-950);
}

.ctl--paper-dark:hover {
  color: var(--yellow);
  border-color: var(--ink-950);
}

.ctl--danger {
  color: var(--pink);
  border-color: var(--pink);
}

.ctl--danger:hover {
  background: var(--pink);
  color: var(--on-accent);
}

.ctl--active {
  background: var(--yellow);
  color: var(--on-accent);
  border-color: var(--ink-950);
}

.ctl--active:hover {
  color: var(--on-accent);
  border-color: var(--ink-950);
}

.ctl[disabled] {
  color: var(--dim);
  background: var(--ink-700);
  border-color: var(--ink-500);
  cursor: not-allowed;
}

.chip {
  background: var(--ink-800);
  color: var(--text);
  border: var(--b-1) solid var(--rule);
  border-radius: var(--r-0);
  font-size: var(--fs-2xs);
  font-weight: 700;
  padding: var(--s-1) var(--s-3);
  white-space: nowrap;
  display: inline-flex;
  align-items: center;
  gap: var(--s-2);
  max-width: 100%;
}

.chip--coral  { background: var(--ink-800); color: var(--coral); border-color: var(--ink-950); }
.chip--mint   { background: var(--ink-800); color: var(--mint); border-color: var(--mint); }
.chip--yellow { background: var(--ink-800); color: var(--yellow); border-color: var(--yellow); }
.chip--pink   { background: var(--ink-800); color: var(--pink); border-color: var(--pink); }
.chip--red    { background: var(--ink-800); color: var(--red); border-color: var(--red); }
.chip--dim    { background: var(--ink-800); color: var(--text-2); border-color: var(--rule); }
.chip--on-paper { background: var(--ink-800); color: var(--paper); border: var(--b-2) solid var(--ink-950); }

.pill-dot {
  width: 8px;
  height: 8px;
  display: inline-block;
  background: var(--dim);
  flex: none;
}

.pill-dot--online {
  background: var(--mint);
}

.pill-dot--running {
  background: var(--coral);
  animation: step-pulse 660ms steps(2, start) infinite;
}

@keyframes step-pulse {
  0%, 49% { opacity: 1; }
  50%, 100% { opacity: 0.35; }
}

.meter-inline {
  display: inline-flex;
  align-items: center;
  gap: var(--s-2);
  background: var(--ink-800);
  color: var(--text-2);
  border: var(--b-2) solid var(--ink-950);
  padding: var(--s-1) var(--s-3);
  font-size: var(--fs-2xs);
  cursor: pointer;
}

.bar { display: inline-flex; gap: 2px; height: 10px; align-items: center; }
.bar__cell { background: var(--ink-600); width: 6px; height: 10px; display: block; }
.bar__cell--on   { background: var(--violet); }
.bar__cell--mint { background: var(--mint); }
.bar__cell--warn { background: var(--yellow); }

/* ── main workspace split ─────────────────────────────────────────── */
.workspace {
  display: grid;
  grid-template-columns: 268px 1fr;
  flex: 1;
  min-height: 0;
  min-width: 0;
  position: relative;
}

.sidebar {
  background: var(--ink-800);
  border-right: var(--b-2) solid var(--ink-950);
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  overflow-y: auto;
}

.sidebar__mobile-head {
  display: none;
  align-items: center;
  justify-content: space-between;
  padding: var(--s-3) var(--s-4);
  background: var(--ink-700);
  border-bottom: var(--b-1) solid var(--rule);
}

.drawer-toggle {
  display: none;
}

@media (max-width: 899px) {
  .workspace {
    grid-template-columns: 1fr;
  }
  .drawer-toggle {
    display: inline-flex;
  }
  .sidebar {
    display: none;
    border-right: none;
    border-bottom: var(--b-2) solid var(--ink-950);
    max-height: 60vh;
  }
  .sidebar.is-open {
    display: flex;
  }
  .sidebar__mobile-head {
    display: flex;
  }
}

.side-sec {
  border-bottom: var(--b-1) solid var(--rule);
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.side-sec__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--s-2);
  padding: var(--s-3) var(--s-4);
  background: var(--ink-700);
  border-bottom: var(--b-1) solid var(--ink-500);
  flex-wrap: wrap;
}

.side-sec__title {
  background: transparent;
  border: 0;
  color: var(--text);
  font-family: var(--font-mono);
  font-size: var(--fs-2xs);
  font-weight: 700;
  letter-spacing: var(--track-label);
  text-transform: uppercase;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: var(--s-2);
  padding: var(--s-1) 0;
}

.side-sec__title:hover { color: var(--yellow); }

.side-sec__body {
  padding: var(--s-3);
  display: flex;
  flex-direction: column;
  gap: var(--s-2);
  min-width: 0;
}

.side-sec.is-collapsed .side-sec__body {
  display: none;
}

.row {
  display: flex;
  gap: var(--s-2);
  flex-wrap: wrap;
  align-items: center;
}

.inline-prompt {
  display: flex;
  flex-direction: column;
  gap: var(--s-2);
  padding: var(--s-2);
  background: var(--ink-900);
  border: var(--b-1) solid var(--yellow);
}

.tree-list {
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: var(--s-1);
  min-width: 0;
}

.tree-dir-btn {
  width: 100%;
  text-align: left;
  background: transparent;
  border: 0;
  color: var(--text-2);
  font-family: var(--font-mono);
  font-size: var(--fs-xs);
  font-weight: 700;
  padding: var(--s-1) var(--s-2);
  cursor: pointer;
  display: flex;
  align-items: center;
  gap: var(--s-2);
  min-width: 0;
}

.tree-dir-btn:hover { color: var(--yellow); background: var(--ink-700); }

.tree-file-btn {
  width: 100%;
  text-align: left;
  background: transparent;
  border: var(--b-1) solid transparent;
  color: var(--text);
  font-family: var(--font-mono);
  font-size: var(--fs-xs);
  padding: var(--s-1) var(--s-2);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--s-2);
  min-width: 0;
}

.tree-file-btn:hover {
  background: var(--ink-700);
  color: var(--mint);
}

.tree-file-btn.is-active {
  background: var(--ink-700);
  border-color: var(--mint);
  color: var(--mint);
}

.tree-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

.tree-meta {
  display: inline-flex;
  align-items: center;
  gap: var(--s-1);
  flex: none;
  font-size: var(--fs-2xs);
  color: var(--dim);
}

.lease-tag {
  background: var(--ink-900);
  color: var(--yellow);
  border: var(--b-1) solid var(--yellow);
  padding: 0 var(--s-1);
  font-size: var(--fs-2xs);
}

.roster-list {
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: var(--s-1);
}

.roster-item {
  font-size: var(--fs-xs);
  color: var(--text-2);
  padding: var(--s-1) var(--s-2);
  background: var(--ink-900);
  border-left: var(--b-2) solid var(--mint);
  overflow-wrap: anywhere;
}

/* ── main pane ────────────────────────────────────────────────────── */
.main-pane {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  background: var(--ink-800);
}

.mode-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--s-3);
  padding: var(--s-3) var(--s-4);
  background: var(--ink-700);
  border-bottom: var(--b-1) solid var(--rule);
  flex-wrap: wrap;
}

.mode-tabs {
  display: flex;
  align-items: center;
  gap: var(--s-2);
  flex-wrap: wrap;
}

.status-line {
  font-size: var(--fs-xs);
  color: var(--dim);
  overflow-wrap: anywhere;
}

.status-line--err { color: var(--pink); }
.status-line--ok  { color: var(--mint); }

.view-pane {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  min-width: 0;
}

.is-hidden { display: none !important; }

/* ── chat mode ────────────────────────────────────────────────────── */
.chat-layout {
  display: grid;
  grid-template-columns: 240px 1fr;
  flex: 1;
  min-height: 0;
  min-width: 0;
}

@media (max-width: 1080px) {
  .chat-layout {
    grid-template-columns: 1fr;
  }
}

.chat-list-rail {
  border-right: var(--b-1) solid var(--rule);
  background: var(--ink-900);
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  overflow-y: auto;
}

@media (max-width: 1080px) {
  .chat-list-rail {
    border-right: none;
    border-bottom: var(--b-1) solid var(--rule);
    max-height: 168px;
  }
}

.chat-list-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: var(--s-3) var(--s-4);
  border-bottom: var(--b-1) solid var(--rule);
  font-size: var(--fs-2xs);
  letter-spacing: var(--track-label);
  text-transform: uppercase;
  color: var(--dim);
}

.chat-cards {
  display: flex;
  flex-direction: column;
  padding: var(--s-2);
  gap: var(--s-2);
}

.chat-item {
  width: 100%;
  text-align: left;
  background: var(--ink-800);
  border: var(--b-1) solid var(--rule);
  color: var(--text);
  font-family: var(--font-mono);
  padding: var(--s-3);
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: var(--s-1);
  min-width: 0;
}

.chat-item:hover {
  border-color: var(--coral);
}

.chat-item.is-active {
  border-color: var(--yellow);
  background: var(--ink-700);
}

.chat-item__title {
  font-size: var(--fs-xs);
  font-weight: 700;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chat-item__meta {
  display: flex;
  align-items: center;
  gap: var(--s-2);
  flex-wrap: wrap;
  font-size: var(--fs-2xs);
  color: var(--dim);
}

.chat-thread {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  min-width: 0;
}

.chat-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--s-3);
  padding: var(--s-3) var(--s-5);
  border-bottom: var(--b-1) solid var(--rule);
  background: var(--ink-800);
  flex-wrap: wrap;
}

.chat-header__info {
  display: flex;
  align-items: center;
  gap: var(--s-3);
  flex-wrap: wrap;
  min-width: 0;
}

.chat-header__title {
  font-size: var(--fs-md);
  font-weight: 700;
  color: var(--text);
  overflow-wrap: anywhere;
}

.chat-messages {
  flex: 1;
  overflow-y: auto;
  padding: var(--s-5);
  display: flex;
  flex-direction: column;
  gap: var(--s-4);
  min-height: 160px;
}

.starter-box {
  border: var(--b-1) solid var(--rule);
  background: var(--ink-900);
  padding: var(--s-5);
  display: flex;
  flex-direction: column;
  gap: var(--s-4);
  max-width: 720px;
}

.starter-chips {
  display: flex;
  flex-wrap: wrap;
  gap: var(--s-3);
}

.starter-chip {
  background: var(--ink-700);
  color: var(--yellow);
  border: var(--b-1) solid var(--yellow);
  font-family: var(--font-mono);
  font-size: var(--fs-xs);
  font-weight: 700;
  padding: var(--s-2) var(--s-4);
  cursor: pointer;
  text-align: left;
}

.starter-chip:hover {
  background: var(--yellow);
  color: var(--on-accent);
}

.turn-card {
  border: var(--b-1) solid var(--rule);
  background: var(--ink-900);
  padding: var(--s-4);
  display: flex;
  flex-direction: column;
  gap: var(--s-2);
  max-width: 820px;
  min-width: 0;
}

.turn-card--user {
  border-left: var(--b-3) solid var(--yellow);
}

.turn-card--assistant {
  border-left: var(--b-3) solid var(--coral);
  background: var(--ink-800);
}

.turn-head {
  display: flex;
  align-items: center;
  gap: var(--s-3);
  flex-wrap: wrap;
  font-size: var(--fs-xs);
}

.turn-role--user { color: var(--yellow); font-weight: 700; }
.turn-role--assistant { color: var(--coral); font-weight: 700; }
.turn-author { color: var(--text-2); }
.turn-time { color: var(--dim); font-size: var(--fs-2xs); margin-left: auto; }

.turn-pills {
  display: flex;
  flex-wrap: wrap;
  gap: var(--s-2);
}

.file-pill {
  background: var(--ink-700);
  color: var(--mint);
  border: var(--b-1) solid var(--mint);
  font-size: var(--fs-2xs);
  padding: var(--s-1) var(--s-2);
  display: inline-flex;
  align-items: center;
  gap: var(--s-2);
}

.tool-badge {
  background: var(--ink-700);
  color: var(--blue);
  border: var(--b-1) solid var(--blue);
  font-size: var(--fs-2xs);
  padding: var(--s-1) var(--s-2);
  display: inline-flex;
  align-items: center;
  gap: var(--s-1);
}

.turn-body {
  color: var(--text);
  font-size: var(--fs-sm);
  overflow-wrap: anywhere;
}

/* ── markdown formatting ──────────────────────────────────────────── */
.md h1, .md h2, .md h3 {
  color: var(--paper);
  margin: var(--s-3) 0 var(--s-2);
  line-height: var(--lh-tight);
}
.md h1 { font-size: var(--fs-lg); }
.md h2 { font-size: var(--fs-md); }
.md h3 { font-size: var(--fs-sm); color: var(--coral); }
.md p { margin: var(--s-2) 0; }
.md ul, .md ol { margin: var(--s-2) 0 var(--s-2) var(--s-6); }
.md li { margin: var(--s-1) 0; }
.md blockquote {
  border-left: var(--b-2) solid var(--yellow);
  padding-left: var(--s-4);
  color: var(--text-2);
  margin: var(--s-2) 0;
}
.md code {
  background: var(--ink-700);
  color: var(--mint);
  padding: 1px var(--s-2);
  font-size: var(--fs-xs);
}
.md pre {
  background: var(--ink-950);
  border: var(--b-1) solid var(--rule);
  padding: var(--s-3);
  overflow-x: auto;
  margin: var(--s-2) 0;
}
.md pre code {
  background: transparent;
  padding: 0;
  color: var(--text);
}
.md a {
  color: var(--yellow);
  text-decoration: underline;
}
.md hr {
  border: 0;
  border-top: var(--b-1) solid var(--rule);
  margin: var(--s-3) 0;
}

/* ── composer ─────────────────────────────────────────────────────── */
.composer-wrap {
  border-top: var(--b-2) solid var(--ink-950);
  background: var(--ink-700);
  padding: var(--s-3) var(--s-5) var(--s-4);
  position: relative;
  display: flex;
  flex-direction: column;
  gap: var(--s-2);
}

.at-menu {
  position: absolute;
  left: var(--s-5);
  right: var(--s-5);
  bottom: 100%;
  background: var(--ink-900);
  border: var(--b-2) solid var(--yellow);
  box-shadow: var(--shadow-hard);
  max-height: 200px;
  overflow-y: auto;
  z-index: 30;
  display: flex;
  flex-direction: column;
}

.at-option {
  width: 100%;
  text-align: left;
  background: transparent;
  border: 0;
  border-bottom: var(--b-1) solid var(--ink-600);
  color: var(--text);
  font-family: var(--font-mono);
  font-size: var(--fs-xs);
  padding: var(--s-2) var(--s-3);
  cursor: pointer;
}

.at-option:hover, .at-option.is-sel {
  background: var(--ink-700);
  color: var(--mint);
}

.composer-box {
  display: flex;
  gap: var(--s-3);
  align-items: flex-end;
}

.composer-input {
  flex: 1;
  min-height: 54px;
  max-height: 160px;
  resize: vertical;
  font-size: var(--fs-sm);
}

.composer-opts {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--s-2);
  flex-wrap: wrap;
}

.pill-x {
  background: transparent;
  border: 0;
  color: var(--pink);
  font-family: var(--font-mono);
  font-size: var(--fs-2xs);
  font-weight: 700;
  cursor: pointer;
}

/* ── preview / edit mode ──────────────────────────────────────────── */
.editor-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--s-3);
  padding: var(--s-3) var(--s-5);
  background: var(--ink-900);
  border-bottom: var(--b-1) solid var(--rule);
  flex-wrap: wrap;
}

.editor-stage {
  flex: 1;
  min-height: 240px;
  display: flex;
  flex-direction: column;
  padding: var(--s-4) var(--s-5);
  gap: var(--s-3);
  overflow: auto;
}

.raw-editor {
  width: 100%;
  flex: 1;
  min-height: 280px;
  font-size: var(--fs-sm);
  line-height: var(--lh);
  resize: vertical;
}

.preview-box {
  flex: 1;
  border: var(--b-1) solid var(--rule);
  background: var(--ink-900);
  padding: var(--s-5);
  overflow: auto;
}

.preview-frame {
  width: 100%;
  flex: 1;
  min-height: 360px;
  border: var(--b-1) solid var(--rule);
  background: var(--paper);
}

.line { color: var(--text); font-size: var(--fs-sm); line-height: var(--lh); }
.line--dim { color: var(--dim); }
.line--alert { color: var(--pink); }
.bullet--coral { color: var(--coral); margin-right: var(--s-2); }
.bullet--ok { color: var(--mint); margin-right: var(--s-2); }
.bullet--yellow { color: var(--yellow); margin-right: var(--s-2); }

.notice-bar {
  background: var(--ink-900);
  border: var(--b-1) solid var(--yellow);
  color: var(--yellow);
  padding: var(--s-2) var(--s-4);
  font-size: var(--fs-xs);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--s-2);
  flex-wrap: wrap;
}

.usage-pre {
  background: var(--ink-900);
  border: var(--b-1) solid var(--rule);
  color: var(--text-2);
  font-size: var(--fs-xs);
  padding: var(--s-3) var(--s-4);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

@media (prefers-reduced-motion: reduce) {
  * { animation: none !important; transition: none !important; }
}
</style>
</head>
<body>
<div class="app-shell">
  <div class="console">
    <header class="paper-bar">
      <div class="brand-group">
        <div class="win__dots" aria-hidden="true">
          <i class="win__dot win__dot--pink"></i>
          <i class="win__dot win__dot--yellow"></i>
          <i class="win__dot win__dot--mint"></i>
        </div>
        <span class="brand-title">leasebox presence</span>
        <span id="wsChip" class="chip chip--on-paper">ws:demo</span>
      </div>
      <div class="topbar-meta">
        <span id="runnerPill" class="chip chip--dim"><i id="runnerDot" class="pill-dot"></i><span id="runnerLabel">Runner: offline</span></span>
        <button type="button" id="chatsBadge" class="ctl ctl--paper-dark">Chats (0)</button>
        <button type="button" id="newChatBtn" class="ctl ctl--coral">+ New chat</button>
        <button type="button" id="usageBtn" class="meter-inline" title="Refresh account meter">
          <span>Meter</span>
          <span class="bar" id="meterBar" aria-hidden="true">
            <i class="bar__cell"></i><i class="bar__cell"></i><i class="bar__cell"></i><i class="bar__cell"></i><i class="bar__cell"></i>
          </span>
          <span id="meterSummary">--</span>
        </button>
      </div>
    </header>

    <div class="conn-bar">
      <div class="conn-fields">
        <label class="field-wrap"><span class="field-lbl">ws</span><input id="ws" class="inp-sm" value="demo" placeholder="workspace" aria-label="workspace"></label>
        <label class="field-wrap"><span class="field-lbl">name</span><input id="name" class="inp-sm" value="anon" placeholder="name" aria-label="name"></label>
        <label class="field-wrap"><span class="field-lbl">token</span><input id="token" class="inp-md" placeholder="token (optional)" type="password" aria-label="token"></label>
      </div>
      <div class="conn-actions">
        <button type="button" id="connect" class="ctl ctl--primary">Connect</button>
        <button type="button" id="inviteBtn" class="ctl">Add people</button>
        <button type="button" id="sidebarToggle" class="ctl drawer-toggle">Files / Online</button>
      </div>
    </div>

    <div id="usageDrawer" class="is-hidden" style="padding:var(--s-3) var(--s-4);border-bottom:var(--b-1) solid var(--rule);background:var(--ink-900);">
      <pre id="usage" class="usage-pre">Meter not loaded</pre>
    </div>

    <div class="workspace">
      <aside id="sidebar" class="sidebar" aria-label="Workspace files and online presence">
        <div class="sidebar__mobile-head">
          <span class="field-lbl">Workspace Explorer</span>
          <button type="button" id="sidebarClose" class="ctl">Close</button>
        </div>

        <section id="filesSec" class="side-sec">
          <div class="side-sec__head">
            <button type="button" id="filesCollapseBtn" class="side-sec__title" aria-expanded="true">[-] Files (<span id="fileCount">0</span>)</button>
            <div class="row">
              <button type="button" id="newfile" class="ctl">+ New file</button>
              <button type="button" id="refresh" class="ctl">Refresh</button>
            </div>
          </div>
          <div class="side-sec__body">
            <div id="newFilePrompt" class="inline-prompt is-hidden">
              <input id="newFilePath" placeholder="notes/plan.md" aria-label="New file path">
              <div class="row">
                <button type="button" id="newFileCreate" class="ctl ctl--primary">Create</button>
                <button type="button" id="newFileCancel" class="ctl">Cancel</button>
              </div>
            </div>
            <ul id="files" class="tree-list"></ul>
          </div>
        </section>

        <section id="rosterSec" class="side-sec">
          <div class="side-sec__head">
            <button type="button" id="rosterCollapseBtn" class="side-sec__title" aria-expanded="true">[-] Online (<span id="rosterCount">0</span>)</button>
          </div>
          <div class="side-sec__body">
            <ul id="roster" class="roster-list"></ul>
          </div>
        </section>
      </aside>

      <main class="main-pane">
        <div class="mode-bar">
          <div class="mode-tabs" role="tablist" aria-label="Workspace mode">
            <button type="button" id="tabChat" class="ctl ctl--active" role="tab" aria-selected="true">Chat</button>
            <button type="button" id="tabEditor" class="ctl" role="tab" aria-selected="false">Preview / Edit</button>
          </div>
          <span id="status" class="status-line" role="status">ready</span>
        </div>

        <section id="chatView" class="view-pane" aria-label="Workspace chat">
          <div class="chat-layout">
            <div class="chat-list-rail">
              <div class="chat-list-head">
                <span>Workspace Chats</span>
                <span id="chatRailCount">0</span>
              </div>
              <div id="chatList" class="chat-cards"></div>
            </div>

            <div class="chat-thread">
              <div class="chat-header">
                <div class="chat-header__info">
                  <span id="activeChatTitle" class="chat-header__title">No chat selected</span>
                  <span id="activeChatAuthor" class="chip chip--dim is-hidden"></span>
                  <span id="activeChatFork" class="chip chip--yellow is-hidden"></span>
                  <span id="activeChatStatus" class="chip chip--dim is-hidden"></span>
                </div>
                <div class="row">
                  <button type="button" id="forkChatBtn" class="ctl ctl--coral is-hidden">Fork &amp; Continue</button>
                </div>
              </div>

              <div id="chatNotice" class="notice-bar is-hidden"></div>

              <div id="chatMessages" class="chat-messages"></div>

              <div class="composer-wrap">
                <div id="atMenu" class="at-menu is-hidden" role="listbox" aria-label="File autocomplete"></div>
                <div id="attachedPills" class="turn-pills is-hidden"></div>
                <div class="composer-box">
                  <textarea id="chatInput" class="composer-input" placeholder="Ask OpenCode or type @ to attach a workspace file..." aria-label="Chat prompt"></textarea>
                  <button type="button" id="sendTurnBtn" class="ctl ctl--primary">Send</button>
                </div>
                <div class="composer-opts">
                  <div class="row">
                    <label class="field-wrap"><span class="field-lbl">agent</span><input id="chatAgent" class="inp-sm" placeholder="optional" aria-label="agent"></label>
                    <label class="field-wrap"><span class="field-lbl">model</span><input id="chatModel" class="inp-md" placeholder="optional" aria-label="model"></label>
                  </div>
                  <span class="field-lbl">Enter to send · Shift+Enter newline · @ file</span>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section id="editorView" class="view-pane is-hidden" aria-label="File preview and editor">
          <div class="editor-bar">
            <div class="row">
              <span id="currentPath" class="chip chip--mint">no file selected</span>
              <span id="fileLeaseBadge" class="chip chip--yellow is-hidden"></span>
              <span id="meta" class="status-line"></span>
            </div>
            <div class="row">
              <button type="button" id="subPreview" class="ctl ctl--active">Preview</button>
              <button type="button" id="subEdit" class="ctl">Edit</button>
              <button type="button" id="save" class="ctl ctl--primary">Save</button>
              <button type="button" id="delete" class="ctl ctl--danger">Delete</button>
            </div>
          </div>

          <div id="deleteConfirm" class="notice-bar is-hidden">
            <span id="deleteConfirmLabel">Delete current file?</span>
            <div class="row">
              <button type="button" id="deleteYes" class="ctl ctl--danger">Confirm Delete</button>
              <button type="button" id="deleteNo" class="ctl">Cancel</button>
            </div>
          </div>

          <div class="editor-stage">
            <div id="previewMd" class="preview-box md"></div>
            <iframe id="previewHtml" class="preview-frame is-hidden" sandbox="" title="HTML preview"></iframe>
            <textarea id="editor" class="raw-editor is-hidden" spellcheck="false" aria-label="File editor"></textarea>
          </div>
        </section>
      </main>
    </div>
  </div>
</div>

<script>
(function() {
  var isStaticPreview = /\\.html$/i.test(location.pathname) || location.protocol === "file:";
  var token = "";
  try {
    token = localStorage.getItem("leasebox_token") || "";
  } catch (e) {}

  var params = new URLSearchParams(location.search);
  if (params.get("token")) {
    token = params.get("token") || "";
    try { localStorage.setItem("leasebox_token", token); } catch (e) {}
    params.delete("token");
    var cleanQuery = params.toString();
    history.replaceState(null, "", location.pathname + (cleanQuery ? "?" + cleanQuery : ""));
  }

  var wsInput = document.getElementById("ws");
  var nameInput = document.getElementById("name");
  var tokenInput = document.getElementById("token");
  var statusEl = document.getElementById("status");
  var wsChipEl = document.getElementById("wsChip");

  wsInput.value = params.get("ws") || "demo";
  nameInput.value = params.get("name") || "anon";
  tokenInput.value = token;
  wsChipEl.textContent = "ws:" + wsInput.value;

  var currentPath = null;
  var currentEtag = null;
  var currentVersion = 0;
  var workspaceFiles = [];
  var collapsedFolders = new Set();
  var socket = null;
  var reconnectTimer = null;
  var runnerPollTimer = null;

  var chats = [];
  var chatsSupported = true;
  var activeChatId = params.get("chat") || null;
  var activeChat = null;
  var streamingText = "";
  var streamingTools = [];
  var attachedFiles = [];
  var atMatches = [];
  var atIndex = 0;
  var atRange = null;

  var mode = "chat";
  var editorSubMode = "preview";

  function getWs() { return (wsInput.value || "demo").trim() || "demo"; }
  function getName() { return (nameInput.value || "anon").trim() || "anon"; }
  function getToken() { return tokenInput.value.trim(); }

  function setStatus(text, kind) {
    statusEl.textContent = text;
    statusEl.className = "status-line" + (kind === "err" ? " status-line--err" : kind === "ok" ? " status-line--ok" : "");
  }

  function apiUrl(path) {
    return "/v1/" + encodeURIComponent(getWs()) + path;
  }

  function headers(extra) {
    var h = { "content-type": "application/json" };
    var t = getToken();
    if (t) h["authorization"] = "Bearer " + t;
    if (extra) {
      for (var k in extra) h[k] = extra[k];
    }
    return h;
  }

  async function api(method, path, body) {
    var opts = { method: method, headers: headers() };
    if (body !== undefined) opts.body = JSON.stringify(body);
    var res = await fetch(apiUrl(path), opts);
    var data = await res.json().catch(function() { return null; });
    if (!res.ok) {
      var err = new Error((data && data.error) || String(res.status));
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  function escHtml(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function renderInlineMd(line) {
    var s = escHtml(line);
    s = s.replace(/\\x60([^\\x60]+)\\x60/g, "<code>$1</code>");
    s = s.replace(/\\*\\*([^*]+)\\*\\*/g, "<strong>$1</strong>");
    s = s.replace(/\\*([^*]+)\\*/g, "<em>$1</em>");
    s = s.replace(/\\[([^\\]]+)\\]\\((https?:\\/\\/[^)\\s]+)\\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
    return s;
  }

  function renderMarkdown(src) {
    var lines = String(src || "").replace(/\\r\\n/g, "\\n").split("\\n");
    var html = [];
    var inCode = false;
    var codeLines = [];
    var inList = null;

    function closeList() {
      if (inList) {
        html.push(inList === "ol" ? "</ol>" : "</ul>");
        inList = null;
      }
    }

    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      if (line.indexOf("\\x60\\x60\\x60") === 0) {
        if (!inCode) {
          closeList();
          inCode = true;
          codeLines = [];
        } else {
          html.push("<pre><code>" + escHtml(codeLines.join("\\n")) + "</code></pre>");
          inCode = false;
          codeLines = [];
        }
        continue;
      }
      if (inCode) {
        codeLines.push(line);
        continue;
      }
      if (/^---+$/.test(line.trim())) {
        closeList();
        html.push("<hr>");
      } else if (line.indexOf("### ") === 0) {
        closeList();
        html.push("<h3>" + renderInlineMd(line.slice(4)) + "</h3>");
      } else if (line.indexOf("## ") === 0) {
        closeList();
        html.push("<h2>" + renderInlineMd(line.slice(3)) + "</h2>");
      } else if (line.indexOf("# ") === 0) {
        closeList();
        html.push("<h1>" + renderInlineMd(line.slice(2)) + "</h1>");
      } else if (line.indexOf("> ") === 0) {
        closeList();
        html.push("<blockquote>" + renderInlineMd(line.slice(2)) + "</blockquote>");
      } else if (/^[-*]\\s+/.test(line)) {
        if (inList !== "ul") { closeList(); html.push("<ul>"); inList = "ul"; }
        html.push("<li>" + renderInlineMd(line.replace(/^[-*]\\s+/, "")) + "</li>");
      } else if (/^\\d+\\.\\s+/.test(line)) {
        if (inList !== "ol") { closeList(); html.push("<ol>"); inList = "ol"; }
        html.push("<li>" + renderInlineMd(line.replace(/^\\d+\\.\\s+/, "")) + "</li>");
      } else if (line.trim() === "") {
        closeList();
      } else {
        closeList();
        html.push("<p>" + renderInlineMd(line) + "</p>");
      }
    }
    closeList();
    if (inCode) {
      html.push("<pre><code>" + escHtml(codeLines.join("\\n")) + "</code></pre>");
    }
    return html.join("");
  }

  function formatSize(n) {
    if (typeof n !== "number") return "";
    if (n < 1024) return n + "b";
    return (n / 1024).toFixed(1) + "k";
  }

  function sendFocus(focus) {
    if (socket && socket.readyState === 1) {
      try { socket.send(JSON.stringify({ focus: focus })); } catch (e) {}
    }
  }

  /* ── mode & drawer switching ────────────────────────────────────── */
  function setMode(next) {
    mode = next;
    var tabChat = document.getElementById("tabChat");
    var tabEditor = document.getElementById("tabEditor");
    var chatView = document.getElementById("chatView");
    var editorView = document.getElementById("editorView");

    if (mode === "chat") {
      tabChat.classList.add("ctl--active");
      tabChat.setAttribute("aria-selected", "true");
      tabEditor.classList.remove("ctl--active");
      tabEditor.setAttribute("aria-selected", "false");
      chatView.classList.remove("is-hidden");
      editorView.classList.add("is-hidden");
    } else {
      tabEditor.classList.add("ctl--active");
      tabEditor.setAttribute("aria-selected", "true");
      tabChat.classList.remove("ctl--active");
      tabChat.setAttribute("aria-selected", "false");
      editorView.classList.remove("is-hidden");
      chatView.classList.add("is-hidden");
      renderPreviewOrEdit();
    }
  }

  function setEditorSubMode(next) {
    editorSubMode = next;
    document.getElementById("subPreview").classList.toggle("ctl--active", next === "preview");
    document.getElementById("subEdit").classList.toggle("ctl--active", next === "edit");
    renderPreviewOrEdit();
  }

  function renderPreviewOrEdit() {
    var previewMd = document.getElementById("previewMd");
    var previewHtml = document.getElementById("previewHtml");
    var editor = document.getElementById("editor");
    var content = editor.value || "";

    if (editorSubMode === "edit") {
      previewMd.classList.add("is-hidden");
      previewHtml.classList.add("is-hidden");
      editor.classList.remove("is-hidden");
      return;
    }

    editor.classList.add("is-hidden");
    if (!currentPath) {
      previewHtml.classList.add("is-hidden");
      previewMd.classList.remove("is-hidden");
      previewMd.innerHTML = '<p class="line line--dim">Select a file from the left tree or create a new file to preview or edit.</p>';
      return;
    }

    var isHtml = /\\.html?$/i.test(currentPath);
    if (isHtml) {
      previewMd.classList.add("is-hidden");
      previewHtml.classList.remove("is-hidden");
      previewHtml.setAttribute("srcdoc", content);
    } else {
      previewHtml.classList.add("is-hidden");
      previewMd.classList.remove("is-hidden");
      var isMd = /\\.(md|markdown|txt)$/i.test(currentPath);
      if (isMd) {
        previewMd.innerHTML = renderMarkdown(content) || '<p class="line line--dim">(empty file)</p>';
      } else {
        previewMd.innerHTML = "<pre><code>" + escHtml(content || "(empty file)") + "</code></pre>";
      }
    }
  }

  /* ── file tree ──────────────────────────────────────────────────── */
  function buildTree(files) {
    var root = { dirs: {}, files: [] };
    for (var i = 0; i < files.length; i++) {
      var f = files[i];
      if (!f || !f.path) continue;
      if (f.path === "_chats" || f.path.indexOf("_chats/") === 0) continue;
      var parts = f.path.split("/");
      var node = root;
      for (var j = 0; j < parts.length - 1; j++) {
        var seg = parts[j];
        if (!node.dirs[seg]) node.dirs[seg] = { dirs: {}, files: [] };
        node = node.dirs[seg];
      }
      node.files.push({ name: parts[parts.length - 1], file: f });
    }
    return root;
  }

  function renderTreeNode(node, prefix, depth, ul) {
    var dirNames = Object.keys(node.dirs).sort();
    for (var i = 0; i < dirNames.length; i++) {
      (function(dirName) {
        var fullDir = prefix ? prefix + "/" + dirName : dirName;
        var collapsed = collapsedFolders.has(fullDir);
        var li = document.createElement("li");
        var btn = document.createElement("button");
        btn.type = "button";
        btn.className = "tree-dir-btn";
        btn.style.paddingLeft = (8 + depth * 12) + "px";
        btn.textContent = (collapsed ? "[+] " : "[-] ") + dirName + "/";
        btn.onclick = function() {
          if (collapsedFolders.has(fullDir)) collapsedFolders.delete(fullDir);
          else collapsedFolders.add(fullDir);
          renderFileTree();
        };
        li.appendChild(btn);
        if (!collapsed) {
          var sub = document.createElement("ul");
          sub.className = "tree-list";
          renderTreeNode(node.dirs[dirName], fullDir, depth + 1, sub);
          li.appendChild(sub);
        }
        ul.appendChild(li);
      })(dirNames[i]);
    }

    var sortedFiles = node.files.slice().sort(function(a, b) {
      return a.name.localeCompare(b.name);
    });
    for (var k = 0; k < sortedFiles.length; k++) {
      (function(item) {
        var f = item.file;
        var li = document.createElement("li");
        var btn = document.createElement("button");
        btn.type = "button";
        btn.className = "tree-file-btn" + (f.path === currentPath ? " is-active" : "");
        btn.style.paddingLeft = (8 + depth * 12) + "px";
        btn.title = f.path;

        var nameSpan = document.createElement("span");
        nameSpan.className = "tree-name";
        nameSpan.textContent = item.name;
        btn.appendChild(nameSpan);

        var metaSpan = document.createElement("span");
        metaSpan.className = "tree-meta";
        if (f.holder) {
          var lease = document.createElement("span");
          lease.className = "lease-tag";
          lease.textContent = f.holder;
          metaSpan.appendChild(lease);
        }
        var sz = document.createElement("span");
        sz.textContent = formatSize(f.size);
        metaSpan.appendChild(sz);
        btn.appendChild(metaSpan);

        btn.onclick = function() {
          openFile(f.path);
          document.getElementById("sidebar").classList.remove("is-open");
        };
        li.appendChild(btn);
        ul.appendChild(li);
      })(sortedFiles[k]);
    }
  }

  function renderFileTree() {
    var ul = document.getElementById("files");
    ul.innerHTML = "";
    var visible = workspaceFiles.filter(function(f) {
      return f && f.path && f.path !== "_chats" && f.path.indexOf("_chats/") !== 0;
    });
    document.getElementById("fileCount").textContent = String(visible.length);
    if (visible.length === 0) {
      var empty = document.createElement("li");
      empty.className = "line line--dim";
      empty.textContent = "no workspace files";
      ul.appendChild(empty);
      return;
    }
    var tree = buildTree(visible);
    renderTreeNode(tree, "", 0, ul);
  }

  async function loadFiles() {
    var files = await api("GET", "/files");
    workspaceFiles = Array.isArray(files) ? files.filter(function(f) {
      return f && f.path && f.path !== "_chats" && f.path.indexOf("_chats/") !== 0;
    }) : [];
    renderFileTree();
    updateFileLeaseBadge();
  }

  function updateFileLeaseBadge() {
    var badge = document.getElementById("fileLeaseBadge");
    if (!currentPath) {
      badge.classList.add("is-hidden");
      return;
    }
    var match = null;
    for (var i = 0; i < workspaceFiles.length; i++) {
      if (workspaceFiles[i].path === currentPath) {
        match = workspaceFiles[i];
        break;
      }
    }
    if (match && match.holder) {
      badge.textContent = "lease: " + match.holder;
      badge.classList.remove("is-hidden");
    } else {
      badge.classList.add("is-hidden");
    }
  }

  async function openFile(path) {
    currentPath = path;
    document.getElementById("currentPath").textContent = path;
    setMode("editor");
    sendFocus(path);
    try {
      var v = await api("GET", "/content?path=" + encodeURIComponent(path));
      document.getElementById("editor").value = v.content || "";
      currentEtag = v.etag;
      currentVersion = v.version || 0;
      document.getElementById("meta").textContent = "etag " + v.etag + " v" + v.version;
      setStatus("opened " + path, "ok");
    } catch (e) {
      if (e.status === 404) {
        document.getElementById("editor").value = "";
        currentEtag = null;
        currentVersion = 0;
        document.getElementById("meta").textContent = "new file";
      } else {
        setStatus(e.message, "err");
      }
    }
    renderPreviewOrEdit();
    renderFileTree();
    updateFileLeaseBadge();
  }

  async function saveFile() {
    if (!currentPath) {
      setStatus("select or create a file first", "err");
      return;
    }
    var content = document.getElementById("editor").value;
    var holder = getName();
    try {
      await api("POST", "/lease", { path: currentPath, holder: holder, ttlMs: 60000 });
      try {
        var r = await api("PUT", "/file", {
          path: currentPath,
          holder: holder,
          expectedEtag: currentEtag,
          content: content
        });
        currentEtag = r.etag;
        currentVersion = r.version;
        document.getElementById("meta").textContent = "etag " + r.etag + " v" + r.version;
        setStatus("saved " + currentPath + " v" + r.version, "ok");
        await loadFiles();
        renderPreviewOrEdit();
      } finally {
        await api("DELETE", "/lease", { path: currentPath, holder: holder }).catch(function() {});
      }
    } catch (e) {
      setStatus("save failed: " + e.message, "err");
    }
  }

  async function deleteCurrentFile() {
    if (!currentPath) return;
    var pathToDelete = currentPath;
    var holder = getName();
    document.getElementById("deleteConfirm").classList.add("is-hidden");
    try {
      await api("POST", "/lease", { path: pathToDelete, holder: holder, ttlMs: 60000 });
      try {
        await api("DELETE", "/file", { path: pathToDelete, holder: holder });
      } finally {
        await api("DELETE", "/lease", { path: pathToDelete, holder: holder }).catch(function() {});
      }
      currentPath = null;
      currentEtag = null;
      currentVersion = 0;
      document.getElementById("editor").value = "";
      document.getElementById("currentPath").textContent = "no file selected";
      document.getElementById("meta").textContent = "";
      updateFileLeaseBadge();
      renderPreviewOrEdit();
      await loadFiles();
      setStatus("deleted " + pathToDelete, "ok");
    } catch (e) {
      setStatus("delete failed: " + e.message, "err");
    }
  }

  /* ── runner & meter ─────────────────────────────────────────────── */
  function setRunnerState(online, detail) {
    var pill = document.getElementById("runnerPill");
    var dot = document.getElementById("runnerDot");
    var label = document.getElementById("runnerLabel");
    if (online) {
      pill.className = "chip chip--mint";
      dot.className = "pill-dot pill-dot--online";
      label.textContent = "Runner: online" + (detail ? " (" + detail + ")" : "");
    } else {
      pill.className = "chip chip--dim";
      dot.className = "pill-dot";
      label.textContent = "Runner: offline";
    }
  }

  async function loadRunnerStatus() {
    try {
      var data = await api("GET", "/runner/status");
      var on = Boolean(data && (data.online || data.connected || data.status === "online"));
      var detail = data && data.activeJobId ? "running" : (data && data.activeRuns ? String(data.activeRuns) + " active" : "");
      setRunnerState(on, detail);
    } catch (e) {
      setRunnerState(false, "");
    }
  }

  async function loadUsage() {
    try {
      var h = getToken() ? { authorization: "Bearer " + getToken() } : {};
      var res = await fetch("/v1/__usage?ws=" + encodeURIComponent(getWs()), { headers: h });
      if (!res.ok) throw new Error(String(res.status));
      var data = await res.json();
      var acc = data.account || {};
      var lim = data.limits || {};
      var wRatio = lim.maxDailyWrites ? (acc.writes || 0) / lim.maxDailyWrites : 0;
      var mRatio = lim.maxDailyMessages ? (acc.messages || 0) / lim.maxDailyMessages : 0;
      var ratio = Math.max(wRatio, mRatio);
      var filled = Math.min(5, Math.max(ratio > 0 ? 1 : 0, Math.round(ratio * 5)));
      var cells = document.getElementById("meterBar").children;
      for (var i = 0; i < cells.length; i++) {
        cells[i].className = "bar__cell" + (i < filled ? (ratio > 0.8 ? " bar__cell--warn" : " bar__cell--mint") : "");
      }
      document.getElementById("meterSummary").textContent = (acc.writes || 0) + "w/" + (acc.messages || 0) + "m";
      document.getElementById("usage").textContent =
        "r2 bytes " + (acc.r2Bytes || 0) + " / " + (lim.maxR2Bytes || 0) + "\\n" +
        "r2 files " + (acc.r2Files || 0) + "\\n" +
        "writes   " + (acc.writes || 0) + " / " + (lim.maxDailyWrites || 0) + "\\n" +
        "reads    " + (acc.reads || 0) + " / " + (lim.maxDailyReads || 0) + "\\n" +
        "msgs     " + (acc.messages || 0) + " / " + (lim.maxDailyMessages || 0);
    } catch (e) {
      document.getElementById("meterSummary").textContent = "--";
    }
  }

  /* ── chats, streaming, fork & @autocomplete ─────────────────────── */
  function chatIdOf(c) {
    return c ? (c.chatId || c.id || "") : "";
  }

  function normalizeChatDoc(data) {
    if (!data || typeof data !== "object") return null;
    if (data.meta && typeof data.meta === "object") {
      var cid = chatIdOf(data.meta);
      return Object.assign({}, data.meta, {
        id: cid,
        chatId: cid,
        turns: Array.isArray(data.turns) ? data.turns : []
      });
    }
    var base = data.chat && typeof data.chat === "object" ? data.chat : data;
    var baseId = chatIdOf(base);
    var out = Object.assign({}, base, { id: baseId, chatId: baseId });
    if (Array.isArray(data.turns) && !Array.isArray(out.turns)) out.turns = data.turns;
    if (Array.isArray(data.messages) && !Array.isArray(out.messages)) out.messages = data.messages;
    return out;
  }

  function showChatNotice(msg) {
    var el = document.getElementById("chatNotice");
    if (!msg) {
      el.classList.add("is-hidden");
      el.textContent = "";
      return;
    }
    el.textContent = msg;
    el.classList.remove("is-hidden");
  }

  function renderChatList() {
    var listEl = document.getElementById("chatList");
    var badge = document.getElementById("chatsBadge");
    var railCount = document.getElementById("chatRailCount");
    badge.textContent = "Chats (" + chats.length + ")";
    railCount.textContent = String(chats.length);
    listEl.innerHTML = "";

    if (!chatsSupported) {
      var off = document.createElement("p");
      off.className = "line line--dim";
      off.style.padding = "8px";
      off.textContent = "Chat API not enabled yet (404).";
      listEl.appendChild(off);
      return;
    }

    if (chats.length === 0) {
      var empty = document.createElement("p");
      empty.className = "line line--dim";
      empty.style.padding = "8px";
      empty.textContent = "No chats yet. Click + New chat or pick a starter chip.";
      listEl.appendChild(empty);
      return;
    }

    for (var i = 0; i < chats.length; i++) {
      (function(c) {
        var cid = chatIdOf(c);
        var btn = document.createElement("button");
        btn.type = "button";
        btn.className = "chat-item" + (cid === activeChatId ? " is-active" : "");

        var t = document.createElement("div");
        t.className = "chat-item__title";
        t.textContent = c.title || cid;
        btn.appendChild(t);

        var m = document.createElement("div");
        m.className = "chat-item__meta";
        var auth = document.createElement("span");
        auth.textContent = "@" + (c.author || "anon");
        m.appendChild(auth);

        if (c.parentChatId) {
          var fk = document.createElement("span");
          fk.className = "chip chip--yellow";
          fk.textContent = "fork:" + String(c.parentChatId).slice(0, 6);
          m.appendChild(fk);
        }

        if (c.status === "running") {
          var rn = document.createElement("span");
          rn.className = "chip chip--coral";
          rn.innerHTML = '<i class="pill-dot pill-dot--running"></i>running';
          m.appendChild(rn);
        } else if (c.status === "error") {
          var er = document.createElement("span");
          er.className = "chip chip--red";
          er.textContent = "error";
          m.appendChild(er);
        }
        btn.appendChild(m);
        btn.onclick = function() { selectChat(cid); };
        listEl.appendChild(btn);
      })(chats[i]);
    }
  }

  function renderActiveChatHeader() {
    var titleEl = document.getElementById("activeChatTitle");
    var authorEl = document.getElementById("activeChatAuthor");
    var forkEl = document.getElementById("activeChatFork");
    var statusBadge = document.getElementById("activeChatStatus");
    var forkBtn = document.getElementById("forkChatBtn");

    var chat = activeChat;
    if (!chat) {
      for (var i = 0; i < chats.length; i++) {
        if (chatIdOf(chats[i]) === activeChatId) { chat = chats[i]; break; }
      }
    }

    if (!chat) {
      titleEl.textContent = "New workspace chat";
      authorEl.classList.add("is-hidden");
      forkEl.classList.add("is-hidden");
      statusBadge.classList.add("is-hidden");
      forkBtn.classList.add("is-hidden");
      return;
    }

    titleEl.textContent = chat.title || chatIdOf(chat);
    authorEl.textContent = "by " + (chat.author || "anon");
    authorEl.classList.remove("is-hidden");

    if (chat.parentChatId) {
      var turnNote = typeof chat.parentTurnIndex === "number" ? " @t" + chat.parentTurnIndex : "";
      forkEl.textContent = "forked from " + String(chat.parentChatId).slice(0, 8) + turnNote;
      forkEl.classList.remove("is-hidden");
    } else {
      forkEl.classList.add("is-hidden");
    }

    if (chat.status === "running") {
      statusBadge.textContent = chat.activeHolder ? "running @" + chat.activeHolder : "running";
      statusBadge.className = "chip chip--coral";
      statusBadge.classList.remove("is-hidden");
    } else if (chat.status === "error") {
      statusBadge.textContent = "error";
      statusBadge.className = "chip chip--red";
      statusBadge.classList.remove("is-hidden");
    } else {
      statusBadge.textContent = chat.status || "idle";
      statusBadge.className = "chip chip--dim";
      statusBadge.classList.remove("is-hidden");
    }

    forkBtn.classList.remove("is-hidden");
  }

  function renderTurnCard(turn) {
    var role = turn.role === "user" ? "user" : "assistant";
    var card = document.createElement("article");
    card.className = "turn-card " + (role === "user" ? "turn-card--user" : "turn-card--assistant");

    var head = document.createElement("div");
    head.className = "turn-head";

    var roleSpan = document.createElement("span");
    roleSpan.className = role === "user" ? "turn-role--user" : "turn-role--assistant";
    roleSpan.textContent = role === "user" ? "> you" : "● opencode";
    head.appendChild(roleSpan);

    if (turn.author) {
      var authSpan = document.createElement("span");
      authSpan.className = "turn-author";
      authSpan.textContent = "@" + turn.author;
      head.appendChild(authSpan);
    }

    if (turn.model || turn.agent) {
      var modSpan = document.createElement("span");
      modSpan.className = "chip chip--dim";
      modSpan.textContent = [turn.agent, turn.model].filter(Boolean).join(" · ");
      head.appendChild(modSpan);
    }

    if (turn.at || turn.createdAt) {
      var ts = document.createElement("span");
      ts.className = "turn-time";
      var d = new Date(turn.at || turn.createdAt);
      ts.textContent = isNaN(d.getTime()) ? "" : d.toLocaleTimeString();
      head.appendChild(ts);
    }
    card.appendChild(head);

    var files = Array.isArray(turn.files) ? turn.files : [];
    var tools = Array.isArray(turn.toolEvents) ? turn.toolEvents : (Array.isArray(turn.tools) ? turn.tools : []);
    if (files.length > 0 || tools.length > 0) {
      var pills = document.createElement("div");
      pills.className = "turn-pills";
      for (var i = 0; i < files.length; i++) {
        var fp = document.createElement("span");
        fp.className = "file-pill";
        fp.textContent = "@" + files[i];
        pills.appendChild(fp);
      }
      for (var j = 0; j < tools.length; j++) {
        var tb = document.createElement("span");
        tb.className = "tool-badge";
        var tv = tools[j];
        if (typeof tv === "string") {
          tb.textContent = tv;
        } else if (tv && typeof tv === "object") {
          if (tv.label) {
            tb.textContent = tv.kind ? (tv.kind + ": " + tv.label) : tv.label;
          } else {
            tb.textContent = tv.title || ((tv.name || tv.tool || "tool") + (tv.status ? ":" + tv.status : ""));
          }
        } else {
          tb.textContent = "tool";
        }
        pills.appendChild(tb);
      }
      card.appendChild(pills);
    }

    var body = document.createElement("div");
    body.className = "turn-body" + (role === "assistant" ? " md" : "");
    var content = turn.content !== undefined ? turn.content : (turn.text !== undefined ? turn.text : (turn.prompt || ""));
    if (role === "assistant") {
      body.innerHTML = renderMarkdown(content);
    } else {
      body.textContent = content;
    }
    card.appendChild(body);
    return card;
  }

  function renderChatMessages() {
    var box = document.getElementById("chatMessages");
    box.innerHTML = "";
    var msgs = [];
    if (activeChat) {
      if (Array.isArray(activeChat.messages)) msgs = activeChat.messages;
      else if (Array.isArray(activeChat.turns)) msgs = activeChat.turns;
    }

    if (msgs.length === 0 && !streamingText && streamingTools.length === 0) {
      var starter = document.createElement("div");
      starter.className = "starter-box";
      starter.innerHTML =
        '<p class="line"><span class="bullet--coral">●</span>Workspace chat ready. Pick a starter prompt or type <code>@</code> to attach files.</p>';
      var chipWrap = document.createElement("div");
      chipWrap.className = "starter-chips";
      var prompts = ["Summarise this workspace", "What should I look at first?", "Draft a plan"];
      for (var i = 0; i < prompts.length; i++) {
        (function(text) {
          var b = document.createElement("button");
          b.type = "button";
          b.className = "starter-chip";
          b.textContent = text;
          b.onclick = function() {
            document.getElementById("chatInput").value = text;
            sendTurn();
          };
          chipWrap.appendChild(b);
        })(prompts[i]);
      }
      starter.appendChild(chipWrap);
      box.appendChild(starter);
      return;
    }

    for (var m = 0; m < msgs.length; m++) {
      box.appendChild(renderTurnCard(msgs[m]));
    }

    if (streamingText || streamingTools.length > 0) {
      box.appendChild(renderTurnCard({
        role: "assistant",
        content: streamingText || "...",
        toolEvents: streamingTools
      }));
    }

    box.scrollTop = box.scrollHeight;
  }

  async function loadChats() {
    try {
      var data = await api("GET", "/chats");
      chatsSupported = true;
      var raw = Array.isArray(data) ? data : (data && Array.isArray(data.chats) ? data.chats : []);
      chats = raw.map(function(c) {
        var cid = chatIdOf(c);
        return cid ? Object.assign({}, c, { id: cid, chatId: cid }) : c;
      });
      if (!activeChatId && chats.length > 0) {
        activeChatId = chatIdOf(chats[0]);
      }
      renderChatList();
      renderActiveChatHeader();
      if (activeChatId) {
        await loadChat(activeChatId);
      } else {
        showChatNotice("");
        renderChatMessages();
      }
    } catch (e) {
      if (e.status === 404) {
        chatsSupported = false;
        chats = [];
        renderChatList();
        renderActiveChatHeader();
        renderChatMessages();
        showChatNotice("Shared chat routes (/v1/:ws/chats) returned 404 — file Preview/Edit & Presence remain active.");
      } else {
        setStatus("chats error: " + e.message, "err");
      }
    }
  }

  async function loadChat(id) {
    if (!id) return;
    try {
      var data = await api("GET", "/chat?id=" + encodeURIComponent(id));
      activeChat = normalizeChatDoc(data);
      if (activeChat && activeChat.status === "error" && activeChat.error) {
        showChatNotice("Runner error: " + activeChat.error);
      } else {
        showChatNotice("");
      }
      renderActiveChatHeader();
      renderChatMessages();
    } catch (e) {
      if (e.status !== 404) setStatus("load chat failed: " + e.message, "err");
    }
  }

  async function selectChat(id) {
    activeChatId = id;
    streamingText = "";
    streamingTools = [];
    setMode("chat");
    sendFocus("chat:" + id);
    renderChatList();
    await loadChat(id);
  }

  async function createChat(parentChatId) {
    try {
      var payload = parentChatId
        ? { parentChatId: parentChatId, author: getName() }
        : { author: getName(), title: "Chat by " + getName() };
      var res = await api("POST", "/chat", payload);
      var created = normalizeChatDoc(res);
      var newId = chatIdOf(created);
      if (newId) {
        activeChatId = newId;
        activeChat = created;
      }
      streamingText = "";
      streamingTools = [];
      setMode("chat");
      showChatNotice("");
      await loadChats();
      setStatus(parentChatId ? "forked chat " + activeChatId : "created chat " + activeChatId, "ok");
      return activeChatId;
    } catch (e) {
      if (e.status === 404) {
        showChatNotice("POST /v1/:ws/chat returned 404 — chat backend not mounted yet.");
      } else {
        setStatus("chat create failed: " + e.message, "err");
      }
      return null;
    }
  }

  function renderAttachedPills() {
    var wrap = document.getElementById("attachedPills");
    wrap.innerHTML = "";
    if (attachedFiles.length === 0) {
      wrap.classList.add("is-hidden");
      return;
    }
    wrap.classList.remove("is-hidden");
    for (var i = 0; i < attachedFiles.length; i++) {
      (function(path) {
        var pill = document.createElement("span");
        pill.className = "file-pill";
        pill.textContent = "@" + path + " ";
        var rm = document.createElement("button");
        rm.type = "button";
        rm.className = "pill-x";
        rm.textContent = "[x]";
        rm.ariaLabel = "Remove " + path;
        rm.onclick = function() {
          attachedFiles = attachedFiles.filter(function(p) { return p !== path; });
          renderAttachedPills();
        };
        pill.appendChild(rm);
        wrap.appendChild(pill);
      })(attachedFiles[i]);
    }
  }

  function closeAtMenu() {
    atMatches = [];
    atRange = null;
    var menu = document.getElementById("atMenu");
    menu.classList.add("is-hidden");
    menu.innerHTML = "";
  }

  function pickAtMatch(path) {
    if (!atRange) return;
    var ta = document.getElementById("chatInput");
    var val = ta.value;
    var before = val.slice(0, atRange.start);
    var after = val.slice(atRange.end);
    var insertion = "@" + path + " ";
    ta.value = before + insertion + after;
    var pos = before.length + insertion.length;
    ta.setSelectionRange(pos, pos);
    ta.focus();
    if (attachedFiles.indexOf(path) === -1) {
      attachedFiles.push(path);
      renderAttachedPills();
    }
    closeAtMenu();
  }

  function updateAtMenu() {
    var ta = document.getElementById("chatInput");
    var pos = ta.selectionStart || 0;
    var head = ta.value.slice(0, pos);
    var m = /(^|\\s)@([^\\s@]*)$/.exec(head);
    if (!m) {
      closeAtMenu();
      return;
    }
    var query = (m[2] || "").toLowerCase();
    var start = head.length - m[2].length - 1;
    atRange = { start: start, end: pos };

    var candidates = workspaceFiles
      .map(function(f) { return f.path; })
      .filter(function(p) { return p.toLowerCase().indexOf(query) !== -1; })
      .slice(0, 8);

    if (candidates.length === 0) {
      closeAtMenu();
      return;
    }

    atMatches = candidates;
    if (atIndex >= atMatches.length) atIndex = 0;

    var menu = document.getElementById("atMenu");
    menu.innerHTML = "";
    for (var i = 0; i < atMatches.length; i++) {
      (function(path, idx) {
        var btn = document.createElement("button");
        btn.type = "button";
        btn.className = "at-option" + (idx === atIndex ? " is-sel" : "");
        btn.textContent = "@" + path;
        btn.onmousedown = function(ev) {
          ev.preventDefault();
          pickAtMatch(path);
        };
        menu.appendChild(btn);
      })(atMatches[i], i);
    }
    menu.classList.remove("is-hidden");
  }

  async function sendTurn() {
    var ta = document.getElementById("chatInput");
    var prompt = ta.value.trim();
    if (!prompt) return;

    if (!activeChatId) {
      var createdId = await createChat(null);
      if (!createdId) return;
    }

    var files = attachedFiles.slice();
    var knownSet = {};
    for (var i = 0; i < workspaceFiles.length; i++) {
      knownSet[workspaceFiles[i].path] = true;
    }
    var re = /(?:^|\\s)@([^\\s@]+)/g;
    var match;
    while ((match = re.exec(prompt)) !== null) {
      var candidate = match[1];
      if ((knownSet[candidate] || candidate.indexOf("/") !== -1 || candidate.indexOf(".") !== -1) && files.indexOf(candidate) === -1) {
        files.push(candidate);
      }
    }

    var agent = document.getElementById("chatAgent").value.trim();
    var model = document.getElementById("chatModel").value.trim();

    var body = {
      chatId: activeChatId,
      author: getName(),
      prompt: prompt,
      files: files
    };
    if (agent) body.agent = agent;
    if (model) body.model = model;

    var sendBtn = document.getElementById("sendTurnBtn");
    sendBtn.disabled = true;
    try {
      await api("POST", "/chat/turn", body);
      ta.value = "";
      attachedFiles = [];
      renderAttachedPills();
      closeAtMenu();
      streamingText = "";
      streamingTools = [];
      showChatNotice("");
      await loadChat(activeChatId);
      await loadChats();
      setStatus("turn queued", "ok");
    } catch (e) {
      if (e.status === 409) {
        showChatNotice("Turn already running on this chat (409). Click Fork & Continue to branch off.");
      } else if (e.status === 404) {
        showChatNotice("POST /v1/:ws/chat/turn returned 404 — chat backend not mounted yet.");
      } else {
        setStatus("send failed: " + e.message, "err");
      }
    } finally {
      sendBtn.disabled = false;
    }
  }

  /* ── websocket presence & live events ───────────────────────────── */
  function handleChatEvent(msg) {
    var evChatId = msg.chatId || msg.id;
    var kind = msg.event || msg.kind || "";
    var metaObj = (msg.meta && typeof msg.meta === "object") ? msg.meta : {};
    var nextStatus = metaObj.status || msg.status;

    if (kind === "updated" && evChatId) {
      var found = false;
      for (var i = 0; i < chats.length; i++) {
        if (chatIdOf(chats[i]) === evChatId) {
          chats[i] = Object.assign({}, chats[i], metaObj, { id: evChatId, chatId: evChatId });
          found = true;
          break;
        }
      }
      if (!found && metaObj.chatId) {
        chats.unshift(Object.assign({}, metaObj, { id: evChatId, chatId: evChatId }));
      }
      if (activeChat && chatIdOf(activeChat) === evChatId) {
        activeChat = Object.assign({}, activeChat, metaObj, { id: evChatId, chatId: evChatId });
      }
      renderChatList();
      renderActiveChatHeader();
      if (evChatId === activeChatId && nextStatus === "running") {
        loadChat(activeChatId);
      }
      return;
    }

    if (kind === "start" || kind === "running" || nextStatus === "running") {
      for (var j = 0; j < chats.length; j++) {
        if (chatIdOf(chats[j]) === evChatId) chats[j].status = "running";
      }
      if (activeChat && chatIdOf(activeChat) === evChatId) activeChat.status = "running";
      renderChatList();
      renderActiveChatHeader();
    }

    if (kind === "done" || kind === "complete" || msg.done === true) {
      for (var k = 0; k < chats.length; k++) {
        if (chatIdOf(chats[k]) === evChatId) chats[k].status = "idle";
      }
      if (evChatId === activeChatId) {
        streamingText = "";
        streamingTools = [];
        loadChat(activeChatId);
        loadFiles().catch(function() {});
      }
      loadChats();
      return;
    }

    if (kind === "error" || msg.error || metaObj.error) {
      for (var r = 0; r < chats.length; r++) {
        if (chatIdOf(chats[r]) === evChatId) chats[r].status = "error";
      }
      if (evChatId === activeChatId) {
        showChatNotice("Runner error: " + String(metaObj.error || msg.error || "turn failed"));
        streamingText = "";
        streamingTools = [];
        loadChat(activeChatId);
      }
      loadChats();
      return;
    }

    if (evChatId && evChatId !== activeChatId) return;

    var chunk = msg.delta !== undefined ? msg.delta
      : (msg.chunk !== undefined ? msg.chunk
      : (msg.text !== undefined ? msg.text : metaObj.text));
    if (typeof chunk === "string" && chunk.length > 0) {
      streamingText += chunk;
    }

    var evTools = Array.isArray(metaObj.toolEvents) ? metaObj.toolEvents
      : (Array.isArray(msg.toolEvents) ? msg.toolEvents : null);
    if (evTools && evTools.length > 0) {
      for (var t = 0; t < evTools.length; t++) {
        streamingTools.push(evTools[t]);
      }
    } else if (kind === "tool" || msg.tool) {
      streamingTools.push(msg.tool || msg.name || "tool");
    }

    if ((typeof chunk === "string" && chunk.length > 0) || (evTools && evTools.length > 0) || kind === "tool" || msg.tool) {
      renderChatMessages();
    }
  }

  function connectWs() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (socket) {
      socket.onclose = null;
      socket.close();
      socket = null;
    }
    var w = getWs();
    var n = getName();
    var t = getToken();
    wsChipEl.textContent = "ws:" + w;
    var url = (location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/v1/" + encodeURIComponent(w) + "/presence?name=" + encodeURIComponent(n);
    if (t) url += "&token=" + encodeURIComponent(t);

    socket = new WebSocket(url);
    socket.onopen = function() {
      setStatus("connected to " + w, "ok");
      if (currentPath) sendFocus(currentPath);
      else if (activeChatId) sendFocus("chat:" + activeChatId);
    };
    socket.onmessage = function(event) {
      var msg;
      try { msg = JSON.parse(event.data); } catch (e) { return; }
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "roster" && Array.isArray(msg.members)) {
        var ul = document.getElementById("roster");
        ul.innerHTML = "";
        document.getElementById("rosterCount").textContent = String(msg.members.length);
        for (var i = 0; i < msg.members.length; i++) {
          var m = msg.members[i];
          var li = document.createElement("li");
          li.className = "roster-item";
          li.textContent = m.name + " - " + (m.focus || "idle");
          ul.appendChild(li);
        }
      } else if (msg.type === "runner_status") {
        var on = Boolean(msg.online !== undefined ? msg.online : (msg.connected !== undefined ? msg.connected : msg.status === "online"));
        var rDetail = msg.activeJobId ? "running" : (msg.activeRuns ? String(msg.activeRuns) + " active" : "");
        setRunnerState(on, rDetail);
      } else if (msg.type === "chat_event") {
        handleChatEvent(msg);
      }
    };
    socket.onclose = function() {
      setStatus("ws closed, reconnecting...", "err");
      reconnectTimer = setTimeout(connectWs, 1500);
    };
  }

  /* ── event wiring ───────────────────────────────────────────────── */
  document.getElementById("tabChat").onclick = function() { setMode("chat"); };
  document.getElementById("tabEditor").onclick = function() { setMode("editor"); };
  document.getElementById("subPreview").onclick = function() { setEditorSubMode("preview"); };
  document.getElementById("subEdit").onclick = function() { setEditorSubMode("edit"); };

  document.getElementById("sidebarToggle").onclick = function() {
    document.getElementById("sidebar").classList.toggle("is-open");
  };
  document.getElementById("sidebarClose").onclick = function() {
    document.getElementById("sidebar").classList.remove("is-open");
  };

  document.getElementById("filesCollapseBtn").onclick = function() {
    var sec = document.getElementById("filesSec");
    var collapsed = sec.classList.toggle("is-collapsed");
    this.setAttribute("aria-expanded", collapsed ? "false" : "true");
    this.innerHTML = (collapsed ? "[+] " : "[-] ") + 'Files (<span id="fileCount">' + document.getElementById("fileCount").textContent + "</span>)";
  };

  document.getElementById("rosterCollapseBtn").onclick = function() {
    var sec = document.getElementById("rosterSec");
    var collapsed = sec.classList.toggle("is-collapsed");
    this.setAttribute("aria-expanded", collapsed ? "false" : "true");
    this.innerHTML = (collapsed ? "[+] " : "[-] ") + 'Online (<span id="rosterCount">' + document.getElementById("rosterCount").textContent + "</span>)";
  };

  document.getElementById("refresh").onclick = function() {
    loadFiles().catch(function(e) { setStatus(e.message, "err"); });
  };

  document.getElementById("newfile").onclick = function() {
    var box = document.getElementById("newFilePrompt");
    box.classList.remove("is-hidden");
    var inp = document.getElementById("newFilePath");
    inp.value = "";
    inp.focus();
  };

  document.getElementById("newFileCancel").onclick = function() {
    document.getElementById("newFilePrompt").classList.add("is-hidden");
  };

  document.getElementById("newFileCreate").onclick = function() {
    var p = document.getElementById("newFilePath").value.trim();
    if (!p) return;
    document.getElementById("newFilePrompt").classList.add("is-hidden");
    currentPath = p;
    currentEtag = null;
    currentVersion = 0;
    document.getElementById("currentPath").textContent = p;
    document.getElementById("editor").value = "";
    document.getElementById("meta").textContent = "new file";
    updateFileLeaseBadge();
    setMode("editor");
    setEditorSubMode("edit");
    document.getElementById("sidebar").classList.remove("is-open");
  };

  document.getElementById("save").onclick = saveFile;
  document.getElementById("delete").onclick = function() {
    if (!currentPath) {
      setStatus("no file selected", "err");
      return;
    }
    document.getElementById("deleteConfirmLabel").textContent = "Delete " + currentPath + "?";
    document.getElementById("deleteConfirm").classList.remove("is-hidden");
  };
  document.getElementById("deleteYes").onclick = deleteCurrentFile;
  document.getElementById("deleteNo").onclick = function() {
    document.getElementById("deleteConfirm").classList.add("is-hidden");
  };

  document.getElementById("usageBtn").onclick = function() {
    var drawer = document.getElementById("usageDrawer");
    drawer.classList.toggle("is-hidden");
    if (!isStaticPreview) loadUsage();
  };

  document.getElementById("chatsBadge").onclick = function() {
    setMode("chat");
  };

  document.getElementById("newChatBtn").onclick = function() {
    if (isStaticPreview) { setMode("chat"); return; }
    createChat(null);
  };

  document.getElementById("forkChatBtn").onclick = function() {
    if (!activeChatId || isStaticPreview) return;
    createChat(activeChatId);
  };

  document.getElementById("inviteBtn").onclick = function() {
    var u = new URL(location.href);
    u.search = "";
    u.searchParams.set("ws", getWs());
    var t = getToken();
    if (t) u.searchParams.set("token", t);
    var urlStr = u.toString();
    var btn = document.getElementById("inviteBtn");
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(urlStr).then(function() {
        btn.textContent = "Copied!";
        setStatus("invite URL copied", "ok");
        setTimeout(function() { btn.textContent = "Add people"; }, 1500);
      }).catch(function() {
        setStatus("invite: " + urlStr, "ok");
      });
    } else {
      setStatus("invite: " + urlStr, "ok");
    }
  };

  document.getElementById("connect").onclick = function() {
    try { localStorage.setItem("leasebox_token", getToken()); } catch (e) {}
    connectWs();
    loadFiles().catch(function(e) { setStatus(e.message, "err"); });
    loadChats();
    loadRunnerStatus();
    loadUsage();
  };

  document.getElementById("sendTurnBtn").onclick = function() {
    if (isStaticPreview) { setStatus("static preview", "err"); return; }
    sendTurn();
  };

  var chatInput = document.getElementById("chatInput");
  chatInput.addEventListener("input", updateAtMenu);
  chatInput.addEventListener("keydown", function(e) {
    var menuOpen = !document.getElementById("atMenu").classList.contains("is-hidden");
    if (menuOpen && atMatches.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        atIndex = (atIndex + 1) % atMatches.length;
        updateAtMenu();
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        atIndex = (atIndex - 1 + atMatches.length) % atMatches.length;
        updateAtMenu();
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        pickAtMatch(atMatches[atIndex]);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        closeAtMenu();
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (!isStaticPreview) sendTurn();
    }
  });

  renderFileTree();
  renderChatList();
  renderActiveChatHeader();
  renderChatMessages();
  renderPreviewOrEdit();

  if (!isStaticPreview) {
    connectWs();
    loadFiles().catch(function(e) { setStatus(e.message, "err"); });
    loadChats();
    loadRunnerStatus();
    loadUsage();
    runnerPollTimer = setInterval(loadRunnerStatus, 15000);
  } else {
    setStatus("preview mode", "ok");
  }
})();
</script>
</body>
</html>
`;
