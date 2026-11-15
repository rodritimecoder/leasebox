import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const ACCOUNT = process.env.CF_ACCOUNT ?? "";
const SCRIPT = process.env.CF_SCRIPT ?? "leasebox";
const WORKER_URL = (process.env.WORKER_URL ?? "http://127.0.0.1:8787").replace(/\/+$/, "");
const TOKEN = process.env.LEASEBOX_TOKEN ?? "";
const FREE_WORKER_REQUESTS_PER_DAY = 100_000;
const FREE_DO_REQUESTS_PER_DAY = 100_000;

if (!ACCOUNT) {
  console.error("Set CF_ACCOUNT=<your-cloudflare-account-id> before running npm run usage.");
  process.exit(2);
}

const token = () => {
  if (process.env.CLOUDFLARE_API_TOKEN) return process.env.CLOUDFLARE_API_TOKEN;
  const path = join(homedir(), ".config/cloudflare/config/default.json");
  return JSON.parse(readFileSync(path, "utf8")).oauth_token;
};

const startOfDay = () => {
  const now = new Date();
  return `${now.toISOString().slice(0, 10)}T00:00:00Z`;
};

const query = async (variables) => {
  const body = {
    query: `query($acct: String!, $gte: Time, $lt: Time) {
      viewer {
        accounts(filter: {accountTag: $acct}) {
          workersInvocationsAdaptive(
            limit: 100,
            filter: {scriptName: "${SCRIPT}", datetime_geq: $gte, datetime_lt: $lt}
          ) {
            sum { requests errors subrequests }
            dimensions { scriptName date }
          }
        }
      }
    }`,
    variables,
  };
  const res = await fetch("https://api.cloudflare.com/client/v4/graphql", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token()}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  if (json.errors) throw new Error(json.errors.map((e) => e.message).join("; "));
  return json.data.viewer.accounts[0].workersInvocationsAdaptive;
};

const workerUsage = async () => {
  try {
    const headers = TOKEN ? { authorization: `Bearer ${TOKEN}` } : {};
    const res = await fetch(`${WORKER_URL}/v1/__usage`, { headers });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
};

const pct = (used, cap) => ((used / cap) * 100).toFixed(2);

const rows = await query({
  acct: ACCOUNT,
  gte: startOfDay(),
  lt: new Date(Date.now() + 86_400_000).toISOString().slice(0, 19) + "Z",
});

const totals = rows.reduce(
  (acc, row) => ({
    requests: acc.requests + row.sum.requests,
    errors: acc.errors + row.sum.errors,
    subrequests: acc.subrequests + row.sum.subrequests,
  }),
  { requests: 0, errors: 0, subrequests: 0 },
);

const billable = totals.requests + totals.subrequests;

console.log(`Cloudflare actual usage for "${SCRIPT}" today (UTC)`);
console.log(`  worker requests   ${totals.requests.toString().padStart(8)}  ${pct(totals.requests, FREE_WORKER_REQUESTS_PER_DAY)}% of the ${FREE_WORKER_REQUESTS_PER_DAY.toLocaleString()}/day free ceiling`);
console.log(`  subrequests       ${totals.subrequests.toString().padStart(8)}  ${pct(totals.subrequests, FREE_DO_REQUESTS_PER_DAY)}% of the ${FREE_DO_REQUESTS_PER_DAY.toLocaleString()}/day DO free ceiling`);
console.log(`  billable total    ${billable.toString().padStart(8)}  ${pct(billable, FREE_WORKER_REQUESTS_PER_DAY)}% of the request ceiling`);
console.log(`  errors            ${totals.errors.toString().padStart(8)}`);

const usage = await workerUsage();
if (usage === null) {
  console.log("\n(worker self-report unavailable — the deployed build predates the guardrail endpoint)");
} else {
  console.log("\nWorker self-report (account-wide, resets at 00:00 UTC)");
  const { account, workspace, limits } = usage;
  console.log(`  writes            ${account.writes.toString().padStart(8)}  / ${limits.maxDailyWrites}`);
  console.log(`  reads             ${account.reads.toString().padStart(8)}  / ${limits.maxDailyReads}`);
  console.log(`  ws messages       ${account.messages.toString().padStart(8)}  / ${limits.maxDailyMessages}`);
  console.log(`  r2 bytes          ${account.r2Bytes.toString().padStart(8)}  / ${limits.maxR2Bytes}`);
  console.log(`  r2 files          ${account.r2Files.toString().padStart(8)}`);
  console.log(`  workspace bytes   ${workspace.bytes.toString().padStart(8)}  / ${limits.maxWorkspaceBytes}`);
}

const over = billable > FREE_WORKER_REQUESTS_PER_DAY * 0.8;
console.log(over ? "\nWARNING: above 80% of the free ceiling" : "\nWithin the free tier.");
process.exit(over ? 1 : 0);
