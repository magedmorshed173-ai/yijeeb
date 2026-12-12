const $ = (id) => document.getElementById(id);
const state = {
  token: localStorage.getItem("yijeeb_token"),
  user: null,
  socket: null,
  myKeys: null,
  convs: [],
  activeConv: null,
  activeKey: null,
  activeKeyVersion: 1,
  envCache: new Map(),
  online: new Set(),
  replyTo: null,
  locale: localStorage.getItem("yijeeb_locale") || "ar",
  keyWrapSynced: false, // WS-3.2b: مزامنة تغليفات المفاتيح — مرة واحدة لكل جلسة
  keyTransferDone: false, // WS-3.2b: هذا الجهاز استلم مفاتيح الحساب من جهاز آخر
  ratchetReady: false, // WS-3.4: خيط الرتشة للمحادثة الحالية جاهز للإرسال
};
// WS-X: بدل كشف window.state الكامل — واجهة قراءة فقط بحقول مسموحة تحديدًا.
// الوحدات الأولى-party (assistant/agents) بحاجة فعلية إلى مفاتيح التشفير لتشفير
// المسودة من الجهاز؛ التوكن مستبعد صراحة من الواجهة (مصدره localStorage فقط)،
// والخط الدفاعي الحقيقي ضد أي سكربت غريب هو CSP بلا unsafe-inline ولا origins خارجية.
window.state = new Proxy({}, {
  get(_, k) {
    switch (k) {
      case "locale": case "user": case "convs": case "online":
      case "activeConv": case "activeKey": case "activeKeyVersion":
      case "socket": case "myKeys": case "ratchetReady":
        return state[k];
      default:
        return undefined; // token وأي شيء آخر: غير مكشوف عبر window
    }
  },
});
// علم جاهزية بلا بيانات حساسة — لاختبارات E2E
window.__ready = { conv: false, key: false, socket: false };
applyI18n(state.locale);
document.documentElement.dataset.theme = localStorage.getItem("yijeeb_theme") || "dark";

// ===== IndexedDB =====
async function idbPut(key, val) {
  return new Promise((res, rej) => {
    const req = indexedDB.open("yijeeb", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("kv");
    req.onsuccess = () => {
      const tx = req.result.transaction("kv", "readwrite");
      tx.objectStore("kv").put(val, key);
      tx.oncomplete = res;
      tx.onerror = () => rej(tx.error);
    };
    req.onerror = () => rej(req.error);
  });
}
async function idbGet(key) {
  return new Promise((res, rej) => {
    const req = indexedDB.open("yijeeb", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("kv");
    req.onsuccess = () => {
      const tx = req.result.transaction("kv", "readonly");
      const g = tx.objectStore("kv").get(key);
      g.onsuccess = () => res(g.result);
      g.onerror = () => rej(g.error);
    };
    req.onerror = () => rej(req.error);
  });
}

// ===== API =====
async function api(path, opts = {}) {
  const headers = { "Content-Type": "application/json", ...(opts.headers || {}) };
  if (state.token) headers.Authorization = "Bearer " + state.token;
  const r = await fetch(path, { ...opts, headers });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
  return data;
}

// ===== helpers =====
const AV_COLORS = ["#0D9488", "#0F766E", "#115e59", "#14b8a6", "#0d7490", "#047857", "#0f766e", "#025e56"];
function avColor(name) {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return AV_COLORS[h % AV_COLORS.length];
}
function makeAvatar(name, sm) {
  const d = document.createElement("div");
  d.className = "avatar" + (sm ? " sm" : "");
  d.style.background = avColor(name);
  d.textContent = (name || "?").slice(0, 2).toUpperCase();
  return d;
}
function fmtTime(ts) {
  return new Date(ts).toLocaleTimeString(state.locale, { hour: "2-digit", minute: "2-digit" });
}
function fmtSize(b) {
  if (b < 1024) return b + " B";
  if (b < 1024 * 1024) return (b / 1024).toFixed(1) + " KB";
  return (b / 1024 / 1024).toFixed(1) + " MB";
}
function fmtDur(s) { return Math.floor(s / 60) + ":" + String(Math.round(s % 60)).padStart(2, "0"); }
function mkEl(tag, cls, txt) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (txt !== undefined) e.textContent = txt;
  return e;
}
// QR محلي (المكتبة في /vendor/qrcode.js) — بلا خدمات خارجية
function qrDataUrl(text, size = 200) {
  try {
    if (typeof qrcode !== "function") return "";
    const qr = qrcode(0, "M");
    qr.addData(String(text));
    qr.make();
    const count = qr.getModuleCount();
    const cell = Math.max(2, Math.floor(size / count));
    const px = cell * count;
    const canvas = document.createElement("canvas");
    canvas.width = px; canvas.height = px;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, px, px);
    ctx.fillStyle = "#042F2E";
    for (let y = 0; y < count; y++) {
      for (let x = 0; x < count; x++) {
        if (qr.isDark(y, x)) ctx.fillRect(x * cell, y * cell, cell, cell);
      }
    }
    return canvas.toDataURL("image/png");
  } catch { return ""; }
}
function formatSafety(hex) {
  const s = String(hex || "");
  return s ? s.slice(0, 40).toUpperCase().match(/.{1,5}/g).join(" ") : "—";
}
function urlB64ToUint8Array(b64) {
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  const base64 = (b64 + pad).replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
}
function trError(m) {
  const map = {
    "wrong credentials": "errWrongCreds", "username taken": "errNameTaken",
    "too many attempts": "errMany", "unauthorized": "errSession",
    "invalid 2fa code": "twoFaWrong", "2FA already enabled": "twoFaAlready",
    "run setup first": "twoFaSetupFirst", "2FA not enabled": "twoFaNotEnabled",
    "session not found": "sessionNotFound",
  };
  if (map[m]) return t(map[m]);
  if (m.includes("bad username")) return t("errName");
  if (m.includes("bad password")) return t("errPass");
  return m;
}

// ===== envelope E2EE =====
// WS-3.4: محادثات DM تُغلّف عبر Double Ratchet (سرية أمامية) — الخادم ينقل
// الحمولة معتمًا؛ الترويسة داخل حقل النص بشكل JSON{v:2}، والباقي بالمسار القديم.
function ratchetSKFor(conv) {
  return YijCrypto.deriveSharedBits(state.myKeys.privateKey, conv.peerPublicKey);
}
function myThreadId() { return ensureDeviceId(); }

// يبني خيط الجهاز المحلي عند فتح DM — يُنشأ مرة واحدة ويُخزّن محليًا فقط
async function ensureRatchetThreads(conv) {
  if (!conv || conv.type !== "dm" || !conv.peerPublicKey || !state.myKeys || typeof YijRatchet === "undefined") return false;
  try {
    const sk = await ratchetSKFor(conv);
    let mine = YijRatchet.loadState(conv.id, myThreadId());
    if (!mine) {
      mine = await YijRatchet.initInitiator(sk, conv.peerPublicKey);
      YijRatchet.saveState(conv.id, myThreadId(), mine);
    }
    YijRatchet.trimThreads(conv.id, [myThreadId()]);
    return true;
  } catch (e) { console.error("ratchet init:", e); return false; }
}

async function sealRatchet(conv, obj) {
  const st = YijRatchet.loadState(conv.id, myThreadId());
  if (!st || !YijRatchet.canSend(st)) return null;
  const wire = await YijRatchet.ratchetEncrypt(st, myThreadId(), JSON.stringify(obj), String(conv.id));
  YijRatchet.saveState(conv.id, myThreadId(), st);
  // سجل المرسل: مفتاح هذه الرسالة محليًا فقط — لفك صدى رسالتك وتاريخك بعد التحديث.
  // لا يُرسل عبر الشبكة ولا يظهر في الحاوية المُرمّزة؛ الحد يمنع نمو المخزن بلا سقف.
  try {
    const k = `yijeeb-dr-mk:${conv.id}`;
    const log = JSON.parse(localStorage.getItem(k) || "[]");
    log.push({ t: wire.t, n: wire.rh.n, dh: wire.rh.dh, mk: wire.mk });
    while (log.length > 300) log.shift();
    localStorage.setItem(k, JSON.stringify(log));
  } catch { /* سجل اختياري — فشله لا يمنع الإرسال */ }
  // الحاوية الخارجية: JSON{v:2,w} مُرمّز base64 (بلا mk أبدًا) — b64 على بايتات لا سلسلة
  const container = JSON.stringify({ v: 2, w: { t: wire.t, rh: wire.rh, ct: wire.ct, iv: wire.iv } });
  return { ciphertext: YijCrypto.b64(new TextEncoder().encode(container)), iv: wire.iv };
}

// فك رسالة أرسلتها أنت (صدى أو تاريخ) من سجل المرسل المحلي — لا يمس حالة الرتشة إطلاقًا
async function openOwnRatchet(m, wire) {
  const conv = state.activeConv;
  if (!conv || typeof YijRatchet === "undefined") return null;
  try {
    const k = `yijeeb-dr-mk:${conv.id}`;
    const log = JSON.parse(localStorage.getItem(k) || "[]");
    const hit = log.find((e) => e.t === wire.t && e.n === wire.rh.n && e.dh === wire.rh.dh);
    if (!hit) return null;
    const pt = await YijRatchet.decryptWithStoredMk(hit.mk, wire.ct, wire.iv, String(conv.id), wire.rh);
    return JSON.parse(pt);
  } catch (e) {
    console.warn("own ratchet decrypt failed:", e && e.message);
    return null;
  }
}

// سجل الاستلام المحلي: مفاتيح الرسائل المستلمة (مغطاة بسقف) — يسمح بإعادة فك
// التاريخ بعد التحديث دون إعادة استهلاك سلاسل الرتشة (إعادة تشغيل آمنة)
function recvLogKey(convId) { return `yijeeb-dr-rk:${convId}`; }
function recvLogGet(convId) {
  try { return JSON.parse(localStorage.getItem(recvLogKey(convId)) || "[]"); } catch { return []; }
}
function recvLogPush(convId, entry) {
  try {
    const log = recvLogGet(convId);
    log.push(entry);
    while (log.length > 300) log.shift();
    localStorage.setItem(recvLogKey(convId), JSON.stringify(log));
  } catch { /* سجل اختياري */ }
}

