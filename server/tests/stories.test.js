"use strict";
/* اختبار تكاملي: قصص E2EE بجمهور مغلق (H-04 الجذري) — مفاتيح مغلّفة لكل مستلم */
const test = require("node:test");
const assert = require("node:assert");
const { before, after } = require("node:test");
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const PORT = 3220;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "yijeeb-stories-test-"));
let child = null;
let logs = "";

function wait(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function waitHealth() {
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(BASE + "/health"); if (r.ok) return; } catch { /* */ }
    await wait(100);
  }
  throw new Error("server did not start\n" + logs);
}

async function api(p, { method = "POST", token = null, body = null } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = "Bearer " + token;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const data = await r.json().catch(() => ({}));
  return { status: r.status, data };
}

let A = null, B = null, C = null; // {token, id}

before(async () => {
  child = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
    cwd: path.join(__dirname, ".."),
    env: { ...process.env, PORT: String(PORT), DATA_DIR: TMP, JWT_SECRET: "stories-test-secret", AGENTS_ENABLED: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (d) => { logs += d; });
  child.stderr.on("data", (d) => { logs += d; });
  await waitHealth();
  const mk = async (name) => {
    const r = await api("/api/auth/register", { body: { username: name, password: "secret123", publicKey: name.toUpperCase().padEnd(80, "X") } });
    assert.equal(r.status, 200);
    return { token: r.data.token, id: r.data.user.id };
  };
  A = await mk("story_a");
  B = await mk("story_b");
  C = await mk("story_c");
  const conv = await api("/api/conversations", {
    token: A.token,
    body: { type: "dm", members: ["story_b"] },
  });
  assert.equal(conv.status, 200);
});

after(async () => {
  if (child) { try { child.kill("SIGTERM"); } catch { /* */ } await wait(300); }
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* */ }
});

const wrappedFor = (...users) => users.map((u) => ({ userId: u.id, wrapped_key: "W" + u.id, iv: "IV" + u.id }));

test("قصة بلا مفاتيح مغلّفة تُرفض (H-04)", async () => {
  const r = await api("/api/stories", { token: A.token, body: { ciphertext: "CT", iv: "IV", type: "text" } });
  assert.equal(r.status, 400);
  assert.ok(r.data.error.includes("wrapped"));
});

test("قصة بجمهور مغلق: المؤلف والمستلم يملكان المفتاح، والغريب لا يرى شيئًا", async () => {
  const post = await api("/api/stories", {
    token: A.token,
    body: { ciphertext: "CT", iv: "IV", type: "text", wrapped: wrappedFor(A, B) },
  });
  assert.equal(post.status, 200);
  assert.equal(post.data.audience, 2);

  const asA = await api("/api/stories", { method: "GET", token: A.token });
  assert.equal(asA.data.stories.length, 1);
  assert.equal(asA.data.stories[0].userId, A.id);
  assert.equal(asA.data.stories[0].wrappedKey, "W" + A.id);
  assert.ok(asA.data.stories[0].authorPublicKey);

  const asB = await api("/api/stories", { method: "GET", token: B.token });
  assert.equal(asB.data.stories.length, 1);
  assert.equal(asB.data.stories[0].wrappedKey, "W" + B.id);

  const asC = await api("/api/stories", { method: "GET", token: C.token });
  assert.equal(asC.data.stories.length, 0); // لا قصة ولا مفتاح لخارج الدائرة
});

test("مفتاح لخارج الجمهور يُفلتر — وقصة بلا مفاتيح صالحة تُرفض", async () => {
  const post = await api("/api/stories", {
    token: A.token,
    body: { ciphertext: "CT2", iv: "IV2", type: "text", wrapped: wrappedFor(C) },
  });
  assert.equal(post.status, 400);
  assert.ok(post.data.error.includes("no valid"));
  const list = await api("/api/stories", { method: "GET", token: A.token });
  assert.equal(list.data.stories.filter((s) => s.ciphertext === "CT2").length, 0);
});

test("لا تسريب: ناتج القصص لا يحوي مفاتيح غير صاحب الطلب", async () => {
  const asB = await api("/api/stories", { method: "GET", token: B.token });
  const raw = JSON.stringify(asB.data);
  assert.ok(!raw.includes('"W' + A.id + '"'));
  assert.ok(!raw.includes('"W' + C.id + '"'));
});
