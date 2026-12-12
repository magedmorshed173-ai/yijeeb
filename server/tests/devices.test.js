"use strict";
/* اختبار تكاملي حقيقي: إدارة الأجهزة (WS-3.2) — تسجيل، ربط جلسات، فصل جهاز يبطل جلساته */
const test = require("node:test");
const assert = require("node:assert");
const { before, after } = require("node:test");
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const PORT = 3219;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "yijeeb-devices-test-"));
const SERVER = path.join(__dirname, "..", "server.js");
let child = null;
let logs = "";

function wait(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function waitHealth() {
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(BASE + "/health");
      if (r.ok) return;
    } catch { /* لم يبدأ بعد */ }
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

const PK = "A".repeat(80);

let t1 = "", t3 = "";

before(async () => {
  child = spawn(process.execPath, [SERVER], {
    cwd: path.join(__dirname, ".."),
    env: { ...process.env, PORT: String(PORT), DATA_DIR: TMP, JWT_SECRET: "devices-test-secret-123", AGENTS_ENABLED: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (d) => { logs += d; });
  child.stderr.on("data", (d) => { logs += d; });
  await waitHealth();
});

after(async () => {
  if (child) { try { child.kill("SIGTERM"); } catch { /* */ } await wait(300); }
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* */ }
});

test("التسجيل بجهاز يُنشئ صف جهاز حالي", async () => {
  const r = await api("/api/auth/register", {
    body: { username: "dev_alice", password: "secret123", publicKey: PK, locale: "ar",
      device: { id: "dev-alice-1", name: "Nexus", platform: "Android" } },
  });
  assert.equal(r.status, 200);
  t1 = r.data.token;
  const d = await api("/api/auth/devices", { method: "GET", token: t1 });
  assert.equal(d.status, 200);
  assert.equal(d.data.devices.length, 1);
  assert.equal(d.data.devices[0].id, "dev-alice-1");
  assert.equal(d.data.devices[0].name, "Nexus");
  assert.equal(d.data.devices[0].current, true);
});

test("دخول من نفس الجهاز: لا تكرار — وجلسة مرتبطة بالاسم", async () => {
  const r = await api("/api/auth/login", {
    body: { username: "dev_alice", password: "secret123", device: { id: "dev-alice-1", name: "Nexus 2", platform: "Android" } },
  });
  assert.equal(r.status, 200);
  const t2 = r.data.token;
  const d = await api("/api/auth/devices", { method: "GET", token: t2 });
  assert.equal(d.data.devices.length, 1);
  assert.equal(d.data.devices[0].name, "Nexus 2"); // آخر ظهور يُحدّث الاسم
  const s = await api("/api/auth/sessions", { method: "GET", token: t2 });
  assert.equal(s.data.sessions.length, 2);
  assert.ok(s.data.sessions.every((x) => x.device_name === "Nexus 2"));
});

test("جهاز ثانٍ يظهر في القائمة، والجلسة الحالية مختارة", async () => {
  const r = await api("/api/auth/login", {
    body: { username: "dev_alice", password: "secret123", device: { id: "dev-alice-2", name: "Laptop", platform: "Linux" } },
  });
  assert.equal(r.status, 200);
  t3 = r.data.token;
  const d = await api("/api/auth/devices", { method: "GET", token: t3 });
  assert.equal(d.data.devices.length, 2);
  const current = d.data.devices.find((x) => x.current);
  assert.ok(current && current.id === "dev-alice-2");
});

test("فصل الجهاز الأول يبطل جلساته كلّه فورًا ويحمي الجهاز الحالي", async () => {
  const del = await api("/api/auth/devices/dev-alice-1", { method: "DELETE", token: t3 });
  assert.equal(del.status, 200);
  assert.equal(del.data.relogin, false);
  const me1 = await api("/api/auth/me", { method: "GET", token: t1 });
  assert.equal(me1.status, 401); // جلسة التسجيل (الجهاز المفصول) ميتة
  const me3 = await api("/api/auth/me", { method: "GET", token: t3 });
  assert.equal(me3.status, 200);
  const d = await api("/api/auth/devices", { method: "GET", token: t3 });
  assert.equal(d.data.devices.length, 1);
  assert.equal(d.data.devices[0].id, "dev-alice-2");
});

test("جهاز مُفصول لا يُعاد إحياؤه بإعادة الدخول", async () => {
  const r = await api("/api/auth/login", {
    body: { username: "dev_alice", password: "secret123", device: { id: "dev-alice-1", name: "Nexus", platform: "Android" } },
  });
  assert.equal(r.status, 200); // الجلسة تعمل لكن دون جهاز
  const d = await api("/api/auth/devices", { method: "GET", token: r.data.token });
  assert.equal(d.data.devices.length, 1); // لم يُبعث dev-alice-1
  const s = await api("/api/auth/sessions", { method: "GET", token: r.data.token });
  assert.equal(s.data.sessions.find((x) => x.current).device_name, null);
});

test("فصل جهاز آخر غير موجود = 404، ومعرّف تالف يُتجاهل صامتًا", async () => {
  const nope = await api("/api/auth/devices/dev-nope", { method: "DELETE", token: t3 });
  assert.equal(nope.status, 404);
  const r = await api("/api/auth/register", {
    body: { username: "dev_carol", password: "secret123", publicKey: PK, device: { id: "x" } },
  });
  assert.equal(r.status, 200); // معرّف غير صالح = جلسة بلا جهاز، لا انهيار
  const d = await api("/api/auth/devices", { method: "GET", token: r.data.token });
  assert.equal(d.data.devices.length, 0);
});

test("حسابان على نفس الجهاز: صف لكل حساب (المفتاح الأساسي مزدوج)", async () => {
  const rb = await api("/api/auth/login", {
    body: { username: "dev_carol", password: "secret123", device: { id: "dev-alice-2", name: "Laptop", platform: "Linux" } },
  });
  assert.equal(rb.status, 200);
  const d = await api("/api/auth/devices", { method: "GET", token: rb.data.token });
  assert.equal(d.data.devices.length, 1);
  assert.equal(d.data.devices[0].id, "dev-alice-2");
  // أليس لم تتأثر: جهازها نفسه موجود لديها
  const da = await api("/api/auth/devices", { method: "GET", token: t3 });
  assert.equal(da.data.devices.length, 1);
  assert.equal(da.data.devices[0].current, true);
});