async function openRatchet(m, wire) {
  const conv = state.activeConv;
  if (!conv || conv.type !== "dm" || !state.myKeys || typeof YijRatchet === "undefined") return null;
  if (m.conversationId != null && String(m.conversationId) !== String(conv.id)) return null;
  try {
    // إعادة تشغيل (تاريخ/تحديث): مفتاح مستلم سابقًا موجود في السجل → فك مباشر بلا مساس بالسلاسل
    const hit = recvLogGet(conv.id).find((e) => e.t === wire.t && e.n === wire.rh.n && e.dh === wire.rh.dh);
    if (hit) {
      const pt = await YijRatchet.decryptWithStoredMk(hit.mk, wire.ct, wire.iv, String(conv.id), wire.rh);
      return JSON.parse(pt);
    }
    const sk = await ratchetSKFor(conv);
    let st = YijRatchet.loadState(conv.id, wire.t);
    if (!st) {
      st = await YijRatchet.initResponder(sk, state.myKeys);
    }
    const out = {};
    const pt = await YijRatchet.ratchetDecrypt(st, wire.t, wire.rh, wire.ct, wire.iv, String(conv.id), out);
    YijRatchet.saveState(conv.id, wire.t, st);
    if (out.mk) recvLogPush(conv.id, { t: wire.t, n: wire.rh.n, dh: wire.rh.dh, mk: out.mk });
    return JSON.parse(pt);
  } catch (e) {
    console.warn("ratchet decrypt failed:", e && e.message);
    return null;
  }
}

// WS-X: ربط الغلاف بسياقه — يمنع على الخادم إعادة إرسال رسالة قديمة أو نقلها
// بين محادثة/مرسل/إصدار مفتاح مختلف (تم يفك الغلاف فورًا عند العبث)
function legacyAad(m) {
  const conv = state.activeConv;
  if (!conv || !state.user) return null;
  const parts = [
    "conv:" + conv.id,
    "snd:" + (m.senderId != null ? m.senderId : ""),
    "kv:" + (m.keyVersion != null ? m.keyVersion : 1),
    "t:" + (m.type || "text"),
  ];
  return "yijeeb-v2|" + parts.join("|");
}

async function sealEnvelope(obj, type = "text") {
  const conv = state.activeConv;
  if (state.ratchetReady && conv && conv.type === "dm") {
    try {
      const sealed = await sealRatchet(conv, obj);
      if (sealed) return sealed;
    } catch (e) {
      // فشل الرتشة لا يمنع الإرسال — سقوط آمن للمسار الثابت
      console.warn("ratchet seal failed, legacy fallback:", e && e.message);
    }
  }
  const aad = conv && state.user
    ? "yijeeb-v2|conv:" + conv.id + "|snd:" + state.user.id + "|kv:" + (conv.type === "dm" ? 1 : (state.activeKeyVersion || 1)) + "|t:" + type
    : null;
  return YijCrypto.encrypt(state.activeKey, JSON.stringify(obj), aad);
}
async function openEnvelope(m) {
  if (state.envCache.has(m.id)) return state.envCache.get(m.id);
  // WS-3.4: نميّز رسائل الرتشة دون أي فك — حقل النص المعتم هو base64(JSON{v:2})
  try {
    const outer = JSON.parse(new TextDecoder().decode(YijCrypto.unb64(m.ciphertext)));
    if (outer && outer.v === 2 && outer.w && outer.w.rh) {
      // رسالتي أنا → سجل المرسل المحلي؛ رسالة الطرف → حالة الرتشة.
      // التمييز بمعرّف الخيط نفسه (t = جهازي) يحمي من صدى التعديلات (بلا senderId)
      // الذي كان سيخطو رتشة جهاز الطرف خطأً فيُفسد جلستها.
      const isMine = (m.senderId != null && state.user && m.senderId === state.user.id) || outer.w.t === myThreadId();
      const env = isMine ? await openOwnRatchet(m, outer.w) : await openRatchet(m, outer.w);
      if (env) state.envCache.set(m.id, env);
      return env;
    }
  } catch { /* ليس شكل رتشة — مسار قديم */ }
  if (!state.activeKey) return null;
  // WS-X: رسائل جديدة مربوطة بـ AAD — القديمة تُفك بلا AAD (توافق تاريخي)
  const aad = legacyAad(m);
  try {
    const env = JSON.parse(await YijCrypto.decrypt(state.activeKey, m.ciphertext, m.iv, aad));
    state.envCache.set(m.id, env);
    return env;
  } catch {
    if (!aad) return null;
  }
  try {
    const env = JSON.parse(await YijCrypto.decrypt(state.activeKey, m.ciphertext, m.iv));
    state.envCache.set(m.id, env);
    return env;
  } catch { return null; }
}

// ===== هوية الجهاز (WS-3.2 مزامنة الأجهزة) =====
// معرّف ثابت لكل متصفح يُستخدم لتسجيل الجهاز وإدارته (عرض/فصل) في لوحة الأمان.
function ensureDeviceId() {
  let d = localStorage.getItem("yijeeb_device");
  if (!d) {
    d = (crypto.randomUUID ? crypto.randomUUID() : "d" + Date.now().toString(36) + Math.random().toString(36).slice(2, 10)).replace(/[^A-Za-z0-9_-]/g, "");
    localStorage.setItem("yijeeb_device", d);
  }
  return d;
}
function deviceLabel() {
  const ua = navigator.userAgent || "";
  const browser = /Edg\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "";
  const os = /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iOS" : /Windows/.test(ua) ? "Windows" : /Mac OS/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : "";
  return [browser, os].filter(Boolean).join(" · ") || "Web";
}
// WS-3.2b: زوج مفاتيح للجهاز نفسه — مستقل عن هوية الحساب، يبقى محليًا في
// IndexedDB ولا يغادر المتصفح. مفتاحه العام يسجّل لدى الخادم ليُستخدم مقام
// تغليف مفاتيح الحساب بين أجهزة المالك (النقل من جهاز إلى جهاز).
async function ensureDeviceKeypair() {
  let kp = null;
  try { kp = await idbGet("deviceKeypair"); } catch { /* */ }
  if (!kp || !kp.publicKey || !kp.privateKey) {
    try { kp = await YijCrypto.genKeypair(); await idbPut("deviceKeypair", kp); }
    catch { return null; }
  }
  return kp;
}
async function devicePayload() {
  const kp = await ensureDeviceKeypair();
  return { id: ensureDeviceId(), name: deviceLabel(), platform: (navigator.platform || "").slice(0, 40), public_key: kp ? kp.publicKey : null };
}

// WS-3.2b (المرسل): يغلّف مفاتيح الحساب إلى كل جهاز آخر مسجّل للمالك.
// الحمولة معتمة للمخدم: ECDH(جهاز المرسل، جهاز المستقبل) + AES-GCM.
async function syncDeviceKeys() {
  if (!state.myKeys || state.keyWrapSynced) return;
  try {
    const devKp = await ensureDeviceKeypair();
    if (!devKp) return;
    const { devices } = await api("/api/auth/devices");
    const targets = (devices || []).filter((d) => !d.current && d.device_public_key);
    for (const d of targets) {
      const payload = await YijCrypto.wrapForDevice(devKp.privateKey, devKp.publicKey, d.device_public_key, JSON.stringify(state.myKeys));
      await api("/api/auth/devices/key-wrap", { method: "POST", body: JSON.stringify({ deviceId: d.id, fromDeviceId: ensureDeviceId(), payload }) });
    }
    if (targets.length) state.keyWrapSynced = true;
  } catch { /* النقل ليس شرطًا للعمل — رمز الاستعادة يبقى المسار الاحتياطي */ }
}

// WS-3.2b (المستقبل): يفكّ مفاتيح الحساب المغلّفة لهذا الجهاز — بدل مطالبة
// رمز الاستعادة. يُرفض أي شيء لا يطابق المفتاح العام للهوية على الخادم.
async function tryDeviceKeyTransfer(serverPk) {
  if (!serverPk) return false;
  try {
    const devKp = await ensureDeviceKeypair();
    if (!devKp) return false;
    const r = await api("/api/auth/devices/key-wrap", { method: "GET" }).catch(() => null);
    if (!r || !r.payload) return false;
    const keys = JSON.parse(await YijCrypto.unwrapFromDevice(r.payload, devKp.privateKey));
    if (!keys || typeof keys.publicKey !== "string" || typeof keys.privateKey !== "string") return false;
    if (keys.publicKey !== serverPk) return false; // مفاتيح لا تطابق هوية الخادم = رفض
    state.myKeys = keys;
    await idbPut("myKeypair", keys);
    state.keyTransferDone = true;
    return true;
  } catch { return false; }
}

// ===== AUTH =====
document.querySelectorAll(".tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    state.mode = tab.dataset.mode;
    document.querySelectorAll(".tab").forEach((x) => x.classList.toggle("active", x === tab));
    $("auth-submit").textContent = state.mode === "login" ? t("login") : t("register");
    $("password").autocomplete = state.mode === "login" ? "current-password" : "new-password";
    $("auth-error").textContent = "";
  });
});
state.mode = "login";

