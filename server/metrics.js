"use strict";
/* عدّادات تشغيل في الذاكرة — بلا محتوى ولا معرّفات مستخدمين.
   تُعرض عبر GET /metrics?key=METRICS_KEY للمراقبة فقط. */
const counters = {
  http_requests: 0,
  http_4xx: 0,
  http_5xx: 0,
  messages: 0,
  ws_connections: 0,
  auth_failures: 0,
  devices_registered: 0,
  device_revocations: 0,
  rtc_configs: 0,
};

function inc(name, by = 1) {
  if (!(name in counters)) counters[name] = 0;
  counters[name] += by;
}

function snapshot() {
  return {
    ok: true,
    generated_at: new Date().toISOString(),
    uptime_seconds: Math.round(process.uptime()),
    counters: { ...counters },
  };
}

module.exports = { counters, inc, snapshot };
