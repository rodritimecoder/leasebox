export type MemberRole = "admin" | "builder" | "member" | "viewer";

export type MemberRecord = {
  id: string;
  name: string;
  role: MemberRole;
  tokenHash: string;
  createdAt: number;
  expiresAt: number | null;
};

export type MemberView = {
  id: string;
  name: string;
  role: MemberRole;
  createdAt: number;
  expiresAt: number | null;
  expired: boolean;
};

export type SlashCommand = {
  name: string;
  path: string;
  description: string;
};

export type WorkspaceContext = {
  instructionFiles: string[];
  dashboardPath: string | null;
  commands: SlashCommand[];
  starterPrompts: string[];
};

const VALID_ROLES = new Set<MemberRole>(["admin", "builder", "member", "viewer"]);
export const MEMBER_KEY_PREFIX = "mem:";
export const LINK_KEY_PREFIX = "link:";
export const LINKED_DIR = "_linked";

export type WorkspaceLink = {
  target: string;
  alias: string;
  createdAt: number;
};

const WORKSPACE_NAME_RE = /^[a-zA-Z0-9._-]{1,64}$/;
const RESERVED_ALIASES = new Set([".", "..", "_chats", "_linked"]);

export const isValidWorkspaceName = (value: string): boolean =>
  WORKSPACE_NAME_RE.test(value) &&
  value !== "." &&
  value !== ".." &&
  !value.includes("..") &&
  !value.startsWith("__");

export const isValidLinkAlias = (value: string): boolean =>
  WORKSPACE_NAME_RE.test(value) &&
  !value.includes("..") &&
  !value.startsWith("__") &&
  !RESERVED_ALIASES.has(value);

export const isMemberRole = (value: unknown): value is MemberRole =>
  typeof value === "string" && VALID_ROLES.has(value as MemberRole);

export const hashInviteToken = async (token: string): Promise<string> => {
  const bytes = new TextEncoder().encode(token);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
};

export const generateInviteToken = (): string => {
  const raw = new Uint8Array(24);
  crypto.getRandomValues(raw);
  return `lbx_${[...raw].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
};

export const toMemberView = (rec: MemberRecord, now = Date.now()): MemberView => ({
  id: rec.id,
  name: rec.name,
  role: rec.role,
  createdAt: rec.createdAt,
  expiresAt: rec.expiresAt,
  expired: rec.expiresAt !== null && rec.expiresAt <= now,
});

const INSTRUCTION_CANDIDATES = [
  "START HERE.md",
  "AGENTS.md",
  "CLAUDE.md",
  "CONTEXT.md",
  "README.md",
];

const DASHBOARD_CANDIDATES = [
  "index.html",
  "dashboard.html",
];

export const detectWorkspaceContext = (paths: string[]): WorkspaceContext => {
  const pathSet = new Set(paths);
  const instructionFiles = INSTRUCTION_CANDIDATES.filter((p) => pathSet.has(p));

  let dashboardPath: string | null = null;
  for (const candidate of DASHBOARD_CANDIDATES) {
    if (pathSet.has(candidate)) {
      dashboardPath = candidate;
      break;
    }
  }
  if (dashboardPath === null) {
    const htmlFiles = paths
      .filter((p) => p.toLowerCase().endsWith(".html") && !p.includes("/"))
      .sort();
    dashboardPath = htmlFiles[0] ?? null;
  }

  const commands: SlashCommand[] = [];
  for (const p of paths) {
    const m = /^(?:\.?commands)\/([^/]+)\.md$/i.exec(p);
    if (m && m[1]) {
      commands.push({
        name: m[1].toLowerCase().replace(/[^a-z0-9_-]/g, "-"),
        path: p,
        description: `Run workflow from ${p}`,
      });
    }
  }
  commands.sort((a, b) => a.name.localeCompare(b.name));

  const starterPrompts = [
    "Summarize this workspace",
    instructionFiles.length > 0
      ? `Read ${instructionFiles[0]} and tell me what to look at first`
      : "What should I look at first?",
    "Draft a plan for the next change",
    ...commands.slice(0, 2).map((c) => `/${c.name}`),
  ];

  return {
    instructionFiles,
    dashboardPath,
    commands,
    starterPrompts,
  };
};