$("auth-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("auth-error").textContent = "";
  $("auth-submit").disabled = true;
  state.locale = $("locale").value;
  localStorage.setItem("yijeeb_locale", state.locale);
  applyI18n(state.locale);
  try {
    // إصلاح حرج: كان المفتاح يُولَّد ويُستبدل محليًا عند كل دخول قبل التحقق من كلمة المرور —
    // فيفقد المستخدم العائد مفتاحه الخاص (المطابق للمفتاح العام على الخادم) ولا يستطيع
    // فك رسائله القديمة ولا يستطيع الآخرون فك رسائله الجديدة. الآن: المفتاح يُولَّد للتسجيل فقط،
    // والدخول يحمّل المفتاح المحلي؛ إن غاب أو اختلف عن المفتاح العام للخادم يُطلب
    // الاستعادة برمز الاستعادة (أو تدوير المفتاح بكلمة المرور).
    const isRegister = state.mode === "register";
    let kp = null;
    if (isRegister) {
      // يُولَّد في الذاكرة فقط — لا يُكتب محليًا قبل نجاح التسجيل (حتى لا يُستبدل
      // مفتاح حساب آخر على المتصفح نفسه عند فشل الاسم المحجوز)
      kp = await YijCrypto.genKeypair();
    }
    const path = isRegister ? "/api/auth/register" : "/api/auth/login";
    const body = { username: $("username").value.trim(), password: $("password").value, device: await devicePayload() };
    if (isRegister) { body.publicKey = kp.publicKey; body.locale = state.locale; }
    let data = await api(path, { method: "POST", body: JSON.stringify(body) });
    // P0-2: إذا كانت 2FA مفعلة يُطلب رمز TOTP/استرداد قبل إصدار الجلسة
    if (data && data.totp_required) {
      const code = prompt(t("twoFaPrompt"));
      if (!code) throw new Error(t("twoFaRequired"));
      data = await api(path, { method: "POST", body: JSON.stringify({ ...body, code: String(code).trim() }) });
    }
    state.token = data.token;
    state.user = data.user;
    localStorage.setItem("yijeeb_token", data.token);
    if (isRegister) {
      state.myKeys = kp;
      await idbPut("myKeypair", kp);
      const code = YijCrypto.generateRecoveryCode();
      const backup = await YijCrypto.createKeyBackup(code, kp);
      await api("/api/auth/key-backup", { method: "POST", body: JSON.stringify(backup) });
      showRecoveryCode(code);
    } else {
      const local = await idbGet("myKeypair");
      const serverPk = data.user && data.user.public_key;
      if (!local || !serverPk || local.publicKey !== serverPk) {
        // WS-3.2b: جهاز بلا هوية محلية — جرّب أولًا النقل المشفّر من جهاز آخر
        // لنفس الحساب (لا مطالبة برمز الاستعادة إن نجح)
        const transferred = await tryDeviceKeyTransfer(serverPk);
        if (!transferred) {
          const restored = await promptRestore(serverPk);
          if (!restored || !state.myKeys || !serverPk || state.myKeys.publicKey !== serverPk) {
            localStorage.removeItem("yijeeb_token");
            state.token = null;
            throw new Error(t("restoreFail"));
          }
        }
      } else {
        state.myKeys = local;
      }
    }
    await enterApp();
  } catch (err) {
    $("auth-error").textContent = trError(err.message);
  } finally {
    $("auth-submit").disabled = false;
  }
});

function showRecoveryCode(code) {
  $("recovery-display").textContent = code;
  $("recovery-modal").classList.remove("hidden");
  $("ack-recovery").checked = false;
  $("confirm-recovery").disabled = true;
  $("copy-recovery").onclick = () => {
    navigator.clipboard.writeText(code);
    $("copy-recovery").textContent = t("copied");
    setTimeout(() => ($("copy-recovery").textContent = t("copy")), 1500);
  };
  $("ack-recovery").onchange = (e) => ($("confirm-recovery").disabled = !e.target.checked);
  $("confirm-recovery").onclick = () => $("recovery-modal").classList.add("hidden");
}

async function promptRestore(serverPublicKey) {
  const code = prompt(t("restoreQ"));
  if (code) {
    try {
      const backup = await api("/api/auth/key-backup");
      const keys = await YijCrypto.restoreFromBackup(code.trim(), backup);
      // إصلاح: التحقق من أن المفتاح المستعاد يطابق المفتاح العام على الخادم —
      // رمز صحيح لكن لمفتاح آخر كان سيدخل التطبيق بمفتاح لا يفك شيئًا
      if (serverPublicKey && keys.publicKey !== serverPublicKey) {
        alert(t("restoreFail"));
        return false;
      }
      state.myKeys = keys;
      await idbPut("myKeypair", keys);
      return true;
    } catch { alert(t("restoreFail")); return false; }
  }
  // إصلاح N-04 (مراجعة v2.0): توليد مفتاح جديد = تبديل هوية E2EE — يتطلب تأكيد
  // كلمة المرور على الخادم، ويرفع token_version فيُطلب إعادة الدخول بعد الدوران
  const pw = prompt(t("keyRotateConfirm"));
  if (!pw) return false;
  const kp = await YijCrypto.genKeypair();
  const r = await api("/api/auth/update-public-key", { method: "POST", body: JSON.stringify({ publicKey: kp.publicKey, oldPassword: pw }) }).catch(() => null);
  if (r && r.ok) {
    // لا نستبدل المفتاح المحلي إلا بعد نجاح تدوير المفتاح على الخادم
    state.myKeys = kp;
    await idbPut("myKeypair", kp);
    alert(t("passRelogin"));
    setTimeout(() => leaveApp(), 1200);
    return false; // سيُطلب تسجيل الدخول مجددًا بعد إبطال الجلسة
  }
  alert(t("restoreFail"));
  return false;
}

// ===== APP =====
async function enterApp() {
  $("auth").classList.add("hidden");
  $("chat").classList.remove("hidden");
  $("me").textContent = "@" + state.user.username;
  if (!state.myKeys) state.myKeys = await idbGet("myKeypair");
  applyI18n(state.locale);
  connectSocket();
  await loadConversations();
  // WS-3.2b: بعد الدخول نغلّف مفاتيح الحساب لأي أجهزة جديدة سجّلت للمالك
  await syncDeviceKeys();
}

function leaveApp() {
  endCall(false);
  if (state.socket) state.socket.disconnect();
  state.socket = null; state.token = null; state.user = null;
  state.envCache.clear(); state.online.clear();
  state.keyWrapSynced = false; state.keyTransferDone = false;
  localStorage.removeItem("yijeeb_token");
  $("messages").innerHTML = "";
  $("chat").classList.add("hidden");
  $("auth").classList.remove("hidden");
}

/* ================== P0-1: رقم الأمان + QR ================== */
let safetyStream = null, safetyTimer = null;
function stopSafetyScan() {
  clearInterval(safetyTimer); safetyTimer = null;
  if (safetyStream) { try { safetyStream.getTracks().forEach((tr) => tr.stop()); } catch {} safetyStream = null; }
  const v = $("safety-video");
  if (v) { try { v.srcObject = null; } catch {} v.classList.add("hidden"); }
}
async function openSafety() {
  const conv = state.activeConv;
  if (!conv || conv.type !== "dm" || !conv.peerPublicKey || !state.myKeys) return alert(t("keyNotReady"));
  const num = await YijCrypto.safetyNumber(state.myKeys.publicKey, conv.peerPublicKey);
  $("safety-number").textContent = formatSafety(num);
  $("safety-peer").textContent = t("safetyPeer") + ": " + convTitle(conv);
  $("safety-qr").src = qrDataUrl(state.myKeys.publicKey, 200);
  $("safety-result").textContent = "";
  $("safety-manual").value = "";
  $("safety-video").classList.add("hidden");
  $("safety-modal").classList.remove("hidden");
}
function closeSafety() { stopSafetyScan(); $("safety-modal").classList.add("hidden"); }
async function verifyPeerKey(key) {
  if (!state.activeConv || !state.myKeys || !key) return;
  const num = await YijCrypto.safetyNumber(state.myKeys.publicKey, String(key).trim());
  const expected = await YijCrypto.safetyNumber(state.myKeys.publicKey, state.activeConv.peerPublicKey);
  $("safety-result").textContent = (num === expected ? t("safetyMatch") : t("safetyMismatch")) + "\n" + formatSafety(num);
}
async function scanSafetyQr() {
  if (!("BarcodeDetector" in window)) { $("safety-result").textContent = t("qrUnsupported"); return; }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
    safetyStream = stream;
    const video = $("safety-video");
    video.srcObject = stream; video.classList.remove("hidden");
    await video.play();
    const detector = new BarcodeDetector({ formats: ["qr_code"] });
    const started = Date.now();
    $("safety-result").textContent = t("safetyScanning");
    safetyTimer = setInterval(async () => {
      if (Date.now() - started > 20000) { stopSafetyScan(); $("safety-result").textContent = t("safetyScanFail"); return; }
      try {
        const codes = await detector.detect(video);
        if (codes && codes.length) { stopSafetyScan(); verifyPeerKey(codes[0].rawValue); }
      } catch { /* لم يكتشف بعد */ }
    }, 400);
  } catch { stopSafetyScan(); $("safety-result").textContent = t("safetyScanFail"); }
}

/* ================== P0-2: 2FA + الجلسات · WS-3.2: الأجهزة ================== */
async function loadSecurityPanel() {
  const dev = $("devices-box"), box = $("twofa-box"), sess = $("sessions-box");
  if (!box || !sess) return;
  if (dev) dev.innerHTML = "";
  box.innerHTML = ""; sess.innerHTML = "";
  try {
    const me = await api("/api/auth/me");
    if (me.user) state.user = me.user;
    if (state.user.totp_enabled) render2faEnabled(box); else render2faDisabled(box);
  } catch (e) { box.appendChild(mkEl("p", "hint", t("connErr"))); }
  try {
    const { sessions } = await api("/api/auth/sessions");
    renderSessions(sess, sessions || []);
  } catch (e) { sess.appendChild(mkEl("p", "hint", t("connErr"))); }
  try {
    const { devices } = await api("/api/auth/devices");
    renderDevices(dev, devices || []);
    // WS-3.2b: فتح اللوحة فرصة لإعادة المزامنة (جهاز جديد ربما سجّل بعد آخر مزامنة)
    state.keyWrapSynced = false;
    syncDeviceKeys();
  } catch (e) { if (dev) dev.appendChild(mkEl("p", "hint", t("connErr"))); }
}

