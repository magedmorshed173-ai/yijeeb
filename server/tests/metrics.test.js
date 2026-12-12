"use strict";
/* اختبار عدّادات المراقبة (P1-5) — بلا محتوى ولا معرّفات */
const test = require("node:test");
const assert = require("node:assert");
const { inc, snapshot } = require("../metrics");

test("العدادات تزيد وتُعرض لقطة منظمة", () => {
  const before = snapshot().counters.messages || 0;
  inc("messages", 2);
  inc("http_requests");
  const snap = snapshot();
  assert.equal(snap.ok, true);
  assert.ok(snap.generated_at);
  assert.equal(snap.counters.messages, before + 2);
  assert.ok(snap.counters.http_requests >= 1);
  assert.ok(typeof snap.uptime_seconds === "number");
});
