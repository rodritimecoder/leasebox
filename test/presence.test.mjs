const BASE = process.env.LEASEBOX_URL ?? "http://127.0.0.1:8787";
const WS = `pres-${Date.now().toString(36)}`;
const WS_URL = BASE.replace(/^http/, "ws");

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

class Client {
  constructor(name) {
    this.name = name;
    this.messages = [];
    this.socket = new WebSocket(`${WS_URL}/v1/${WS}/presence?name=${name}`);
    this.socket.addEventListener("message", (event) => {
      this.messages.push(JSON.parse(event.data));
    });
  }

  open() {
    return new Promise((resolve, reject) => {
      this.socket.addEventListener("open", () => resolve());
      this.socket.addEventListener("error", reject);
    });
  }

  roster() {
    return this.messages.filter((m) => m.type === "roster").at(-1)?.members ?? [];
  }

  focus(path) {
    this.socket.send(JSON.stringify({ focus: path }));
  }

  close() {
    this.socket.close();
  }
}

const waitFor = async (predicate, timeoutMs = 10000, stepMs = 100) => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await predicate();
    if (value) return value;
    if (Date.now() > deadline) return null;
    await sleep(stepMs);
  }
};

const run = async () => {
  const page = await fetch(`${BASE}/`);
  const html = await page.text();
  check("presence page is served", page.status === 200 && html.includes("leasebox presence"), {
    status: page.status,
  });

  const a = new Client("alice");
  const b = new Client("bob");
  const c = new Client("carol");
  await Promise.all([a.open(), b.open(), c.open()]);

  const allThree = await waitFor(() => {
    const seen = [a, b, c].every((client) => client.roster().length === 3);
    return seen ? [a.roster(), b.roster(), c.roster()] : null;
  });
  check("all three clients see a roster of three", allThree !== null, {
    a: a.roster(),
    b: b.roster(),
    c: c.roster(),
  });
  check(
    "the roster carries names",
    allThree !== null && allThree[0].some((m) => m.name === "alice"),
    allThree?.[0],
  );

  const baseline = [a, b, c].map((client) => client.messages.length);
  await sleep(1200);
  const quiet = [a, b, c].map((client, i) => client.messages.length - baseline[i]);
  check("an idle roster sends nothing further", quiet.every((n) => n === 0), { quiet });

  const beforeFocus = [a, b, c].map((client) => client.messages.length);
  a.focus("notes/x.md");

  const focusSeen = await waitFor(() => {
    const member = b.roster().find((m) => m.name === "alice");
    return member?.focus === "notes/x.md" ? member : null;
  });
  check("a focus change reaches the other clients", focusSeen !== null, { b: b.roster() });

  const afterFocus = [a, b, c].map((client, i) => client.messages.length - beforeFocus[i]);
  check(
    "one focus change costs exactly one broadcast",
    afterFocus.every((n) => n === 1),
    { afterFocus },
  );

  a.close();
  const afterClose = await waitFor(() => {
    const len = b.roster().length;
    return len === 2 ? b.roster() : null;
  });
  check("closing a socket removes the member", afterClose !== null, { b: b.roster() });
  check(
    "the departed member is gone by name",
    afterClose !== null && !afterClose.some((m) => m.name === "alice"),
    afterClose,
  );

  const rest = await fetch(`${BASE}/v1/${WS}/presence`);
  const restBody = await rest.json();
  check(
    "the server holds the same roster over HTTP",
    rest.status === 200 && restBody.members.length === 2,
    restBody,
  );

  b.close();
  c.close();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
};

run().catch((err) => {
  console.error("harness error", err);
  process.exit(2);
});