function renderDevices(box, devices) {
  if (!box) return;
  box.innerHTML = "";
  box.appendChild(mkEl("p", "hint", t("devicesTitle")));
  box.appendChild(mkEl("p", "hint", t("devicesKeyHint")));
  if (state.keyTransferDone) box.appendChild(mkEl("p", "hint", t("keyTransferDone")));
  if (!devices.length) { box.appendChild(mkEl("p", "hint", t("noDevices"))); return; }
  for (const d of devices) {
    const row = mkEl("div", "session-row");
    const info = mkEl("div", "session-info");
    info.appendChild(mkEl("b", null, d.name || t("sessionUnknown")));
    const meta = [d.platform, new Date(d.last_seen_at).toLocaleString(state.locale)].filter(Boolean).join(" · ");
    info.appendChild(mkEl("small", null, meta));
    // جهاز سُجّل بإصدار أقدم بلا مفتاح جهاز — لا يمكن نقل المفاتيح إليه قبل إعادة دخول
    if (!d.current && !d.device_public_key) info.appendChild(mkEl("small", null, t("deviceNeedsRelogin")));
    row.appendChild(info);
    if (d.current) {
      row.appendChild(mkEl("span", "session-badge", t("deviceCurrent")));
    } else {
      const b = mkEl("button", "ghost", t("deviceRevoke"));
      b.onclick = async () => {
        try {
          const r = await api("/api/auth/devices/" + encodeURIComponent(d.id), { method: "DELETE" });
          if (r && r.relogin) leaveApp(); else loadSecurityPanel();
        } catch (err) { box.appendChild(mkEl("p", "hint", trError(err.message))); }
      };
      row.appendChild(b);
    }
    box.appendChild(row);
  }
}
function render2faDisabled(box) {
  box.appendChild(mkEl("p", "hint", t("twoFaDisabled")));
  const b = mkEl("button", "primary", t("twoFaEnable"));
  b.onclick = setup2fa;
  box.appendChild(b);
}
function render2faEnabled(box) {
  box.appendChild(mkEl("p", "hint", t("twoFaEnabled")));
  const form = document.createElement("form");
  form.className = "twofa-form";
  const pass = mkEl("input"); pass.type = "password"; pass.placeholder = t("password"); pass.autocomplete = "current-password";
  const code = mkEl("input"); code.placeholder = t("twoFaCode"); code.autocomplete = "one-time-code";
  const btn = mkEl("button", "primary", t("twoFaDisable"));
  form.append(pass, code, btn);
  form.onsubmit = async (e) => {
    e.preventDefault();
    try {
      const r = await api("/api/auth/2fa/disable", { method: "POST", body: JSON.stringify({ password: pass.value, code: code.value.trim() }) });
      if (r && r.ok) { box.appendChild(mkEl("p", "hint", t("twoFaDisabled"))); setTimeout(leaveApp, 1200); }
    } catch (err) { box.appendChild(mkEl("p", "hint", trError(err.message))); }
  };
  box.appendChild(form);
}
async function setup2fa() {
  const box = $("twofa-box");
  try {
    const r = await api("/api/auth/2fa/setup", { method: "POST" });
    box.innerHTML = "";
    box.appendChild(mkEl("p", "hint", t("twoFaSecret")));
    box.appendChild(mkEl("div", "recovery-codes", r.secret));
    const img = mkEl("img"); img.className = "twofa-qr"; img.src = qrDataUrl(r.otpauth_url, 180); box.appendChild(img);
    const input = mkEl("input"); input.placeholder = t("twoFaCode"); input.autocomplete = "one-time-code";
    const btn = mkEl("button", "primary", t("twoFaVerify"));
    box.append(input, btn);
    btn.onclick = async () => {
      try {
        const v = await api("/api/auth/2fa/verify", { method: "POST", body: JSON.stringify({ code: input.value.trim() }) });
        if (v && v.ok) showRecoveryCodes(box, v.recovery_codes || []);
      } catch (err) { box.appendChild(mkEl("p", "hint", trError(err.message))); }
    };
  } catch (e) { box.appendChild(mkEl("p", "hint", trError(e.message))); }
}
function showRecoveryCodes(box, codes) {
  box.innerHTML = "";
  box.appendChild(mkEl("p", "hint", t("twoFaRecoveryNote")));
  const list = mkEl("div", "recovery-codes");
  for (const c of codes) list.appendChild(mkEl("div", "recovery-line", c));
  box.appendChild(list);
  const copy = mkEl("button", "ghost", t("copy"));
  copy.onclick = () => { navigator.clipboard.writeText(codes.join("\n")); copy.textContent = t("copied"); };
  box.appendChild(copy);
  const relogin = mkEl("button", "primary", t("twoFaRelogin"));
  relogin.onclick = () => leaveApp();
  box.appendChild(relogin);
}
function renderSessions(box, sessions) {
  box.appendChild(mkEl("p", "hint", t("sessionsTitle")));
  if (!sessions.length) { box.appendChild(mkEl("p", "hint", t("noSessions"))); return; }
  for (const s of sessions) {
    const row = mkEl("div", "session-row");
    const info = mkEl("div", "session-info");
    info.appendChild(mkEl("b", null, s.current ? t("sessionCurrent") : (s.device_name || s.user_agent || t("sessionUnknown"))));
    info.appendChild(mkEl("small", null, new Date(s.created_at).toLocaleString(state.locale) + (s.ip ? " · " + s.ip : "")));
    row.appendChild(info);
    if (!s.current) {
      const b = mkEl("button", "ghost", t("sessionRevoke"));
      b.onclick = async () => {
        try {
          const r = await api("/api/auth/sessions/" + s.id, { method: "DELETE" });
          if (r && r.relogin) leaveApp(); else loadSecurityPanel();
        } catch (err) { box.appendChild(mkEl("p", "hint", trError(err.message))); }
      };
      row.appendChild(b);
    } else {
      row.appendChild(mkEl("span", "session-badge", t("sessionThis")));
    }
    box.appendChild(row);
  }
}

// ===== SOCKET =====
function connectSocket() {
  if (state.socket) state.socket.disconnect();
  state.socket = io({ auth: { token: state.token } });

  state.socket.on("connect", () => { $("status").textContent = t("connected"); window.__ready.socket = true; });
  state.socket.on("connect_error", (err) => {
    if (err.message === "unauthorized") leaveApp();
    else $("status").textContent = t("connErr");
  });
  state.socket.on("disconnect", () => { $("status").textContent = t("disconnected"); window.__ready.socket = false; });

  state.socket.on("presence:init", (ids) => { state.online = new Set(ids); updateDmStatus(); });
  state.socket.on("presence", ({ userId, online }) => {
    if (online) state.online.add(userId); else state.online.delete(userId);
    updateDmStatus();
  });

  state.socket.on("message", async (msg) => {
    updateConvBump(msg);
    if (!state.activeConv || msg.conversationId !== state.activeConv.id) return;
    const env = await openEnvelope(msg);
    renderEnvelope(msg, env);
    markRead();
  });

  state.socket.on("message:deleted", ({ id }) => {
    const el = document.querySelector(`[data-mid="${id}"]`);
    if (el) { el.style.opacity = "0"; setTimeout(() => el.remove(), 250); }
    state.envCache.delete(id);
  });

  state.socket.on("message:edited", async ({ id, ciphertext, iv, senderId, keyVersion }) => {
    const el = document.querySelector(`[data-mid="${id}"]`);
    if (!el || !state.activeConv) return;
    const env = await openEnvelope({ id, ciphertext, iv, conversationId: state.activeConv.id, senderId, keyVersion, type: "text" });
    if (!env) return;
    state.envCache.set(id, env);
    const span = el.querySelector(".text");
    if (span) span.textContent = env.x || "";
  });

  state.socket.on("typing", ({ name, isTyping, conversationId }) => {
    if (state.activeConv?.id === conversationId)
      $("typing").textContent = isTyping ? `${name} ${t("typing")}` : "";
  });

  state.socket.on("read", ({ conversationId, userId, messageId }) => {
    if (state.activeConv?.id !== conversationId || userId === state.user.id) return;
    // إصلاح: تعليم مقروء حتى آخر رسالة يحددها الحدث فقط — كان يعلّم كل رسائل المرسل
    document.querySelectorAll("#messages .msg.mine").forEach((msg) => {
      const mid = Number(msg.dataset.mid);
      if (!mid || mid > messageId) return;
      const s = msg.querySelector("small");
      if (s && !s.textContent.includes("✓✓")) s.textContent += " ✓✓";
    });
  });

  state.socket.on("message:rejected", async ({ reason }) => {
    if (reason === "key_version_mismatch" && state.activeConv) {
      state.activeKey = null;
      await ensureGroupKey(state.activeConv);
      $("typing").textContent = t("keyUpdated");
      setTimeout(() => ($("typing").textContent = ""), 2000);
    }
  });

  state.socket.on("group-key:updated", async ({ by }) => {
    if (!state.activeConv || by === state.user.id) return;
    state.activeKey = null;
    await ensureGroupKey(state.activeConv);
  });

  // ===== Calls signaling =====
  state.socket.on("call:incoming", onIncomingCall);
  state.socket.on("call:answered", onCallAnswered);
  state.socket.on("call:ice", onCallIce);
  state.socket.on("call:rejected", () => { endCallLocal(); flashStatus(t("callRejected")); });
  state.socket.on("call:cancelled", () => { if (call.role === "callee") { endCallLocal(); flashStatus(t("callEnded")); } });
  state.socket.on("call:ended", () => { endCallLocal(); flashStatus(t("callEnded")); });
  state.socket.on("call:taken", () => { if (call.role === "callee" && !call.accepted) endCallLocal(); });
  state.socket.on("call:error", ({ reason }) => {
    const wasActive = !!call.pc;
    endCallLocal();
    if (!wasActive) return;
    const map = { offline: "callOffline", busy: "callBusy", forbidden: "callForbidden" };
    flashStatus(t(map[reason] || "callFailed"));
  });
}

function updateDmStatus() {
  const c = state.activeConv;
  if (!c || c.type !== "dm") return;
  $("status").textContent = state.online.has(c.peerId) ? t("online") : t("offline");
}

function updateConvBump(msg) {
  const conv = state.convs.find((c) => c.id === msg.conversationId);
  if (!conv) return;
  conv.lastTime = msg.time;
  if (!state.activeConv || conv.id !== state.activeConv.id || msg.senderId === state.user.id) {
    conv.unread = (conv.unread || 0) + 1;
  }
  state.convs.sort((a, b) => (b.lastTime || b.createdAt) - (a.lastTime || a.createdAt));
  renderList();
}

// ===== CONVERSATIONS =====
async function loadConversations() {
  const { conversations } = await api("/api/conversations");
  state.convs = conversations;
  renderList();
}

function convTitle(c) {
  return c.type === "dm" ? (c.peerUsername || "DM") : (c.name || t("dm"));
}

