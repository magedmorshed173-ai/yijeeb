"use strict";
/* اختبار تكاملي حقيقي: تسجيل/دخول، جلسات، 2FA/TOTP ورموز الاسترداد، تغيير كلمة المرور */
const test = require("node:test");
const assert = require("node:assert");
const { before, after } = require("node:test");
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const PORT = 3217;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "yijeeb-auth-test-"));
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

/* TOTP محلي للاختبار (نفس خوارزمية auth.js) */
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function b32dec(s) {
  const x = String(s).replace(/=+$/, "").toUpperCase();
  let bits = 0, val = 0; const out = [];
  for (const c of x) {
    const i = B32.indexOf(c);
    if (i < 0) throw new Error("bad b32");
    val = (val << 5) | i; bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
function totp(secret, offset = 0) {
  const key = b32dec(secret);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + offset));
  const h = crypto.createHmac("sha1", key).update(buf).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

let token = "";
let secret = "";
let recovery = [];

before(async () => {
  child = spawn(process.execPath, [SERVER], {
    cwd: path.join(__dirname, ".."),
    env: { ...process.env, PORT: String(PORT), DATA_DIR: TMP, JWT_SECRET: "auth-test-secret-123", AGENTS_ENABLED: "0" },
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

test("تسجيل + جلسة واحدة", async () => {
  const r = await api("/api/auth/register", {
    body: { username: "alice_2fa", password: "secret123", publicKey: "A".repeat(80), locale: "ar" },
  });
  assert.equal(r.status, 200);
  assert.ok(r.data.token);
  assert.equal(r.data.user.totp_enabled, false);
  token = r.data.token;
  const s = await api("/api/auth/sessions", { method: "GET", token });
  assert.equal(s.status, 200);
  assert.equal(s.data.sessions.length, 1);
  assert.equal(s.data.sessions[0].current, true);
});

test("إبطال الجلسة الحالية يمنع الوصول فورًا", async () => {
  const s = await api("/api/auth/sessions", { method: "GET", token });
  const id = s.data.sessions[0].id;
  const d = await api("/api/auth/sessions/" + id, { method: "DELETE", token });
  assert.equal(d.status, 200);
  assert.equal(d.data.relogin, true);
  const me = await api("/api/auth/me", { method: "GET", token });
  assert.equal(me.status, 401);
});

test("دخول مجدد + تفعيل 2FA", async () => {
  const r = await api("/api/auth/login", { body: { username: "alice_2fa", password: "secret123" } });
  assert.equal(r.status, 200);
  token = r.data.token;
  const setup = await api("/api/auth/2fa/setup", { token });
  assert.equal(setup.status, 200);
  secret = setup.data.secret;
  assert.ok(secret.length >= 16);
  const code = totp(secret);
  const verify = await api("/api/auth/2fa/verify", { token, body: { code } });
  assert.equal(verify.status, 200);
  assert.equal(verify.data.ok, true);
  recovery = verify.data.recovery_codes;
  assert.equal(recovery.length, 8);
  // تفعيل 2FA يبطل الجلسة الحالية
  const me = await api("/api/auth/me", { method: "GET", token });
  assert.equal(me.status, 401);
});

test("الدخول بعد 2FA يتطلب رمزًا صحيحًا", async () => {
  const noCode = await api("/api/auth/login", { body: { username: "alice_2fa", password: "secret123" } });
  assert.equal(noCode.status, 200);
  assert.equal(noCode.data.totp_required, true);
  assert.equal(noCode.data.token, undefined);
  const bad = await api("/api/auth/login", { body: { username: "alice_2fa", password: "secret123", code: "000000" } });
  assert.equal(bad.status, 401);
  const ok = await api("/api/auth/login", { body: { username: "alice_2fa", password: "secret123", code: totp(secret) } });
  assert.equal(ok.status, 200);
  assert.ok(ok.data.token);
  token = ok.data.token;
  const s = await api("/api/auth/sessions", { method: "GET", token });
  assert.equal(s.data.sessions.length, 1);
  assert.equal(s.data.sessions[0].current, true);
});

test("رمز استرداد يعمل مرة واحدة فقط", async () => {
  const code = recovery[0];
  const ok = await api("/api/auth/login", { body: { username: "alice_2fa", password: "secret123", code } });
  assert.equal(ok.status, 200);
  const again = await api("/api/auth/login", { body: { username: "alice_2fa", password: "secret123", code } });
  assert.equal(again.status, 401);
});

test("تعطيل 2FA يتطلب كلمة المرور والرمز", async () => {
  const bad = await api("/api/auth/2fa/disable", { token, body: { password: "wrong", code: totp(secret) } });
  assert.equal(bad.status, 401);
  const ok = await api("/api/auth/2fa/disable", { token, body: { password: "secret123", code: totp(secret) } });
  assert.equal(ok.status, 200);
  const noCode = await api("/api/auth/login", { body: { username: "alice_2fa", password: "secret123" } });
  assert.equal(noCode.status, 200);
  assert.ok(noCode.data.token);
  token = noCode.data.token;
});

test("تغيير كلمة المرور يبطل كل الجلسات", async () => {
  const r = await api("/api/auth/change-password", { token, body: { oldPassword: "secret123", newPassword: "newsecret456" } });
  assert.equal(r.status, 200);
  assert.equal(r.data.relogin, true);
  const me = await api("/api/auth/me", { method: "GET", token });
  assert.equal(me.status, 401);
  const relogin = await api("/api/auth/login", { body: { username: "alice_2fa", password: "newsecret456" } });
  assert.equal(relogin.status, 200);
  assert.ok(relogin.data.token);
});

test("جلسة مُبطلة لا تعود في القائمة", async () => {
  const r = await api("/api/auth/login", { body: { username: "alice_2fa", password: "newsecret456" } });
  const t = r.data.token;
  const s = await api("/api/auth/sessions", { method: "GET", token: t });
  const other = s.data.sessions.find((x) => !x.current);
  if (other) {
    await api("/api/auth/sessions/" + other.id, { method: "DELETE", token: t });
    const again = await api("/api/auth/sessions", { method: "GET", token: t });
    assert.ok(!again.data.sessions.some((x) => x.id === other.id));
  }
});
