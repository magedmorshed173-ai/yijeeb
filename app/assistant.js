/* ============================================================
   مساعد يجيب — وكيل ذكي محاكم داخل العميل
   (مبني على فلسفة إطار «وكيل»: سياسة ← تنفيذ ← تحقق مستقل ← سجل تدقيق)
   ------------------------------------------------------------
   قاعدة أمنية صارمة:
   - كل المعالجة تحدث في المتصفح فقط (النص المفكوك محليًا أصلًا).
   - لا يُرسل أي نص رسالة إلى الخادم إلا عبر مسار E2EE الحالي،
     وبعد موافقة صريحة من المستخدم (بوابة الموافقة).
   - الخادم لا يرى محتوى الرسائل أبدًا — التشفير الطرف-لطرف سليم 100%.
   ============================================================ */
(function () {
  "use strict";

  /* ===== أدوات مساعدة عامة (تُحل عند الاستدعاء — لا عند التحميل) ===== */
  const $ = (id) => document.getElementById(id);
  const h = () => window.state;            // حالة التطبيق الحية
  const api = (...a) => window.api(...a);
  const T = (k, ...a) => window.t(k, ...a);
  const fmtTime = (...a) => window.fmtTime(...a);
  const convTitle = (c) => window.convTitle(c);
  const now = () => Date.now();

  /* ================== 1) بوابة السياسات (حتمية) ==================
     كل نية تُصنَّف قبل أي تنفيذ: SAFE (تنفيذ فوري) / APPROVAL (بطاقة موافقة) / DENY.
     لا قرار للنموذج هنا — مطابقة قواعد بحتة. */
  const INTENTS = {
    help:      { safe: true,  kw: ["مساعدة", "ساعدني", "ماذا تستطيع", "help", "capabilit"] },
    clearRem:  { safe: true,  kw: ["امسح التذكيرات", "احذف التذكيرات", "clear reminders"] },
    reminders: { safe: true,  kw: ["تذكيراتي", "my reminders", "قائمة التذكيرات", "mes rappels"] },
    remind:    { safe: true,  kw: ["ذكرني", "ذكّرني", "تذكير", "remind", "rappel"] },
    search:    { safe: true,  kw: ["ابحث", "بحث", "أبحث", "هل ذكر", "who said", "find", "search", "cherche"] },
    translate: { safe: true,  kw: ["ترجم", "translate", "traduire"] },
    summarize: { safe: true,  kw: ["لخص", "تلخيص", "ملخص", "summar", "résume"] },
    stats:     { safe: true,  kw: ["إحصائيات", "احصائيات", "كم رسالة", "stats", "statistic"] },
    clearAudit:{ safe: false, kw: ["امسح سجل التدقيق", "امسح السجل", "امسح سجل", "احذف السجل", "clear audit"] },
    audit:     { safe: true,  kw: ["سجل التدقيق", "تدقيق", "audit"] },
    draft:     { safe: false, kw: ["أرسل", "ارسل", "اكتب لي", "صيغ", "send", "draft"] },
  };
  const denyKw = ["كلمة السر", "password", "المفتاح الخاص", "private key", "رمز الاستعادة", "recovery code", "احذف كل الرسائل", "delete all messages"];

  function classify(text) {
    const s = text.toLowerCase();
    for (const d of denyKw) if (s.includes(d)) return { intent: "deny" };
    for (const [intent, cfg] of Object.entries(INTENTS)) {
      if (cfg.kw.some((k) => s.startsWith(k) || s.includes(k))) return { intent, needsApproval: !cfg.safe };
    }
    return { intent: "chat" }; // محادثة عامة → إرشاد
  }

  /* ================== 2) سجل التدقيق (سلسلة مجاميع) ==================
     كل حدث يُختم بـ SHA-256 متسلسلًا — أي عبث يُكتشف بالفحص. */
  const AUDIT_KEY = "yijeeb_audit_ledger";
  const AUDIT_META_KEY = "yijeeb_audit_meta";
  const AUDIT_MAX = 500;
  let ledger = null;

  function loadLedger() {
    if (ledger) return ledger;
    try { ledger = JSON.parse(localStorage.getItem(AUDIT_KEY) || "[]"); }
    catch { ledger = []; }
    return ledger;
  }
  // إصلاح M-02: عند اقتطاع السجل إلى AUDIT_MAX يفقد أول عنصر ربطه بـ GENESIS
  // وكان verifyLedger يبلّغ كذبًا بـ«سلسلة مكسورة» بعد الحد 500. نحفظ قاعدة السلسلة
  // (base_seq/base_prev) ونتحقق ضدها بدل GENESIS الثابت.
  function loadMeta() {
    try { return JSON.parse(localStorage.getItem(AUDIT_META_KEY)) || { base_seq: 1, base_prev: "GENESIS" }; }
    catch { return { base_seq: 1, base_prev: "GENESIS" }; }
  }
  async function sha256(str) {
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(str));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  // إصلاح سباق الحدثين: كل أحداث التدقيق تُسلسل عبر قائمة وعد واحد —
  // لا يمكن لحدثين حساب seq/prev في آنٍ واحد (كان يكرر الأرقام ويكسر السلسلة)
  let auditQueue = Promise.resolve();
  function audit(action, detail) {
    auditQueue = auditQueue.then(() => doAudit(action, detail));
    return auditQueue;
  }
  async function doAudit(action, detail) {
    const L = loadLedger();
    const meta = loadMeta();
    // إصلاح: رقم التسلسل يُشتق من آخر حدث (أو قاعدة السجل بعد الاقتطاع) —
    // كان L.length + 1 يكرر #501 بعد بلوغ حد 500 حدث
    const last = L.length ? L[L.length - 1] : null;
    const prev = last ? last.hash : (meta.base_prev || "GENESIS");
    const seq = last ? last.seq + 1 : (meta.base_seq || 1);
    const e = { seq, ts: now(), actor: h()?.user?.username || "anon", action, detail: String(detail).slice(0, 200), prev: prev };
    e.hash = await sha256([e.seq, e.ts, e.actor, e.action, e.detail, e.prev].join("|"));
    L.push(e);
    while (L.length > AUDIT_MAX) L.shift();
    try {
      localStorage.setItem(AUDIT_KEY, JSON.stringify(L));
      const meta = loadMeta();
      meta.base_seq = L[0].seq; meta.base_prev = L[0].prev;
      localStorage.setItem(AUDIT_META_KEY, JSON.stringify(meta));
    } catch {}
  }
  async function verifyLedger() {
    const L = loadLedger();
    const meta = loadMeta();
    for (let i = 0; i < L.length; i++) {
      const e = L[i];
      const expectedPrev = i === 0
        ? (meta.base_seq === e.seq ? meta.base_prev : "GENESIS")
        : L[i - 1].hash;
      const hh = await sha256([e.seq, e.ts, e.actor, e.action, e.detail, e.prev].join("|"));
      if (e.prev !== expectedPrev || e.hash !== hh) {
        return { ok: false, brokenAt: e.seq };
      }
    }
    return { ok: true, count: L.length };
  }

  /* ================== 3) المدقق المستقل ==================
     يعيد فحص ناتج كل أداة بقواعد مستقلة عن التنفيذ نفسه. */
  function verify(tool, args, result) {
    const checks = {
      search:    () => Array.isArray(result) && result.every((r) => r.convId && r.snippet !== undefined),
      translate: () => result && typeof result.text === "string" && result.text.length > 0,
      summarize: () => result && typeof result.summary === "string" && result.basis >= 0,
      stats:     () => result && typeof result.total === "number" && result.total >= 0,
      remind:    () => result && result.at > now(),
      reminders: () => Array.isArray(result),
      audit:     () => result && typeof result.ok === "boolean",
      draft:     () => result && result.convId && result.text && result.text.length > 0,
      chat:      () => !!result && typeof result.text === "string",
    };
    const fn = checks[tool];
    const ok = fn ? !!fn() : false;
    audit("verify", `${tool}:${ok ? "pass" : "fail"}`);
    return { ok, tool };
  }

  /* ================== 4) الأدوات (محلية بالكامل) ================== */

  // --- 4أ. فك رسائل محادثة (من الذاكرة أو بالجلب — فك التشفير محلي دائمًا) ---
  // keyFor: مفتاح أي محادثة يمكن للمستخدم فك تشفيرها محليًا
  async function keyFor(conv) {
    if (h().activeConv?.id === conv.id && h().activeKey) return h().activeKey;
    if (conv.type === "dm" && conv.peerPublicKey && h().myKeys) {
      try { return await window.YijCrypto.deriveShared(h().myKeys.privateKey, conv.peerPublicKey); } catch {}
      return null;
    }
    // مجموعة غير مفتوحة: جلب المفتاح الملفوف وفكّه بمفتاحي الخاص — كما تفعل ensureGroupKey
    try {
      const payload = await api(`/api/conversations/${conv.id}/group-key`);
      if (!payload.wrapped_key) return null;
      return await window.YijCrypto.unwrapGroupKey(payload, h().myKeys.privateKey, payload.owner_public_key);
    } catch { return null; }
  }
  async function convTexts(conv, limit = 100) {
    const out = [];
    try {
      const msgs = await api(`/api/conversations/${conv.id}/messages`);
      const key = await keyFor(conv);
      if (!key) return { locked: true, texts: [] };
      for (const m of msgs.messages.slice(-limit)) {
        try {
          const env = JSON.parse(await window.YijCrypto.decrypt(key, m.ciphertext, m.iv));
          if (env.k === "text" && env.x) out.push({ id: m.id, sender: m.senderName, mine: m.senderId === h().user.id, time: m.time, text: env.x });
        } catch {}
      }
      return { locked: false, texts: out };
    } catch { return { locked: true, texts: [] }; }
  }

  // --- 4ب. البحث ---
  async function toolSearch(query, scope) {
    const q = query.trim().toLowerCase();
    if (!q) throw new Error("query empty");
    const results = [];
    const convs = scope === "current" && h().activeConv ? [h().activeConv] : h().convs.slice(0, 12);
    for (const c of convs) {
      const { locked, texts } = await convTexts(c);
      if (locked) { results.push({ convId: c.id, conv: convTitle(c), locked: true }); continue; }
      for (const t of texts) {
        if (t.text.toLowerCase().includes(q)) {
          results.push({ convId: c.id, conv: convTitle(c), sender: t.sender, time: t.time, mine: t.mine, snippet: t.text, mid: t.id, locked: false });
          if (results.length >= 30) break;
        }
      }
      if (results.length >= 30) break;
    }
    return results;
  }

  // --- 4ج. الترجمة القاعدية (قاموس محلي — من إطار وكيل) ---
  const AR_PHRASES = {
    "مرحبا": "Hello", "أهلا": "Hello", "صباح الخير": "Good morning", "مساء الخير": "Good evening",
    "كيف حالك": "How are you?", "أنا بخير": "I am fine", "شكرا": "Thank you", "شكراً": "Thank you",
    "من فضلك": "Please", "عفوا": "You're welcome", "آسف": "Sorry", "نعم": "Yes", "لا": "No",
    "إلى اللقاء": "Goodbye", "أراك لاحقا": "See you later", "ما اسمك": "What is your name?",
    "لا أفهم": "I don't understand", "متى نلتقي": "When shall we meet?", "أين أنت": "Where are you?",
    "مبروك": "Congratulations", "عيد سعيد": "Happy Eid", "جمعة مباركة": "Happy Friday",
    "هل تتكلم الإنجليزية": "Do you speak English?", "بالطبع": "Of course", "بالمناسبة": "By the way",
    "عندك حق": "You are right", "لا مشكلة": "No problem", "إلى الأمام": "Go ahead",
    "في أقرب وقت": "As soon as possible", "حاضر": "OK / at your service",
  };
  const AR_WORDS = {
    "السلام": "peace", "اليوم": "today", "غدا": "tomorrow", "غداً": "tomorrow", "أمس": "yesterday",
    "الآن": "now", "لاحقا": "later", "دقيقة": "minute", "ساعة": "hour", "أسبوع": "week", "شهر": "month",
    "سنة": "year", "عام": "year", "عمل": "work", "بيت": "house", "مدرسة": "school", "جامعة": "university",
    "كتاب": "book", "سيارة": "car", "طائرة": "plane", "قطار": "train", "مدينة": "city", "شارع": "street",
    "سوق": "market", "مال": "money", "صديق": "friend", "عائلة": "family", "أم": "mother", "أب": "father",
    "ابن": "son", "ابنة": "daughter", "كبير": "big", "صغير": "small", "جديد": "new", "قديم": "old",
    "جميل": "beautiful", "سريع": "fast", "بطيء": "slow", "سهل": "easy", "صعب": "hard", "قريب": "near",
    "بعيد": "far", "ساخن": "hot", "بارد": "cold", "طويل": "long", "قصير": "short", "ماء": "water",
    "خبز": "bread", "قهوة": "coffee", "شاي": "tea", "ملف": "file", "رسالة": "message", "هاتف": "phone",
    "اجتماع": "meeting", "موعد": "appointment", "تقرير": "report", "مشروع": "project", "مهم": "important",
    "عاجل": "urgent", "تمام": "OK", "جيد": "good", "سيء": "bad", "ممتاز": "excellent", "شكراً جزيلا": "Thank you very much",
    "وأنت": "and you", "أيضا": "also", "معك": "with you", "معي": "with me", "هنا": "here", "هناك": "there",
    "لماذا": "why", "كيف": "how", "متى": "when", "أين": "where", "ماذا": "what", "من": "who",
  };
  const EN_WORDS = Object.fromEntries(Object.entries(AR_WORDS).map(([a, e]) => [e.toLowerCase(), a]));
  const EN_PHRASES = Object.fromEntries(Object.entries(AR_PHRASES).map(([a, e]) => [e.toLowerCase(), a]));
  const stripTashkeel = (s) => s.replace(/[\u064B-\u0652\u0670\u0640]/g, "");
  const detectLang = (s) => {
    const ar = (s.match(/[\u0621-\u064A]/g) || []).length;
    const latin = (s.match(/[A-Za-z]/g) || []).length;
    return ar >= latin ? "ar" : "en";
  };
  function toolTranslate(text) {
    const lang = detectLang(text);
    const src = lang === "ar" ? { ph: AR_PHRASES, w: AR_WORDS } : { ph: EN_PHRASES, w: EN_WORDS };
    const dst = lang === "ar" ? { w: EN_WORDS } : { w: AR_WORDS };
    const norm = stripTashkeel(text).replace(/[،,.!؟?;:]+/g, " ").trim();
    // 1) مطابقة عبارة كاملة
    if (src.ph[norm.toLowerCase()]) {
      return { from: lang, text: lang === "ar" ? src.ph[norm.toLowerCase()] : src.ph[text.trim().toLowerCase()] || src.ph[norm.toLowerCase()], mode: "phrase" };
    }
    // 2) ترجمة كلمة-كلمة
    let hits = 0, unknown = 0;
    const out = norm.split(/\s+/).map((tok) => {
      const k = tok.toLowerCase();
      const mapped = src.w[k] || dst.w[k] || (lang === "ar" ? AR_PHRASES[k] : null);
      if (mapped) { hits++; return mapped; }
      unknown++; return tok;
    }).join(" ");
    if (hits === 0) {
      return { from: lang, text: "", mode: "none", note: lang === "ar" ? "القاموس المحلي لا يغطي هذه الجملة" : "The local dictionary does not cover this sentence" };
    }
    return { from: lang, text: out, mode: "word", unknown };
  }

  // --- 4د. التلخيص ---
  const STOP = new Set("في من على إلى عن هذا هذه ذلك تلك أن إن كان كانت هو هي هم هن أنا أنت نحن لكن ثم أو و ف ب ل ك ما لا لم لن قد كل بعض حتى إذا مع عند بين بعد قبل فوق تحت أمام خلف و قد yes no the a an and or of to in on at is are was were be been it its this that for with as by i you he she we they me him her them my your our their do does did not so but if then than when what who how".split(" "));
  async function toolSummarize(conv) {
    const { locked, texts } = await convTexts(conv);
    if (locked) return { summary: T("asstLocked"), basis: 0, locked: true };
    if (!texts.length) return { summary: T("asstNoMsgs"), basis: 0 };
    const n = texts.length;
    const senders = {};
    let words = 0;
    const freq = {};
    for (const t of texts) {
      senders[t.sender] = (senders[t.sender] || 0) + 1;
      words += t.text.split(/\s+/).length;
      for (const w of t.text.toLowerCase().replace(/[،,.!؟?:;]+/g, " ").split(/\s+/)) {
        if (w.length > 2 && !STOP.has(w)) freq[w] = (freq[w] || 0) + 1;
      }
    }
    const top = Object.entries(freq).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([w]) => w);
    const most = Object.entries(senders).sort((a, b) => b[1] - a[1])[0];
    const span = `${fmtTime(texts[0].time)} → ${fmtTime(texts[texts.length - 1].time)}`;
    const lastFew = texts.slice(-3).map((t) => `• ${t.sender}: ${t.text.slice(0, 60)}${t.text.length > 60 ? "…" : ""}`).join("\n");
    const summary =
      `${T("asstSumBasis", n)}\n` +
      `${T("asstSumWords", words)} — ${span}\n` +
      `${T("asstSumTop")}: ${top.map((w) => "«" + w + "»").join(" ") || "—"}\n` +
      `${T("asstSumActive")}: ${most ? most[0] + " (" + most[1] + ")" : "—"}\n` +
      `${T("asstSumLast")}:\n${lastFew}`;
    return { summary, basis: n, words, top, most: most?.[0] };
  }

  // --- 4هـ. الإحصائيات ---
  async function toolStats(conv) {
    const { locked, texts } = await convTexts(conv);
    if (locked) return { total: 0, locked: true, summary: T("asstLocked") };
    const bySender = {};
    const hours = Array(24).fill(0);
    let chars = 0;
    for (const t of texts) {
      bySender[t.sender] = (bySender[t.sender] || 0) + 1;
      hours[new Date(t.time).getHours()]++;
      chars += t.text.length;
    }
    const busiest = hours.indexOf(Math.max(...hours));
    const lines = Object.entries(bySender).sort((a, b) => b[1] - a[1])
      .map(([s, c]) => `• ${s}: ${c} (${Math.round((c / Math.max(texts.length, 1)) * 100)}%)`).join("\n");
    return {
      total: texts.length, chars, bySender,
      summary: `${T("asstStatTotal", texts.length)} — ${T("asstStatChars", chars)}\n${lines || "—"}\n${T("asstStatHour", busiest)}`,
    };
  }

  // --- 4و. التذكيرات (محلية — تُخزن على الجهاز فقط) ---
  const REM_KEY = "yijeeb_assistant_reminders";
  let reminders = null;
  function loadRem() {
    if (reminders) return reminders;
    try { reminders = JSON.parse(localStorage.getItem(REM_KEY) || "[]"); } catch { reminders = []; }
    return reminders;
  }
  function saveRem() { try { localStorage.setItem(REM_KEY, JSON.stringify(loadRem())); } catch {} }
  const AR_DIGITS = { "٠": 0, "١": 1, "٢": 2, "٣": 3, "٤": 4, "٥": 5, "٦": 6, "٧": 7, "٨": 8, "٩": 9 };
  const toNum = (s) => Number(s.replace(/[٠-٩]/g, (d) => AR_DIGITS[d]));
  function parseWhen(s) {
    let m = s.match(/بعد\s*([٠-٩0-9]+)\s*(دقيقة|دقائق|دقيقتين|ساعة|ساعات|ساعتين|يوم|أيام)/);
    if (m) {
      const n = toNum(m[1]);
      const unit = m[2];
      const mult = unit === "دقيقة" || unit === "دقائق" ? 60_000
      : unit === "دقيقتين" ? 120_000
      : unit === "ساعة" || unit === "ساعات" ? 3_600_000
      : unit === "ساعتين" ? 7_200_000 : 86_400_000;
      return now() + n * mult;
    }
    m = s.match(/بعد\s*نصف\s*ساعة/);
    if (m) return now() + 1_800_000;
    if (/بعد\s*دقيقتين/.test(s)) return now() + 120_000;
    if (/بعد\s*ساعتين/.test(s)) return now() + 7_200_000;
    m = s.match(/الساعة\s*([٠-٩0-9]+)[:٫.]([٠-٩0-9]+)?/);
    if (m) {
      let hh = toNum(m[1]); const mm = m[2] ? toNum(m[2]) : 0;
      if (/(مساء|مساءً|pm)/i.test(s) && hh < 12) hh += 12;
      if (/(صباح|am)/i.test(s) && hh === 12) hh = 0;
      const d = new Date(); d.setHours(hh, mm, 0, 0);
      if (d.getTime() <= now()) d.setDate(d.getDate() + 1);
      return d.getTime();
    }
    if (/غدا|غداً|tomorrow/i.test(s)) {
      m = s.match(/([٠-٩0-9]+)\s*:?([٠-٩0-9]+)?/);
      const d = new Date(); d.setDate(d.getDate() + 1);
      const hh = m ? Math.min(23, toNum(m[1])) : 9;
      const mm = m && m[2] ? toNum(m[2]) : 0;
      d.setHours(hh, mm, 0, 0);
      return d.getTime();
    }
    return 0;
  }
  function toolRemind(text) {
    const at = parseWhen(text);
    if (!at) return { ok: false, text: "", at: 0 };
    let label = text
      .replace(/^ذكّرني|^ذكرني|^تذكير|^remind me/i, "")
      .replace(/بعد\s*[^،]*$/, "")
      .replace(/الساعة\s*[^،]*$/, "")
      .replace(/^بـ|^about|^to\s+/i, "").trim();
    if (!label) label = T("asstRemDefault");
    const r = { id: now() + Math.floor(Math.random() * 999), text: label.slice(0, 140), at, conv: h().activeConv ? convTitle(h().activeConv) : "", fired: false };
    loadRem().push(r); saveRem();
    audit("reminder.created", `${label.slice(0, 40)} @${new Date(at).toISOString()}`);
    return { ok: true, text: r.text, at };
  }

  // --- 4ز. المسودة مع بوابة الموافقة ---
  const pending = { approval: null, timer: null };
  function toolDraft(convName, text) {
    let conv = null;
    if (h().activeConv) conv = h().activeConv;
    if (convName) {
      const wanted = convName.trim().toLowerCase();
      conv = h().convs.find((c) => convTitle(c).toLowerCase() === wanted) ||
             h().convs.find((c) => c.peerUsername && c.peerUsername.toLowerCase() === wanted);
      // إصلاح: الاسم المذكور وغير موجود لا يعني المحادثة المفتوحة — كان قد يرسل لمحادثة خاطئة
      if (!conv) return { ok: false, reason: T("asstNoConv") };
    }
    if (!conv) return { ok: false, reason: T("asstNoConv") };
    if (!text) return { ok: false, reason: T("asstEmptyDraft") };
    return { ok: true, convId: conv.id, conv: convTitle(conv), text: text.trim().slice(0, 2000) };
  }

  /* ================== 5) المجدول — إطلاق التذكيرات المستحقة ================== */
  setInterval(() => {
    const R = loadRem();
    let dirty = false;
    for (const r of R) {
      if (!r.fired && r.at <= now()) {
        r.fired = true; dirty = true;
        audit("reminder.fired", r.text.slice(0, 40));
        bubble("assistant", `⏰ ${T("asstRemFired")}: ${r.text}`);
        try {
          if (Notification.permission === "granted") new Notification(T("appName"), { body: T("asstRemFired") + ": " + r.text, tag: "yijeeb-rem-" + r.id });
        } catch {}
      }
    }
    if (dirty) saveRem();
  }, 15000);

  /* ================== 6) المتحكم — الاستقبال والتنفيذ ================== */
  async function handle(input) {
    const text = input.trim();
    if (!text) return;
    bubble("user", text);
    await audit("intent", text.slice(0, 80));

    const { intent, needsApproval } = classify(text);
    if (intent === "deny") {
      bubble("assistant", T("asstDenied"));
      return;
    }

    if (intent === "chat") {
      bubble("assistant", T("asstFallback"));
      return;
    }

    // أدوات تتطلب موافقة صريحة
    if (intent === "draft") {
      const parsed = parseDraft(text);
      const d = toolDraft(parsed.to, parsed.text);
      const v = verify("draft", parsed, d);
      if (!d.ok || !v.ok) {
        bubble("assistant", d.reason || T("asstVerifyFail"));
        return;
      }
      showApproval(d);
      return;
    }
    if (intent === "clearAudit") {
      showAuditClear();
      return;
    }

    // الأدوات الآمنة — تنفيذ فوري ثم تحقق مستقل
    let args, result, v;
    try {
      switch (intent) {
        case "help": result = { text: T("asstHelp") }; break;
        case "search": {
          const q = text.replace(/^(ابحث|بحث|أبحث|هل ذكر|who said|find|search)\s*(عن|في|عن\s+في)?\s*/i, "").replace(/^عن\s*/i, "").trim();
          if (!q) { bubble("assistant", T("asstSearchQ")); return; }
          showTyping();
          const scope = h().activeConv ? "current" : "all";
          result = await toolSearch(q, scope);
          v = verify("search", { q }, result);
          hideTyping();
          renderSearch(q, result, v);
          return;
        }
        case "translate": {
          const body = text.replace(/^(ترجم|translate)[:\s]*/i, "").trim();
          if (!body) { bubble("assistant", T("asstTrQ")); return; }
          result = toolTranslate(body);
          v = verify("translate", {}, result);
          if (result.mode === "none") bubble("assistant", result.note);
          else bubble("assistant", `${result.mode === "phrase" ? "" : "≈ "}${result.text}\n— ${T("asstFrom")} ${result.from === "ar" ? "AR" : "EN"} ${v.ok ? "✓" : "⚠"}`);
          await audit("translate.done", result.mode);
          return;
        }
        case "summarize": {
          if (!h().activeConv) { bubble("assistant", T("asstNeedConv")); return; }
          showTyping();
          result = await toolSummarize(h().activeConv);
          v = verify("summarize", {}, result);
          hideTyping();
          bubble("assistant", result.summary + (v.ok ? `\n— ✓ ${T("asstVerified")}` : ""));
          return;
        }
        case "stats": {
          if (!h().activeConv) { bubble("assistant", T("asstNeedConv")); return; }
          showTyping();
          result = await toolStats(h().activeConv);
          v = verify("stats", {}, result);
          hideTyping();
          bubble("assistant", result.summary + (v.ok ? `\n— ✓ ${T("asstVerified")}` : ""));
          return;
        }
        case "remind": {
          result = toolRemind(text);
          v = verify("remind", {}, result);
          if (!result.ok) { bubble("assistant", T("asstRemHow")); return; }
          bubble("assistant", `⏰ ${T("asstRemSet")}: «${result.text}» — ${new Date(result.at).toLocaleString(h().locale)} ${v.ok ? "✓" : ""}`);
          return;
        }
        case "reminders": {
          const R = loadRem().filter((r) => !r.fired);
          result = R; v = verify("reminders", {}, result);
          bubble("assistant", R.length ? R.map((r, i) => `${i + 1}) ${r.text} — ${new Date(r.at).toLocaleString(h().locale)}`).join("\n") : T("asstRemEmpty"));
          return;
        }
        case "clearRem": {
          reminders = []; saveRem();
          bubble("assistant", "✓ " + T("asstRemCleared"));
          await audit("reminder.cleared", "all");
          return;
        }
        case "audit": {
          const check = await verifyLedger();
          result = check; v = verify("audit", {}, result);
          const L = loadLedger().slice(-12).reverse();
          const head = check.ok
            ? `✓ ${T("asstAuditOk", check.count)}`
            : `⚠ ${T("asstAuditBad", check.brokenAt)}`;
          bubble("assistant", head + "\n" + (L.map((e) => `#${e.seq} ${new Date(e.ts).toLocaleTimeString(h().locale)} ${e.action} — ${e.detail}`).join("\n") || T("asstAuditEmpty")));
          return;
        }
      }
    } catch (e) {
      hideTyping();
      bubble("assistant", "⚠ " + (e.message || T("asstErr")));
    }
  }

  function parseDraft(text) {
    // أنماط: «أرسل إلى أحمد: نص» / «send to ahmed: text» / «أرسل: نص» (للمحادثة المفتوحة)
    let m = text.match(/^(?:أرسل|ارسل|send)\s+(?:إلى|الى|to)\s+([^:：]+)[:：]\s*([\s\S]+)$/i);
    if (m) return { to: m[1].trim(), text: m[2].trim() };
    m = text.match(/^(?:أرسل|ارسل|send)[:：]\s*([\s\S]+)$/i);
    if (m) return { to: null, text: m[1].trim() };
    m = text.match(/^(?:اكتب لي|صيغ)\s+([\s\S]+)$/i);
    if (m) return { to: null, text: m[1].trim() };
    return { to: null, text: text.replace(/^(أرسل|ارسل|send)\s*/i, "").trim() };
  }

  /* ================== 7) واجهة المساعد ================== */
  function el(tag, cls, txt) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (txt !== undefined) e.textContent = txt;
    return e;
  }
  function bubble(who, text) {
    const box = $("asst-msgs");
    const div = el("div", "asst-msg " + (who === "user" ? "mine" : "other"));
    if (who !== "user") {
      const who1 = el("div", "asst-who", "✦ " + T("asstName"));
      div.appendChild(who1);
    }
    const span = el("span", "asst-text");
    span.textContent = text;
    div.appendChild(span);
    box.appendChild(div);
    box.scrollTop = box.scrollHeight;
  }
  function showTyping() { $("asst-typing").classList.remove("hidden"); $("asst-msgs").scrollTop = $("asst-msgs").scrollHeight; }
  function hideTyping() { $("asst-typing").classList.add("hidden"); }

  function renderSearch(q, results, v) {
    const box = $("asst-msgs");
    const div = el("div", "asst-msg other");
    div.appendChild(el("div", "asst-who", "✦ " + T("asstName")));
    const head = el("div", "asst-text");
    head.textContent = results.length
      ? T("asstSearchFound", results.filter((r) => !r.locked).length, q) + (v.ok ? " ✓" : "")
      : T("noResults") + ` «${q}»`;
    div.appendChild(head);
    for (const r of results.slice(0, 12)) {
      const row = el("button", "asst-result");
      if (r.locked) {
        row.textContent = `🔒 ${r.conv}`;
        row.disabled = true;
      } else {
        row.innerHTML = "";
        const c = el("b", null, r.conv + " · " + r.sender);
        const s = el("span", null, r.snippet.slice(0, 90) + (r.snippet.length > 90 ? "…" : ""));
        const sm = el("small", null, fmtTime(r.time));
        row.append(c, s, sm);
        row.onclick = () => {
          const conv = h().convs.find((c2) => c2.id === r.convId);
          if (!conv) return;
          closePanel();
          window.openConversation(conv).then(() => {
            setTimeout(() => {
              const target = document.querySelector(`[data-mid="${r.mid}"]`);
              if (target) {
                target.scrollIntoView({ behavior: "smooth", block: "center" });
                target.style.boxShadow = "0 0 0 2px var(--mint)";
                setTimeout(() => (target.style.boxShadow = ""), 1400);
              }
            }, 400);
          });
        };
      }
      div.appendChild(row);
    }
    box.appendChild(div);
    box.scrollTop = box.scrollHeight;
  }

  // إصدار مفتاح المجموعة الحالي (لمسودة الإرسال لمجموعة غير مفتوحة)
  async function currentGroupVersion(conv) {
    try {
      const st = await api(`/api/conversations/${conv.id}/key-state`);
      return st.current || 1;
    } catch { return 1; }
  }
  function showApproval(d) {
    clearApproval();
    const box = $("asst-msgs");
    const card = el("div", "asst-approval");
    card.appendChild(el("div", "asst-who", "🔐 " + T("asstApprovalTitle")));
    card.appendChild(el("p", null, `${T("asstApprovalTo")}: ${d.conv}`));
    card.appendChild(el("p", "asst-draft", d.text));
    const row = el("div", "asst-approval-row");
    const yes = el("button", "primary", T("send"));
    const no = el("button", "ghost", T("cancel"));
    yes.onclick = async () => {
      clearApproval();
      const conv = h().convs.find((c) => c.id === d.convId) || (h().activeConv?.id === d.convId ? h().activeConv : null);
      if (!conv) return bubble("assistant", T("asstNoConv"));
      // المفتاح يُشتق محليًا دون تبديل المحادثة المفتوحة — لا نص نثرًا للخادم
      const key = await keyFor(conv);
      if (!key) return bubble("assistant", T("keyNotReady"));
      const env = { k: "text", x: d.text, r: null };
      const { ciphertext, iv } = await window.YijCrypto.encrypt(key, JSON.stringify(env));
      h().socket.emit("message", {
        conversationId: conv.id, ciphertext, iv, type: "text",
        key_version: conv.type === "dm" ? 1 : await currentGroupVersion(conv),
      });
      await audit("send.approved", `${convTitle(conv)} · ${d.text.slice(0, 40)}`);
      bubble("assistant", `✓ ${T("asstSent")}`);
    };
    no.onclick = async () => {
      clearApproval();
      await audit("send.denied", d.text.slice(0, 40));
      bubble("assistant", T("asstCancelled"));
    };
    row.append(yes, no);
    card.appendChild(row);
    box.appendChild(card);
    box.scrollTop = box.scrollHeight;
    pending.approval = card;
    pending.timer = setTimeout(clearApproval, 5 * 60_000); // تنتهي الموافقة تلقائيًا بعد 5 دقائق
  }
  function clearApproval() {
    clearTimeout(pending.timer);
    pending.approval?.remove();
    pending.approval = null;
  }
  function showAuditClear() {
    clearApproval();
    const box = $("asst-msgs");
    const card = el("div", "asst-approval");
    card.appendChild(el("div", "asst-who", "⚠ " + T("asstClearAuditTitle")));
    card.appendChild(el("p", null, T("asstClearAuditNote")));
    const row = el("div", "asst-approval-row");
    const yes = el("button", "primary", T("asstYes"));
    const no = el("button", "ghost", T("cancel"));
    yes.onclick = () => {
      localStorage.removeItem(AUDIT_KEY); localStorage.removeItem(AUDIT_META_KEY); ledger = null;
      clearApproval();
      audit("ledger.reset", "explicit user approval");
      bubble("assistant", "✓ " + T("asstAuditCleared"));
    };
    no.onclick = () => { clearApproval(); bubble("assistant", T("asstCancelled")); };
    row.append(yes, no);
    card.appendChild(row);
    box.appendChild(card);
    box.scrollTop = box.scrollHeight;
    pending.approval = card;
    pending.timer = setTimeout(clearApproval, 5 * 60_000);
  }

  /* ================== 8) تركيب اللوحة ================== */
  function openPanel() {
    $("asst-panel").classList.remove("hidden");
    $("asst-input").focus();
    if (!$("asst-msgs").children.length) bubble("assistant", T("asstHello") + "\n\n" + T("asstHelp"));
  }
  function closePanel() { $("asst-panel").classList.add("hidden"); }

  function mount() {
    $("assistant-btn").addEventListener("click", () => {
      $("asst-panel").classList.contains("hidden") ? openPanel() : closePanel();
    });
    $("asst-close").addEventListener("click", closePanel);
    $("asst-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const v = $("asst-input").value.trim();
      if (!v) return;
      $("asst-input").value = "";
      // وضع وكلاء الخادم: يفوَّض الإدخال لوحدة الوكلاء (agents.js) بدل المساعد المحلي
      if (window.YijAgents && window.YijAgents.mode() === "server") {
        window.YijAgents.submit(v);
        return;
      }
      handle(v);
    });
    // شرائح سريعة
    document.querySelectorAll(".asst-chip").forEach((chip) => {
      chip.addEventListener("click", () => handle(chip.dataset.q || chip.textContent));
    });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount);
  else mount();

  window.YijAssistant = { handle, openPanel, closePanel, verifyLedger };
})();