function renderList() {
  const list = $("list");
  list.innerHTML = "";
  if (!state.convs.length) {
    list.innerHTML = `<p class="empty">${t("emptyConvs")}</p>`;
    return;
  }
  for (const c of state.convs) {
    const el = document.createElement("div");
    el.className = "conv";
    el.appendChild(makeAvatar(convTitle(c)));
    const body = document.createElement("div");
    body.className = "conv-body";
    const top = document.createElement("div"); top.className = "conv-top";
    const b = document.createElement("b"); b.textContent = (c.type === "channel" ? "📢 " : c.type === "group" ? "👥 " : "") + convTitle(c);
    const time = document.createElement("time"); time.textContent = c.lastTime ? fmtTime(c.lastTime) : "";
    top.append(b, time);
    const bottom = document.createElement("div"); bottom.className = "conv-bottom";
    const sub = document.createElement("small");
    sub.textContent = c.type === "dm" ? t("dm") : t("membersCount", c.members);
    bottom.appendChild(sub);
    if (c.unread > 0 && c.id !== state.activeConv?.id) {
      const bd = document.createElement("span"); bd.className = "badge"; bd.textContent = c.unread;
      bottom.appendChild(bd);
    }
    body.append(top, bottom);
    el.appendChild(body);
    el.addEventListener("click", () => openConversation(c));
    list.appendChild(el);
  }
}

async function openConversation(conv) {
  state.activeConv = conv;
  state.activeKey = null;
  state.ratchetReady = false;
  state.replyTo = null;
  $("reply-bar").classList.add("hidden");
  $("list").classList.add("hidden");
  $("chat-area").classList.remove("hidden");
  $("back").classList.remove("hidden");
  $("room-title").textContent = convTitle(conv);
  $("rotate-key").classList.toggle("hidden", conv.type === "dm");
  $("call-audio").classList.toggle("hidden", conv.type !== "dm");
  $("call-video").classList.toggle("hidden", conv.type !== "dm");
  // P0-1: رقم الأمان/QR للمحادثات الخاصة
  $("safety-btn").classList.toggle("hidden", conv.type !== "dm");
  $("messages").innerHTML = "";
  $("typing").textContent = "";
  $("load-older").classList.add("hidden");
  state.hasMoreMessages = false;
  state.oldestId = null;
  $("room-avatar").classList.remove("hidden");
  // إصلاح: الأفاتار الجديد يحمل المعرف مباشرة — كان الاستبدال يترك id=null فيكسر الفتح
  const roomAvatar = makeAvatar(convTitle(conv));
  roomAvatar.id = "room-avatar";
  $("room-avatar").replaceWith(roomAvatar);

  state.socket.emit("join", { conversationId: conv.id });

  if (conv.type === "dm") {
    updateDmStatus();
    if (conv.peerPublicKey) {
      state.activeKey = await YijCrypto.deriveShared(state.myKeys.privateKey, conv.peerPublicKey);
      // WS-3.4: تجهيز خيط الرتشة المحلي — الإرسال عبر الرتشة إن نجح، وإلا مسار ثابت
      state.ratchetReady = await ensureRatchetThreads(conv);
      // WS-X: كشف تغيّر مفتاح الطرف — بصمة الأمان صارت مختلفة عما سبق
      // (نفس نموذج Signal: تحقق يدوي + تنبيه صريح عند التغيّر)
      try {
        const pkKey = "yijeeb-pk-" + conv.id;
        const seen = localStorage.getItem(pkKey);
        if (seen && seen !== conv.peerPublicKey) {
          $("status").textContent = t("keyChanged");
          console.warn("[security] peer identity key changed for conversation", conv.id);
        }
        localStorage.setItem(pkKey, conv.peerPublicKey);
      } catch { /* تخزين اختياري */ }
    }
    window.__ready.key = !!state.activeKey;
    window.__ready.conv = true;
  } else {
    $("status").textContent = t("membersCount", conv.members);
    await ensureGroupKey(conv);
  }

  const data = await api(`/api/conversations/${conv.id}/messages`);
  state.hasMoreMessages = !!data.hasMore;
  state.oldestId = data.messages.length ? data.messages[0].id : null;
  $("load-older").classList.toggle("hidden", !state.hasMoreMessages);
  for (const m of data.messages) {
    const env = await openEnvelope(m);
    renderEnvelope(m, env);
  }
  markRead();
  $("msg-input").focus();
}

// P0-5: تحميل صفحة أقدم من السجل (ترقيم مؤشري)
async function loadOlder() {
  const conv = state.activeConv;
  if (!conv || !state.hasMoreMessages || state.oldestId == null) return;
  const btn = $("load-older");
  btn.disabled = true;
  try {
    const data = await api(`/api/conversations/${conv.id}/messages?before=${state.oldestId}`);
    const box = $("messages");
    const prevHeight = box.scrollHeight;
    const older = data.messages || [];
    // prepend بترتيب عكسي حتى تبقى الرسائل مرتبة زمنيًا
    for (const m of [...older].reverse()) {
      const env = await openEnvelope(m);
      renderEnvelope(m, env, true);
    }
    state.hasMoreMessages = !!data.hasMore;
    state.oldestId = older.length ? older[0].id : null;
    btn.classList.toggle("hidden", !state.hasMoreMessages);
    box.scrollTop = box.scrollTop + (box.scrollHeight - prevHeight);
  } catch (e) {
    $("typing").textContent = t("connErr");
  } finally {
    btn.disabled = false;
  }
}
$("load-older").addEventListener("click", loadOlder);

function markRead() {
  const msgs = $("messages").querySelectorAll(".msg");
  const last = msgs.length ? Number(msgs[msgs.length - 1].dataset.mid) : 0;
  if (last) state.socket.emit("read", { conversationId: state.activeConv.id, messageId: last });
  const conv = state.convs.find((c) => c.id === state.activeConv.id);
  if (conv) conv.unread = 0;
}

async function ensureGroupKey(conv) {
  if (state.activeKey) return;
  try {
    const payload = await api(`/api/conversations/${conv.id}/group-key`);
    if (!payload.wrapped_key) return;
    state.activeKey = await YijCrypto.unwrapGroupKey(payload, state.myKeys.privateKey, payload.owner_public_key);
    state.activeKeyVersion = payload.key_version;
  } catch (e) { console.error("unwrap failed:", e); }
}

// ===== RENDER =====
function renderEnvelope(m, env, prepend = false) {
  if (!env) { appendLocked(m, prepend); return; }
  if (env.k === "voice") appendVoice(m, env, prepend);
  else if (env.k === "file") appendFile(m, env, prepend);
  else appendText(m, env, prepend);
}

function addQuote(div, env) {
  if (!env.r) return;
  const q = document.createElement("div");
  q.className = "quote";
  const b = document.createElement("b"); b.textContent = env.r.n;
  const s = document.createElement("span"); s.textContent = env.r.p || "";
  q.append(b, s);
  div.appendChild(q);
  div.addEventListener("click", (e) => {
    if (e.target.closest("a,button")) return;
    const target = document.querySelector(`[data-mid="${env.r.id}"]`);
    if (target) {
      target.scrollIntoView({ behavior: "smooth", block: "center" });
      target.style.transition = "box-shadow .3s";
      target.style.boxShadow = "0 0 0 2px var(--mint)";
      setTimeout(() => (target.style.boxShadow = ""), 1200);
    }
  });
}

function appendLocked(m, prepend = false) {
  const div = document.createElement("div");
  const mine = m.senderId === state.user.id;
  div.className = "msg " + (mine ? "mine" : "other");
  div.dataset.mid = m.id;
  const span = document.createElement("span"); span.className = "text"; span.textContent = "🔒";
  const small = document.createElement("small"); small.textContent = fmtTime(m.time);
  div.append(span, small);
  if (prepend) $("messages").prepend(div); else $("messages").appendChild(div);
  if (!prepend) $("messages").scrollTop = $("messages").scrollHeight;
}

function appendText(m, env, prepend = false) {
  const mine = m.senderId === state.user.id;
  const div = document.createElement("div");
  div.className = "msg " + (mine ? "mine" : "other");
  div.dataset.mid = m.id;
  if (!mine) {
    const who = document.createElement("div"); who.className = "who"; who.textContent = m.senderName;
    div.appendChild(who);
  }
  addQuote(div, env);
  const span = document.createElement("span"); span.className = "text"; span.textContent = env.x || "";
  const small = document.createElement("small");
  small.textContent = fmtTime(m.time) + (m.edited_at ? " • " + t("edited") : "") + (mine ? " ✓" : "");
  div.append(span, small);
  if (mine) {
    div.addEventListener("contextmenu", (e) => { e.preventDefault(); showMsgMenu(m, env, div); });
  } else {
    div.addEventListener("contextmenu", (e) => { e.preventDefault(); showReplyMenu(m, env); });
  }
  if (prepend) $("messages").prepend(div); else $("messages").appendChild(div);
  if (!prepend) $("messages").scrollTop = $("messages").scrollHeight;
}

function appendFile(m, env, prepend = false) {
  const mine = m.senderId === state.user.id;
  const div = document.createElement("div");
  div.className = "msg " + (mine ? "mine" : "other");
  div.dataset.mid = m.id;
  if (!mine) {
    const who = document.createElement("div"); who.className = "who"; who.textContent = m.senderName;
    div.appendChild(who);
  }
  addQuote(div, env);
  const att = document.createElement("div");
  att.className = "attachment";
  att.innerHTML = `<div class="file-card"><span class="f-ico">⏳</span><div class="meta"><b></b><small>${t("downloading")}</small></div></div>`;
  att.querySelector("b").textContent = env.filename;
  const small = document.createElement("small"); small.textContent = fmtTime(m.time) + (mine ? " ✓" : "");
  div.append(att, small);
  if (prepend) $("messages").prepend(div); else $("messages").appendChild(div);
  if (!prepend) $("messages").scrollTop = $("messages").scrollHeight;

  loadAttachment(env, att).catch(() => {
    att.innerHTML = `<div class="file-card"><span class="f-ico">❌</span><div class="meta"><b></b><small>${t("fileFailed")}</small></div></div>`;
    att.querySelector("b").textContent = env.filename;
  });
}

