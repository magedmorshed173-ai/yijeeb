"use strict";
/* اختبار وحدة: اعتماديات TURN REST الدورية (server/rtc.js) */
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");
const { turnCredentials, iceServersFromEnv } = require("../rtc");

test("التوقيع يطابق HMAC-SHA1 بالصيغة التي يتوقعها coturn", () => {
  const secret = "unit-test-turn-secret-0123456789abcdef";
  const now = 1_700_000_000_000;
  const ttl = 3600;
  const c = turnCredentials(secret, 42, ttl, now);
  const expectedExpiry = Math.floor(now / 1000) + ttl;
  assert.equal(c.username, `${expectedExpiry}:42`);
  const expected = crypto.createHmac("sha1", secret).update(c.username).digest("base64");
  assert.equal(c.credential, expected);
  assert.equal(c.expiresAt, expectedExpiry * 1000);
});

test("حدود الصلاحية: قصص صغيرة/كبيرة إلى 300..86400", () => {
  const secret = "unit-test-turn-secret-0123456789abcdef";
  const now = 1_700_000_000_000;
  const lo = turnCredentials(secret, 1, 10, now);
  const hi = turnCredentials(secret, 1, 999_999, now);
  assert.equal(Math.floor(lo.expiresAt / 1000) - Math.floor(now / 1000), 300);
  assert.equal(Math.floor(hi.expiresAt / 1000) - Math.floor(now / 1000), 86_400);
});

test("سر مختلف = اعتماديات مختلفة؛ وسر ضعيف مرفوض", () => {
  const now = Date.now();
  const a = turnCredentials("secret-aaaaaaaaaaaaaaaaaaaa", 7, 600, now);
  const b = turnCredentials("secret-bbbbbbbbbbbbbbbbbbbb", 7, 600, now);
  assert.notEqual(a.credential, b.credential);
  assert.throws(() => turnCredentials("short", 7, 600, now));
});

function withEnv(overrides, fn) {
  const saved = {};
  const keys = ["RTC_STUN", "RTC_TURN", "RTC_TURN_SECRET", "RTC_TURN_USERNAME", "RTC_TURN_CREDENTIAL"];
  for (const k of keys) { saved[k] = process.env[k]; delete process.env[k]; }
  Object.assign(process.env, overrides);
  try { fn(); } finally { for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } }
}

test("iceServersFromEnv: الدوران/الثابت/stun-only", () => {
  withEnv({ RTC_TURN: "turn:t.example.com:3478?transport=udp", RTC_TURN_SECRET: "env-secret-0123456789abcdef" }, () => {
    const r = iceServersFromEnv(99);
    assert.equal(r.mode, "turn-ephemeral");
    assert.equal(r.iceServers.length, 2);
    assert.ok(r.iceServers[1].username.endsWith(":99"));
    assert.ok(r.iceServers[1].credential.length > 0);
  });
  withEnv({ RTC_TURN: "turn:t.example.com:3478", RTC_TURN_USERNAME: "static-u", RTC_TURN_CREDENTIAL: "static-p" }, () => {
    const r = iceServersFromEnv(99);
    assert.equal(r.mode, "turn-static");
    assert.equal(r.iceServers[1].username, "static-u");
  });
  withEnv({}, () => {
    const r = iceServersFromEnv(99);
    assert.equal(r.mode, "stun-only");
    assert.equal(r.iceServers.length, 1);
    assert.equal(r.iceServers[0].urls.length, 1);
  });
});
