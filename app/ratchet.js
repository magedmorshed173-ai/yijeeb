// ============================================================
// Yijeeb Double Ratchet (WS-3.4 / H-06) — مواصفات Signal
// ECDH P-256 + HKDF-SHA256 + HMAC-SHA256 + AES-256-GCM (WebCrypto فقط)
//
// الفكرة: كل متصفح يملك «خيط» (Thread) خاصًا لكل محادثة DM. مفتاح
// الخيط t = معرّف المتصفح (yijeeb_device). كل طرف يعالج خيط الآخر
// بصفة «المستجيب» (Signal RatchetInitBob) وخيطه الخاص بصفة
// «المُبادِئ» (RatchetInitAlice) — نفس الرياضيات تمامًا وبدون
// أي تنسيق مسبق: المفتاح العام للهوية يقوم مقام مفتاح الرتشة
// المنشور لدى المستجيب، وأول رسالة تُنشئ سلاسل الطرفين.
// الخادم ينقل الحمولة معتمًا فقط — الترويسة داخل حقل النص.
// ============================================================
(function (root, factory) {
  const mod = factory();
  if (typeof window !== "undefined") window.YijRatchet = mod;
  if (typeof module !== "undefined" && module.exports) module.exports = mod;
})(typeof self !== "undefined" ? self : this, function () {
  const te = new TextEncoder();
  const b64 = (buf) => {
    const u = new Uint8Array(buf);
    let s = "";
    for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
    return btoa(s);
  };
  const unb64 = (s) => Uint8Array.from(atob(String(s)), (c) => c.charCodeAt(0));
  const raw2b64 = async (k) => b64(await crypto.subtle.exportKey("raw", k));
  const pkcs82b64 = async (k) => b64(await crypto.subtle.exportKey("pkcs8", k));

  const MAX_SKIP = 2000;          //Signal الافتراضي: مفاتيح متخطاة مسموحة لكل سلسلة
  const MAX_SKIPPED_TOTAL = 4000; //سقف المتجر الكلي — يحمي الذاكرة من الإغراق
  const MAX_THREADS_PER_CONV = 8; //خيوط متوازية (أجهزة الطرف الآخر) لكل محادثة
  const STATE_VERSION = 1;

  // ---- أساسيات ECDH ----
  async function genRatchetKeypair() {
    const kp = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveKey", "deriveBits"]);
    return { pub: await raw2b64(kp.publicKey), priv: await pkcs82b64(kp.privateKey) };
  }
  const importPriv = (b) => crypto.subtle.importKey("pkcs8", unb64(b), { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  const importPub = (b) => crypto.subtle.importKey("raw", unb64(b), { name: "ECDH", namedCurve: "P-256" }, false, []);

  async function dhBits(privB64, pubB64) {
    return crypto.subtle.deriveBits({ name: "ECDH", public: await importPub(pubB64) }, await importPriv(privB64), 256);
  }

  // ---- اشتقاقات المواصفات ----
  // KDF_RK(rk, dh) → [rk', ck]
  async function kdfRK(rkB64, dhOut) {
    const base = await crypto.subtle.importKey("raw", dhOut, "HKDF", false, ["deriveBits"]);
    const out = new Uint8Array(await crypto.subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt: unb64(rkB64), info: te.encode("yijeeb-dr/rk-v1") },
      base, 512 // WebCrypto يقيس بالبت: 512 بت = 64 بايت
    ));
    return { rk: b64(out.slice(0, 32)), ck: b64(out.slice(32)) };
  }
  // KDF_CK(ck) → [ck', mk] — HMAC مفتاحه ck على ثابتَي 0x02/0x01
  async function hmac(keyB64, byte) {
    const key = await crypto.subtle.importKey("raw", unb64(keyB64), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    return b64(await crypto.subtle.sign("HMAC", key, new Uint8Array([byte])));
  }
  async function kdfCK(ckB64) {
    return { ck: await hmac(ckB64, 0x02), mk: await hmac(ckB64, 0x01) };
  }
  // مفتاح الرسالة + IV من mk عبر HKDF (44 بايت: 32 مفتاح + 12 IV)
  async function deriveMessageKey(mkB64) {
    const base = await crypto.subtle.importKey("raw", unb64(mkB64), "HKDF", false, ["deriveBits"]);
    const out = new Uint8Array(await crypto.subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info: te.encode("yijeeb-dr/mk-v1") },
      base, 352 // 352 بت = 44 بايت: 32 مفتاح + 12 IV
    ));
    const key = await crypto.subtle.importKey("raw", out.slice(0, 32), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
    return { key, iv: out.slice(32) };
  }

  function skippedCount(st) {
    let n = 0;
    for (const k of Object.keys(st.MKSKIPPED)) n += Object.keys(st.MKSKIPPED[k]).length;
    return n;
  }
  function purgeOldestSkipped(st) {
    // إزالة أقدم مفتاح متخطى عند تجاوز السقف الكلي
    while (skippedCount(st) >= MAX_SKIPPED_TOTAL) {
      const chains = Object.keys(st.MKSKIPPED);
      if (!chains.length) break;
      chains.sort();
      const first = chains[0];
      const ns = Object.keys(st.MKSKIPPED[first]).map(Number).sort((a, b) => a - b);
      if (!ns.length) { delete st.MKSKIPPED[first]; continue; }
      delete st.MKSKIPPED[first][ns[0]];
      if (!Object.keys(st.MKSKIPPED[first]).length) delete st.MKSKIPPED[first];
    }
  }

  async function skipMessageKeys(st, until) {
    if (st.CKr == null) return;
    if (until == null || until <= st.Nr) return;
    if (st.Nr + MAX_SKIP < until) throw new Error("too many skipped messages");
    while (st.Nr < until) {
      const { ck, mk } = await kdfCK(st.CKr);
      st.CKr = ck;
      if (!st.MKSKIPPED[st.DHr]) st.MKSKIPPED[st.DHr] = {};
      st.MKSKIPPED[st.DHr][st.Nr] = mk;
      st.Nr += 1;
    }
    purgeOldestSkipped(st);
  }

  async function dhRatchet(st, header) {
    st.PN = st.Ns;
    st.Ns = 0; st.Nr = 0;
    st.DHr = header.dh;
    let out = await kdfRK(st.RK, await dhBits(st.DHs.priv, st.DHr));
    st.RK = out.rk; st.CKr = out.ck;
    st.DHs = await genRatchetKeypair();
    out = await kdfRK(st.RK, await dhBits(st.DHs.priv, st.DHr));
    st.RK = out.rk; st.CKs = out.ck;
  }

  // ---- تهيئة الخيط ----
  // المُبادِئ (خيط جهازي): DHs مفتاح رتشة جديد، DHr = مفتاح هوية الطرف الآخر
  async function initInitiator(sharedBitsB64, peerIdentityPubB64) {
    const DHs = await genRatchetKeypair();
    const out = await kdfRK(sharedBitsB64, await dhBits(DHs.priv, peerIdentityPubB64));
    return {
      v: STATE_VERSION, RK: out.rk, DHs, DHr: peerIdentityPubB64,
      CKs: out.ck, CKr: null, Ns: 0, Nr: 0, PN: 0, MKSKIPPED: {}, used: Date.now(),
    };
  }
  // المستجيب (خيط جهاز الطرف الآخر): خامد حتى أول رسالة تُنشئ السلاسل
  async function initResponder(sharedBitsB64, myIdentityKeypair) {
    return {
      v: STATE_VERSION, RK: sharedBitsB64, DHs: { pub: myIdentityKeypair.publicKey, priv: myIdentityKeypair.privateKey },
      DHr: null, CKs: null, CKr: null, Ns: 0, Nr: 0, PN: 0, MKSKIPPED: {}, used: Date.now(),
    };
  }

  // ---- تشفير/فك ----
  // يعيد الشكل السلكي: { t, rh: {dh, pn, n}, ct, iv }
  async function ratchetEncrypt(st, threadId, plaintext, aad) {
    if (!st || !st.CKs) throw new Error("no sending chain");
    const { ck, mk } = await kdfCK(st.CKs);
    st.CKs = ck;
    const rh = { dh: st.DHs.pub, pn: st.PN, n: st.Ns };
    st.Ns += 1;
    st.used = Date.now();
    const { key, iv } = await deriveMessageKey(mk);
    const additionalData = te.encode(String(aad) + "|" + JSON.stringify(rh));
    const ct = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData }, key, te.encode(plaintext)
    );
    return {
      t: threadId, rh,
      ct: b64(ct),
      iv: b64(iv),
      mk, // للمرسل فقط: يُحفظ محليًا لفك صدى رسالته/تاريخه — لا يُرسل عبر الشبكة إطلاقًا
    };
  }

  // فك رسالة بمفتاح رسالة محفوظ محليًا (سجل مرسل) — مع تحقق AAD كامل كما في الفك الطبيعي
  async function decryptWithStoredMk(mkB64, ctB64, ivB64, aadStr, rh) {
    if (!mkB64 || !rh) throw new Error("bad stored mk call");
    const aadBytes = te.encode(String(aadStr) + "|" + JSON.stringify(rh));
    return decryptWithMk(mkB64, ctB64, ivB64, aadBytes);
  }

  async function decryptWithMk(mk, ctB64, ivB64, aadBytes) {
    const { key, iv } = await deriveMessageKey(mk);
    const pt = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: ivB64 ? unb64(ivB64) : iv, additionalData: aadBytes },
      key, unb64(ctB64)
    );
    return new TextDecoder().decode(pt);
  }

  async function trySkipped(st, rh, ctB64, ivB64, aadStr, out) {
    const store = st.MKSKIPPED[rh.dh];
    if (!store) return null;
    const mk = store[rh.n];
    if (mk === undefined) return null;
    const aad = te.encode(String(aadStr) + "|" + JSON.stringify(rh));
    const pt = await decryptWithMk(mk, ctB64, ivB64, aad);
    delete store[rh.n];
    if (!Object.keys(store).length) delete st.MKSKIPPED[rh.dh];
    st.used = Date.now();
    if (out) out.mk = mk;
    return pt;
  }

  // يعيد النص الصريح أو يرمي خطأ. يعدّل الحالة فقط عند نجاح الفك.
  // الترتيب حسب المواصفات: المخزون المتخطى ← خطوة DH إن تغيّر المفتاح ← تخطي n ← فك.
  // المستجيب الخامد (CKr=null, DHr=null) يمر بخطوة DH هنا فتنشأ سلسلة استلامه.
  // المعامل out (اختياري) يُملأ بـ mk عند النجاح — لسجل الاستلام المحلي في التطبيق.
  async function ratchetDecrypt(st, threadId, rh, ctB64, ivB64, aadStr, out) {
    if (!rh || typeof rh.dh !== "string" || !Number.isInteger(rh.n) || !Number.isInteger(rh.pn))
      throw new Error("bad ratchet header");
    const aad = String(aadStr);
    const skipped = await trySkipped(st, rh, ctB64, ivB64, aad, out);
    if (skipped !== null) return skipped;
    if (rh.dh !== st.DHr) {
      await skipMessageKeys(st, rh.pn);
      await dhRatchet(st, rh);
    }
    await skipMessageKeys(st, rh.n);
    const { ck, mk } = await kdfCK(st.CKr);
    const aadBytes = te.encode(aad + "|" + JSON.stringify(rh));
    const pt = await decryptWithMk(mk, ctB64, ivB64, aadBytes);
    st.CKr = ck;
    st.Nr += 1;
    st.used = Date.now();
    if (out) out.mk = mk;
    return pt;
  }

  // ---- تخزين الحالة (localStorage — لا يغادر الجهاز أبدًا) ----
  const keyOf = (convId, threadId) => `yijeeb-dr:${convId}:${threadId}`;
  function saveState(convId, threadId, st) {
    try { localStorage.setItem(keyOf(convId, threadId), JSON.stringify(st)); } catch { /* ممتلئ؟ نتجاهل بأمان */ }
  }
  function loadState(convId, threadId) {
    try {
      const raw = localStorage.getItem(keyOf(convId, threadId));
      if (!raw) return null;
      const st = JSON.parse(raw);
      if (!st || st.v !== STATE_VERSION) return null;
      return st;
    } catch { return null; }
  }
  function dropState(convId, threadId) {
    try { localStorage.removeItem(keyOf(convId, threadId)); } catch { /* */ }
  }
  function listThreads(convId) {
    const pre = `yijeeb-dr:${convId}:`;
    const out = [];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(pre)) out.push(k.slice(pre.length));
      }
    } catch { /* */ }
    return out;
  }
  // تنظيف الخيوط القديمة فوق السقف (إبقاء خيطي المحلي + الأحدث استخدامًا)
  function trimThreads(convId, keepThreadIds) {
    const entries = listThreads(convId)
      .map((tid) => ({ tid, st: loadState(convId, tid) }))
      .filter((e) => e.st)
      .sort((a, b) => (b.st.used || 0) - (a.st.used || 0));
    let kept = 0;
    for (const e of entries) {
      if (keepThreadIds.includes(e.tid) || kept < MAX_THREADS_PER_CONV) { kept++; continue; }
      dropState(convId, e.tid);
    }
  }

  function canSend(st) { return !!(st && st.CKs); }

  return {
    initInitiator, initResponder, ratchetEncrypt, ratchetDecrypt, decryptWithStoredMk,
    saveState, loadState, dropState, listThreads, trimThreads,
    canSend, MAX_SKIP, MAX_SKIPPED_TOTAL, MAX_THREADS_PER_CONV,
    // أدوات داخلية للاختبارات
    _kdfRK: kdfRK, _kdfCK: kdfCK, _dhBits: dhBits, _genRatchetKeypair: genRatchetKeypair,
  };
});