function appendVoice(m, env, prepend = false) {
  const mine = m.senderId === state.user.id;
  const div = document.createElement("div");
  div.className = "msg " + (mine ? "mine" : "other");
  div.dataset.mid = m.id;
  if (!mine) {
    const who = document.createElement("div"); who.className = "who"; who.textContent = m.senderName;
    div.appendChild(who);
  }
  addQuote(div, env);
  const row = document.createElement("div"); row.className = "voice-row";
  const play = document.createElement("button"); play.className = "play-btn"; play.textContent = "▶";
  const wave = document.createElement("div"); wave.className = "v-wave";
  let seed = m.id * 7919 + 13;
  for (let i = 0; i < 20; i++) {
    const bar = document.createElement("i");
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    bar.style.height = (5 + (seed % 15)) + "px";
    wave.appendChild(bar);
  }
  const dur = document.createElement("span"); dur.className = "v-dur"; dur.textContent = fmtDur(env.dur || 0);
  row.append(play, wave, dur);
  const small = document.createElement("small"); small.textContent = fmtTime(m.time) + (mine ? " ✓" : "");
  div.append(row, small);
  if (prepend) $("messages").prepend(div); else $("messages").appendChild(div);
  if (!prepend) $("messages").scrollTop = $("messages").scrollHeight;

  loadAttachment(env, null, async (audioBuf) => {
    const blob = new Blob([audioBuf], { type: env.mime || "audio/webm" });
    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);
    let playing = false;
    play.onclick = () => {
      if (playing) { audio.pause(); play.textContent = "▶"; playing = false; return; }
      audio.play(); play.textContent = "⏸"; playing = true;
    };
    audio.onended = () => { play.textContent = "▶"; playing = false; };
    audio.onerror = () => { play.textContent = "✕"; play.disabled = true; };
  });
}

async function loadAttachment(env, container, onBuf) {
  const res = await fetch(`/api/attachments/${env.attachmentId}`, { headers: { Authorization: "Bearer " + state.token } });
  if (!res.ok) throw new Error("HTTP " + res.status);
  const ctBuf = await res.arrayBuffer();
  const ptBuf = await YijCrypto.decryptFile(state.activeKey, ctBuf, env.fileIv);
  if (onBuf) return onBuf(ptBuf);
  const blob = new Blob([ptBuf], { type: env.mime });
  const url = URL.createObjectURL(blob);
  container.innerHTML = "";
  if (env.mime.startsWith("image/")) {
    const img = document.createElement("img");
    img.src = url; img.alt = env.filename;
    img.onclick = () => window.open(url, "_blank");
    container.appendChild(img);
  } else if (env.mime.startsWith("video/")) {
    const v = document.createElement("video"); v.src = url; v.controls = true; container.appendChild(v);
  } else {
    const a = document.createElement("a");
    a.className = "file-card"; a.href = url; a.download = env.filename;
    a.innerHTML = `<span class="f-ico">📄</span><div class="meta"><b></b><small></small></div>`;
    a.querySelector("b").textContent = env.filename;
    a.querySelector("small").textContent = fmtSize(env.size || 0) + " — " + t("pressToDownload");
    container.appendChild(a);
  }
}

// ===== msg menus =====
function placeMenu(menu, anchorEl) {
  document.body.appendChild(menu);
  const rect = anchorEl.getBoundingClientRect();
  menu.style.top = Math.min(rect.bottom + 4, window.innerHeight - 140) + "px";
  menu.style.right = "16px";
  setTimeout(() => document.addEventListener("click", () => menu.remove(), { once: true }), 0);
}
function showReplyMenu(m, env) {
  document.querySelectorAll(".msg-menu").forEach((e) => e.remove());
  const menu = document.createElement("div"); menu.className = "msg-menu";
  const btn = document.createElement("button");
  btn.textContent = "↩ " + t("replyMsg");
  btn.onclick = () => { menu.remove(); setReply(m, env); };
  menu.appendChild(btn);
  placeMenu(menu, document.querySelector(`[data-mid="${m.id}"]`));
}
function showMsgMenu(m, env, msgEl) {
  document.querySelectorAll(".msg-menu").forEach((e) => e.remove());
  const menu = document.createElement("div"); menu.className = "msg-menu";
  const replyBtn = document.createElement("button");
  replyBtn.textContent = "↩ " + t("replyMsg");
  replyBtn.onclick = () => { menu.remove(); setReply(m, env); };
  const copyBtn = document.createElement("button");
  copyBtn.textContent = "⧉ " + t("copyMsg");
  copyBtn.onclick = () => { menu.remove(); navigator.clipboard.writeText(env.x || ""); };
  const editBtn = document.createElement("button");
  editBtn.textContent = "✏ " + t("editMsg");
  editBtn.onclick = () => { menu.remove(); editMessage(m, env, msgEl); };
  const delBtn = document.createElement("button");
  delBtn.textContent = "🗑 " + t("delMsg");
  delBtn.className = "danger";
  delBtn.onclick = () => {
    menu.remove();
    if (confirm(t("delConfirm"))) state.socket.emit("message:delete", { messageId: m.id });
  };
  menu.append(replyBtn, copyBtn, editBtn, delBtn);
  placeMenu(menu, msgEl);
}
function setReply(m, env) {
  state.replyTo = { id: m.id, n: m.senderName, p: (env.x || env.filename || "").slice(0, 80) };
  $("reply-name").textContent = t("replyTo") + ": " + m.senderName;
  $("reply-peek").textContent = state.replyTo.p;
  $("reply-bar").classList.remove("hidden");
  $("msg-input").focus();
}
$("reply-cancel").addEventListener("click", () => {
  state.replyTo = null;
  $("reply-bar").classList.add("hidden");
});
async function editMessage(m, env, msgEl) {
  const current = msgEl.querySelector(".text")?.textContent || "";
  const newText = prompt(t("editPrompt"), current);
  if (!newText || newText === current || !state.activeKey) return;
  const newEnv = { k: "text", x: newText.trim(), r: env.r || null };
  const { ciphertext, iv } = await sealEnvelope(newEnv);
  state.socket.emit("message:edit", { messageId: m.id, ciphertext, iv });
  // تحديث محلي فوري — صدى message:edited لرسالتي قد لا يُفك (مفتاحها في سجل مرسلي)
  state.envCache.set(m.id, newEnv);
  const span = msgEl.querySelector(".text");
  if (span) span.textContent = newEnv.x;
}

// ===== SEND =====
$("send-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = $("msg-input").value.trim();
  if (!text || !state.activeKey || !state.activeConv) return;
  const env = { k: "text", x: text, r: state.replyTo || null };
  const { ciphertext, iv } = await sealEnvelope(env);
  state.socket.emit("message", {
    conversationId: state.activeConv.id, ciphertext, iv, type: "text",
    key_version: state.activeConv.type === "dm" ? 1 : (state.activeKeyVersion || 1),
  });
  $("msg-input").value = "";
  state.replyTo = null;
  $("reply-bar").classList.add("hidden");
});

let typingDebounce = null;
$("msg-input").addEventListener("input", () => {
  if (!state.activeConv) return;
  state.socket.emit("typing", { conversationId: state.activeConv.id, isTyping: true });
  clearTimeout(typingDebounce);
  typingDebounce = setTimeout(() => state.socket.emit("typing", { conversationId: state.activeConv.id, isTyping: false }), 1500);
});

// ===== SEARCH =====
$("search").addEventListener("input", (e) => {
  const q = e.target.value.trim().toLowerCase();
  let any = false;
  document.querySelectorAll("#messages .msg").forEach((el) => {
    const hit = !q || el.textContent.toLowerCase().includes(q);
    el.style.display = hit ? "" : "none";
    if (hit && q) any = true;
  });
  if (q && !any && $("messages").children.length) {
    // لا نتائج — لا نحذف شيئًا، فقط الفلاتر تخفي
  }
});

// ===== ATTACH =====
$("attach-btn").addEventListener("click", () => $("file-input").click());
$("file-input").addEventListener("change", (e) => {
  const file = e.target.files?.[0];
  $("file-input").value = "";
  if (file) sendFile(file, "file");
});

async function sendFile(file, kind, extra = {}) {
  if (!state.activeKey || !state.activeConv) return alert(t("keyNotReady"));
  if (file.size > 30 * 1024 * 1024) return alert(t("sizeLimit"));
  try {
    $("upload-status").classList.remove("hidden");
    $("upload-label").textContent = (kind === "voice" ? t("voice") : file.name) + " …";
    $("upload-progress").style.width = "5%";
    const buf = kind === "voice" ? file : await file.arrayBuffer();
    const { ciphertext, iv: fileIv } = await YijCrypto.encryptFile(state.activeKey, buf);
    $("upload-progress").style.width = "20%";

    const xhr = new XMLHttpRequest();
    xhr.open("POST", `/api/attachments?conversationId=${state.activeConv.id}`);
    xhr.setRequestHeader("Authorization", "Bearer " + state.token);
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable) $("upload-progress").style.width = (20 + Math.round((ev.loaded / ev.total) * 70)) + "%";
    };
    const attachmentId = await new Promise((resolve, reject) => {
      xhr.onload = () => {
        try {
          const d = JSON.parse(xhr.responseText);
          if (xhr.status >= 200 && xhr.status < 300) resolve(d.id);
          else reject(new Error(d.error || "upload failed"));
        } catch { reject(new Error("bad response")); }
      };
      xhr.onerror = () => reject(new Error("network error"));
      xhr.send(ciphertext);
    });

    const env = {
      k: kind, filename: file.name || (kind === "voice" ? "voice.webm" : "file"),
      mime: file.type || "application/octet-stream", size: file.size,
      attachmentId, fileIv, ...extra,
    };
    const { ciphertext: msgCt, iv: msgIv } = await sealEnvelope({ ...env, k: kind }, kind);
    state.socket.emit("message", {
      conversationId: state.activeConv.id, ciphertext: msgCt, iv: msgIv, type: kind,
      attachmentId, key_version: state.activeConv.type === "dm" ? 1 : (state.activeKeyVersion || 1),
    });
    $("upload-progress").style.width = "100%";
    setTimeout(() => $("upload-status").classList.add("hidden"), 400);
  } catch (err) {
    alert("✗ " + err.message);
    $("upload-status").classList.add("hidden");
  }
}

