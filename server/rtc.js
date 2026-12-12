"use strict";
// ===== WebRTC TURN — اعتماد TURN REST API الدورية (RFC مطابق لسلوك coturn use-auth-secret) =====
// الخادم يوقّع اسم مستخدم مؤقت بـ HMAC-SHA1(سر TURN) — لا سر TURN يصل للعميل أبدًا،
// ولا اعتماديات ثابتة طويلة العمر. coturn يتحقق من التوقيع نفسه عبر --use-auth-secret.
const crypto = require("crypto");

// تحذير إعداد ناقص — مرة واحدة فقط لكل عملية (وليس لكل طلب)
let warnedNoTurnCreds = false;
function warnMissingTurnCreds() {
  if (warnedNoTurnCreds) return;
  warnedNoTurnCreds = true;
  console.warn("[rtc] RTC_TURN مضبوط بلا RTC_TURN_SECRET ولا RTC_TURN_USERNAME/CREDENTIAL — سيُخدَم STUN فقط. أكمل الإعداد وفق docs/deploy.md §6");
}

/**
 * اعتماديات مؤقتة لمستخدم واحد.
 * username = "<unix-expiry>:<userId>"  (الصيغة التي يتوقعها coturn)
 * credential = base64(HMAC-SHA1(secret, username))
 * @returns {{username: string, credential: string, expiresAt: number}}
 */
function turnCredentials(secret, userId, ttlSeconds, now = Date.now()) {
  if (typeof secret !== "string" || secret.length < 16) throw new Error("weak turn secret");
  const ttl = Math.min(Math.max(Math.floor(Number(ttlSeconds) || 3600), 300), 86400);
  const expiry = Math.floor(now / 1000) + ttl;
  const username = `${expiry}:${userId}`;
  const credential = crypto.createHmac("sha1", secret).update(username).digest("base64");
  return { username, credential, expiresAt: expiry * 1000 };
}

/** iceServers من البيئة — مشترك بين مسار الدوران ومسار الثابت */
function iceServersFromEnv(userId) {
  const stun = (process.env.RTC_STUN || "stun:stun.cloudflare.com:3478")
    .split(",").map((s) => s.trim()).filter(Boolean);
  const iceServers = [{ urls: stun }];
  const turn = (process.env.RTC_TURN || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!turn.length) return { iceServers, mode: "stun-only" };

  // المسار المفضل: اعتماديات دورية موقّعة بسر TURN (تتطابق مع coturn use-auth-secret)
  if (process.env.RTC_TURN_SECRET) {
    const ttl = Math.min(Math.max(Number(process.env.RTC_TURN_TTL) || 21600, 300), 86400);
    const { username, credential, expiresAt } = turnCredentials(process.env.RTC_TURN_SECRET, userId, ttl);
    iceServers.push({ urls: turn, username, credential });
    return { iceServers, mode: "turn-ephemeral", expiresAt };
  }
  // البديل: اعتماديات ثابتة من البيئة (أضعف — تُترك للتوافق)
  if (process.env.RTC_TURN_USERNAME && process.env.RTC_TURN_CREDENTIAL) {
    iceServers.push({
      urls: turn,
      username: process.env.RTC_TURN_USERNAME,
      credential: process.env.RTC_TURN_CREDENTIAL,
    });
    return { iceServers, mode: "turn-static" };
  }
  warnMissingTurnCreds();
  return { iceServers, mode: "stun-only" };
}

module.exports = { turnCredentials, iceServersFromEnv };