// ===== VOICE NOTES =====
let mediaRec = null, recChunks = [], recTimer = null, recStart = 0;
$("mic-btn").addEventListener("click", async () => {
  if (mediaRec) return;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const mime = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"].find((m) => MediaRecorder.isTypeSupported(m)) || "";
    mediaRec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    recChunks = [];
    mediaRec.ondataavailable = (e) => recChunks.push(e.data);
    mediaRec.start();
    recStart = Date.now();
    $("rec-bar").classList.remove("hidden");
    $("send-form").style.display = "none";
    recTimer = setInterval(() => ($("rec-time").textContent = fmtDur((Date.now() - recStart) / 1000)), 300);
  } catch { alert(t("micDenied")); }
});
$("rec-cancel").addEventListener("click", () => stopRecording(false));
$("rec-send").addEventListener("click", () => stopRecording(true));
function stopRecording(send) {
  if (!mediaRec) return;
  const dur = (Date.now() - recStart) / 1000;
  clearInterval(recTimer);
  const rec = mediaRec;
  mediaRec = null;
  rec.onstop = async () => {
    rec.stream.getTracks().forEach((tr) => tr.stop());
    $("rec-bar").classList.add("hidden");
    $("send-form").style.display = "";
    if (!send) return;
    const blob = new Blob(recChunks, { type: rec.mimeType || "audio/webm" });
    if (blob.size < 800) return;
    const file = new File([blob], "voice.webm", { type: rec.mimeType || "audio/webm" });
    await sendFile(file, "voice", { dur: Math.max(1, Math.round(dur)) });
  };
  rec.stop();
}

// ===== NEW CHAT =====
$("new-chat").addEventListener("click", () => {
  const choice = prompt(t("newChatQ"));
  if (choice === "1") {
    const username = prompt(t("usernameQ"));
    if (username) createDM(username.trim());
  } else if (choice === "2") {
    $("group-modal").classList.remove("hidden");
  }
});

async function createDM(username) {
  try {
    if (username.toLowerCase() === state.user.username.toLowerCase()) return;
    const existing = state.convs.find((c) => c.type === "dm" && c.peerUsername?.toLowerCase() === username.toLowerCase());
    if (existing) return openConversation(existing);
    const { id } = await api("/api/conversations", { method: "POST", body: JSON.stringify({ type: "dm", members: [username] }) });
    await loadConversations();
    const conv = state.convs.find((c) => c.id === id);
    if (conv) openConversation(conv);
  } catch (err) { alert(trError(err.message)); }
}

$("close-group-modal").addEventListener("click", () => $("group-modal").classList.add("hidden"));
$("group-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = $("group-name").value.trim();
  const usernames = $("group-members").value.split(",").map((s) => s.trim()).filter(Boolean);
  const type = $("group-type").value;
  $("group-modal").classList.add("hidden");
  try {
    const { id } = await api("/api/conversations", { method: "POST", body: JSON.stringify({ type, name, members: [] }) });
    const added = [];
    for (const u of usernames) {
      try { const r = await api(`/api/conversations/${id}/members`, { method: "POST", body: JSON.stringify({ username: u }) }); added.push(r.member); } catch {}
    }
    const groupKey = await YijCrypto.generateGroupKey();
    const entries = [];
    const selfEntry = await YijCrypto.wrapGroupKeyForMember(groupKey, state.myKeys.privateKey, state.myKeys.publicKey);
    entries.push({ userId: state.user.id, ...selfEntry });
    for (const m of added) {
      if (!m.public_key) continue;
      const w = await YijCrypto.wrapGroupKeyForMember(groupKey, state.myKeys.privateKey, m.public_key);
      entries.push({ userId: m.id, ...w });
    }
    await api(`/api/conversations/${id}/group-key/bulk`, { method: "POST", body: JSON.stringify({ entries, key_version: 2 }) });
    await loadConversations();
    const conv = state.convs.find((c) => c.id === id);
    if (conv) { state.activeKey = groupKey; state.activeKeyVersion = 2; openConversation(conv); }
  } catch (err) { alert("✗ " + err.message); }
});

// ===== ROTATE KEY =====
$("rotate-key").addEventListener("click", async () => {
  if (!state.activeConv || state.activeConv.type === "dm") return;
  if (!confirm("🔄?")) return;
  try {
    const { members } = await api(`/api/conversations/${state.activeConv.id}/members`);
    const newKey = await YijCrypto.generateGroupKey();
    const entries = [];
    for (const m of members) {
      if (!m.public_key) continue;
      const w = await YijCrypto.wrapGroupKeyForMember(newKey, state.myKeys.privateKey, m.public_key);
      entries.push({ userId: m.id, ...w });
    }
    const st = await api(`/api/conversations/${state.activeConv.id}/key-state`);
    const v = st.current + 1;
    await api(`/api/conversations/${state.activeConv.id}/group-key/bulk`, { method: "POST", body: JSON.stringify({ entries, key_version: v }) });
    state.activeKey = newKey;
    state.activeKeyVersion = v;
  } catch (e) { alert("✗ " + e.message); }
});

// ===== STORIES =====
// H-04 الجذري: القصة مشفرة بمفتاح عشوائي ويُغلَّف لكل مستلم (المؤلف + دائرة المشتركين)
$("stories-btn").addEventListener("click", async () => {
  $("stories-modal").classList.remove("hidden");
  try {
    const { stories } = await api("/api/stories");
    const list = $("stories-list");
    list.innerHTML = "";
    for (const s of stories) {
      const el = document.createElement("div"); el.className = "story-item";
      const b = document.createElement("b"); b.textContent = s.username;
      const p = document.createElement("p");
      try {
        if (!s.wrappedKey || !s.authorPublicKey || !state.myKeys) throw new Error("no key");
        const key = await YijCrypto.unwrapGroupKey(
          { wrapped_key: s.wrappedKey, iv: s.keyIv },
          state.myKeys.privateKey,
          s.authorPublicKey,
        );
        p.textContent = await YijCrypto.decrypt(key, s.ciphertext, s.iv);
      } catch { p.textContent = "🔒"; }
      const sm = document.createElement("small");
      sm.textContent = new Date(s.createdAt).toLocaleString(state.locale);
      el.append(b, p, sm);
      list.appendChild(el);
    }
  } catch {}
});
$("story-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = $("story-input").value.trim();
  if (!text) return;
  try {
    // مفتاح عشوائي للقصة، ويُغلَّف لكل مستلم (المؤلف + أطراف المحادثات الخاصة — بحد 50)
    const key = await YijCrypto.generateGroupKey();
    const { ciphertext, iv } = await YijCrypto.encrypt(key, text);
    const seen = new Set([state.user.id]);
    const wrapped = [];
    const selfW = await YijCrypto.wrapGroupKeyForMember(key, state.myKeys.privateKey, state.myKeys.publicKey);
    wrapped.push({ userId: state.user.id, ...selfW });
    for (const c of state.convs) {
      if (c.type !== "dm" || !c.peerId || !c.peerPublicKey || seen.has(c.peerId)) continue;
      seen.add(c.peerId);
      if (wrapped.length >= 50) break;
      const w = await YijCrypto.wrapGroupKeyForMember(key, state.myKeys.privateKey, c.peerPublicKey);
      wrapped.push({ userId: c.peerId, ...w });
    }
    await api("/api/stories", { method: "POST", body: JSON.stringify({ ciphertext, iv, type: "text", wrapped }) });
    $("story-input").value = "";
    $("stories-btn").click();
  } catch (err) { alert("✗ " + err.message); }
});
$("close-stories").addEventListener("click", () => $("stories-modal").classList.add("hidden"));

// ===== SETTINGS =====
$("settings-btn").addEventListener("click", () => {
  $("theme-select").value = document.documentElement.dataset.theme || "dark";
  $("settings-modal").classList.remove("hidden");
  loadSecurityPanel();
});
$("close-settings").addEventListener("click", () => $("settings-modal").classList.add("hidden"));
$("security-details").addEventListener("toggle", (e) => {
  if (e.target.open) loadSecurityPanel();
});
$("safety-btn").addEventListener("click", openSafety);
$("safety-close").addEventListener("click", closeSafety);
$("safety-scan").addEventListener("click", scanSafetyQr);
$("safety-verify").addEventListener("click", () => verifyPeerKey($("safety-manual").value));
$("safety-manual").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); verifyPeerKey($("safety-manual").value); } });
$("theme-select").addEventListener("change", (e) => {
  document.documentElement.dataset.theme = e.target.value;
  localStorage.setItem("yijeeb_theme", e.target.value);
});
$("pass-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("pass-msg").textContent = "";
  try {
    const r = await api("/api/auth/change-password", {
      method: "POST",
      body: JSON.stringify({ oldPassword: $("old-pass").value, newPassword: $("new-pass").value }),
    });
    // إصلاح H-05: الخادم يرفع token_version فتُبطَل كل الجلسات القديمة — خروج فوري وإعادة دخول
    $("pass-msg").textContent = "✓ " + t(r.relogin ? "passRelogin" : "passChanged");
    $("old-pass").value = ""; $("new-pass").value = "";
    if (r.relogin) setTimeout(() => leaveApp(), 1800);
  } catch (err) { $("pass-msg").textContent = "✗ " + trError(err.message); }
});
$("push-btn").addEventListener("click", async () => {
  try {
    const perm = await Notification.requestPermission();
    if (perm !== "granted") throw new Error("denied");
    const reg = await navigator.serviceWorker.register("/sw.js");
    await navigator.serviceWorker.ready;
    const { publicKey } = await api("/api/push/vapid-public");
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlB64ToUint8Array(publicKey),
      });
    }
    await api("/api/push/subscribe", { method: "POST", body: JSON.stringify({ subscription: sub.toJSON() }) });
    $("push-btn").textContent = "✓ " + t("pushOnOk");
  } catch { alert(t("pushErr")); }
});

// ===== CALLS (WebRTC — الوسائط مشفرة DTLS-SRTP بين الطرفين مباشرة) =====
// إصلاح L-10: TURN/STUN من الخادم (self-host) عبر /api/rtc/config — بلا خدمات عامة ثابتة
let rtcConfig = null;
async function getIceServers() {
  if (rtcConfig) return rtcConfig;
  try {
    const r = await api("/api/rtc/config");
    if (r && Array.isArray(r.iceServers) && r.iceServers.length) {
      rtcConfig = r.iceServers;
      return rtcConfig;
    }
  } catch { /* fallback أدناه */ }
  rtcConfig = [{ urls: ["stun:stun.cloudflare.com:3478"] }];
  return rtcConfig;
}
const call = { pc: null, role: null, peerId: 0, video: false, local: null, pendingOffer: null,
  ringT: null, audioCtx: null, durT: null, timeout: null, accepted: false, connected: false };

function showCallUI(mode, name, statusKey) {
  $("call-ui").classList.remove("hidden");
  $("call-ui").classList.toggle("active", mode === "active");
  $("call-name").textContent = name || "";
  $("call-status").textContent = statusKey ? t(statusKey) : "";
  $("call-avatar").textContent = (name || "?").slice(0, 2).toUpperCase();
  $("call-avatar").style.background = avColor(name || "?");
  $("call-accept").classList.toggle("hidden", mode !== "incoming");
  $("call-cam").classList.toggle("hidden", !call.video || mode === "incoming");
}

function startRing(mode) {
  stopRing();
  try {
    call.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (call.audioCtx.state === "suspended") call.audioCtx.resume().catch(() => {});
    const beep = (freq, dur, at) => {
      const o = call.audioCtx.createOscillator(), g = call.audioCtx.createGain();
      o.type = "sine"; o.frequency.value = freq;
      g.gain.setValueAtTime(0.0001, at);
      g.gain.exponentialRampToValueAtTime(0.15, at + 0.03);
      g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
      o.connect(g).connect(call.audioCtx.destination);
      o.start(at); o.stop(at + dur + 0.05);
    };
    const tick = () => {
      const t0 = call.audioCtx.currentTime + 0.05;
      if (mode === "in") { beep(784, 0.32, t0); beep(784, 0.32, t0 + 0.5); }
      else beep(440, 1.0, t0);
    };
    tick();
    call.ringT = setInterval(tick, mode === "in" ? 2600 : 3200);
  } catch {}
}
function stopRing() {
  clearInterval(call.ringT); call.ringT = null;
  if (call.audioCtx) { try { call.audioCtx.close(); } catch {} call.audioCtx = null; }
}

function showLocalPip() {
  if (call.video && call.local) $("local-video").srcObject = call.local;
}

function newPC(iceServers) {
  const pc = new RTCPeerConnection({ iceServers });
  pc.onicecandidate = (e) => {
    if (e.candidate) state.socket.emit("call:ice", { to: call.peerId, candidate: e.candidate.toJSON() });
  };
  pc.ontrack = (e) => { $("remote-video").srcObject = e.streams[0]; };
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === "connected") onCallConnected();
    else if (pc.connectionState === "failed") { endCallLocal(); flashStatus(t("callFailed")); }
  };
  return pc;
}

async function startCall(video) {
  if (call.pc || !state.activeConv || state.activeConv.type !== "dm" || !state.activeConv.peerId) return;
  call.role = "caller"; call.peerId = state.activeConv.peerId; call.video = !!video;
  try {
    call.local = await navigator.mediaDevices.getUserMedia({ audio: true, video: video ? { facingMode: "user" } : false });
  } catch { resetCall(); return alert(t("callDenied")); }
  showCallUI("outgoing", convTitle(state.activeConv), "ringing");
  showLocalPip();
  startRing("out");
  const iceServers = await getIceServers();
  const pc = newPC(iceServers); call.pc = pc;
  call.local.getTracks().forEach((tr) => pc.addTrack(tr, call.local));
  try {
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    state.socket.emit("call:offer", { to: call.peerId, offer: pc.localDescription, video: call.video });
  } catch { endCallLocal(); return flashStatus(t("callFailed")); }
  clearTimeout(call.timeout);
  call.timeout = setTimeout(() => endCall(true), 45000);
}

function onIncomingCall({ from, name, offer, video }) {
  if (call.pc) return;
  call.role = "callee"; call.peerId = from; call.video = !!video;
  call.pendingOffer = offer; call.accepted = false; call.connected = false;
  showCallUI("incoming", name || "", call.video ? "incomingVideo" : "incomingAudio");
  startRing("in");
  clearTimeout(call.timeout);
  call.timeout = setTimeout(() => endCall(true), 45000);
}

async function acceptCall() {
  if (!call.pendingOffer || call.accepted) return;
  call.accepted = true;
  stopRing();
  showCallUI("connecting", $("call-name").textContent, "callConnecting");
  try {
    call.local = await navigator.mediaDevices.getUserMedia({ audio: true, video: call.video ? { facingMode: "user" } : false });
  } catch { endCall(true); return flashStatus(t("callDenied")); }
  const iceServers = await getIceServers();
  const pc = newPC(iceServers); call.pc = pc;
  call.local.getTracks().forEach((tr) => pc.addTrack(tr, call.local));
  try {
    await pc.setRemoteDescription(call.pendingOffer);
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    state.socket.emit("call:answer", { to: call.peerId, answer: pc.localDescription });
  } catch { endCall(true); return flashStatus(t("callFailed")); }
  showLocalPip();
}

async function onCallAnswered({ from, answer }) {
  if (call.role !== "caller" || call.peerId !== from || !call.pc) return;
  if (call.pc.signalingState === "stable") return;
  clearTimeout(call.timeout);
  stopRing();
  try { await call.pc.setRemoteDescription(answer); }
  catch { endCallLocal(); flashStatus(t("callFailed")); }
}

async function onCallIce({ from, candidate }) {
  if (call.peerId !== from || !call.pc) return;
  try { await call.pc.addIceCandidate(candidate); } catch {}
}

function onCallConnected() {
  if (!call.pc || call.connected) return;
  call.connected = true;
  stopRing(); clearTimeout(call.timeout);
  showCallUI("active", $("call-name").textContent);
  let s = 0;
  $("call-status").textContent = fmtDur(0);
  clearInterval(call.durT);
  call.durT = setInterval(() => { s++; $("call-status").textContent = "● " + fmtDur(s); }, 1000);
}

function endCallLocal() { resetCall(); }

function resetCall() {
  stopRing();
  clearTimeout(call.timeout); clearInterval(call.durT);
  if (call.local) call.local.getTracks().forEach((tr) => tr.stop());
  if (call.pc) { try { call.pc.close(); } catch {} }
  call.pc = null; call.role = null; call.peerId = 0; call.video = false;
  call.local = null; call.pendingOffer = null; call.accepted = false; call.connected = false;
  $("call-ui").classList.add("hidden");
  $("call-ui").classList.remove("active");
  $("remote-video").srcObject = null;
  $("local-video").srcObject = null;
  $("call-mute").textContent = "🎤"; $("call-mute").classList.remove("off");
  $("call-cam").textContent = "🎥"; $("call-cam").classList.remove("off");
  $("call-cam").classList.add("hidden");
  $("call-accept").classList.add("hidden");
}

function endCall(notify = true) {
  const { role, peerId, connected, accepted } = call;
  if (notify && peerId && state.socket && state.socket.connected) {
    if (role === "callee" && !accepted) state.socket.emit("call:reject", { to: peerId });
    else if (role === "caller" && !connected) state.socket.emit("call:cancel", { to: peerId });
    else state.socket.emit("call:end", { to: peerId });
  }
  resetCall();
}

function flashStatus(msg) {
  $("status").textContent = msg;
  setTimeout(() => {
    if (call.pc) return;
    if (state.activeConv && state.activeConv.type === "dm") updateDmStatus();
    else $("status").textContent = t("connected");
  }, 2600);
}

$("call-mute").addEventListener("click", () => {
  if (!call.local) return;
  const tr = call.local.getAudioTracks()[0];
  if (!tr) return;
  tr.enabled = !tr.enabled;
  $("call-mute").textContent = tr.enabled ? "🎤" : "🔇";
  $("call-mute").classList.toggle("off", !tr.enabled);
});
$("call-cam").addEventListener("click", () => {
  if (!call.local) return;
  const tr = call.local.getVideoTracks()[0];
  if (!tr) return;
  tr.enabled = !tr.enabled;
  $("call-cam").textContent = tr.enabled ? "🎥" : "🚫";
  $("call-cam").classList.toggle("off", !tr.enabled);
});
$("call-accept").addEventListener("click", acceptCall);
$("call-hangup").addEventListener("click", () => endCall(true));
$("call-audio").addEventListener("click", () => startCall(false));
$("call-video").addEventListener("click", () => startCall(true));

// ===== BACK / LOGOUT =====
$("back").addEventListener("click", () => {
  endCall(true);
  state.activeConv = null;
  state.activeKey = null;
  state.replyTo = null;
  state.hasMoreMessages = false;
  state.oldestId = null;
  state.envCache.clear();
  $("load-older").classList.add("hidden");
  $("safety-btn").classList.add("hidden");
  $("chat-area").classList.add("hidden");
  $("list").classList.remove("hidden");
  $("back").classList.add("hidden");
  $("room-avatar").classList.add("hidden");
  $("room-title").textContent = t("appName");
  $("status").textContent = t("connected");
  loadConversations();
});
$("logout").addEventListener("click", leaveApp);

// ===== BOOT =====
(async function boot() {
  if (!state.token) return;
  try {
    const { user } = await api("/api/auth/me");
    state.user = user;
    state.myKeys = await idbGet("myKeypair");
    const serverPk = user.public_key;
    // إصلاح: مفتاح محلي لا يطابق المفتاح العام للخادم (تدوير من جهاز آخر/جلسة قديمة)
    // لا يصلح لفك الرسائل — نطلب الاستعادة بدل دخول صامت بمفتاح مكسور
    if (state.myKeys && serverPk && state.myKeys.publicKey !== serverPk) {
      // WS-3.2b: جرّب أولًا النقل المشفّر من جهاز آخر قبل مطالبة رمز الاستعادة
      const transferred = await tryDeviceKeyTransfer(serverPk);
      if (!transferred || state.myKeys.publicKey !== serverPk) {
        const restored = await promptRestore(serverPk);
        if (!restored || !state.myKeys || state.myKeys.publicKey !== serverPk) return;
      }
    } else if (!state.myKeys && serverPk) {
      // WS-3.2b: جلسة سارية لكن بلا هوية محلية (IndexedDB مسح / متصفح جديد على
      // نفس الجهاز) — النقل المشفّر يعيد المفاتيح دون أي مطالبة
      await tryDeviceKeyTransfer(serverPk);
    }
    if (state.myKeys) await enterApp();
  } catch (err) {
    // إصلاح: لا يُحذف الرمز إلا عند انتهاء الجلسة فعليًا — كان خطأ شبكة عابرًا
    // (خادم مغلق/انقطاع) يخرج المستخدم من حسابه ويبدد جلسته
    const msg = String(err && err.message || "");
    if (/unauthorized|HTTP 401/i.test(msg)) localStorage.removeItem("yijeeb_token");
    else $("auth-error").textContent = t("connErr");
  }
})();

if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
