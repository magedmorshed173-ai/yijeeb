"use strict";
/* ============================================================
   سجل الأدوات (ToolRegistry) — كل أداة: عقد + تنفيذ + جمع أدلة (probe).
   لا أداة تُستدعى إلا عبر ExecutionEngine (بوابة سياسات ← موافقة ← تنفيذ ← تحقق).
   ------------------------------------------------------------
   قيود يجيب الأمنية المعمول بها هنا:
   - الخادم لا يرى نص الرسائل أبدًا (E2EE) — كل الأدوات تعمل على
     محتوى يوفره المستخدم نفسه (قاعدة معرفة/ذاكرة/وسائط بيانات عامة) فقط.
   - data.query: اتصال readonly على قاعدة يجيب + قائمة أعمدة بيضاء —
     لا عمود ciphertext ولا أي محتوى مشفر في أي ناتج.
   - الإشعار المتبادل بين مستخدمين يتطلب اشتراك محادثة (فحص SQL).
   - كشف اللغة معرَّف هنا محليًا (_detect_lang) — لا استيراد من الوكلاء
     (منع الاستيراد الدائري: إصلاح عيب v0.1 السابق).
   ============================================================ */
const fs = require("fs");
const path = require("path");
const { ToolContract, ToolResult, EvidenceArtifact, newId, utcnow, sha256Hex } = require("../core/models");

/* ------------------- أدوات لغوية محلية (inline — لا استيراد دائري) ------------------- */
const stripTashkeel = (s) => String(s || "").replace(/[\u064B-\u0652\u0670\u0640]/g, "");

function _detect_lang(text) {
  const s = String(text || "");
  const ar = (s.match(/[\u0621-\u064A]/g) || []).length;
  const latin = (s.match(/[A-Za-z]/g) || []).length;
  return ar >= latin ? "ar" : "en";
}

// قاموس محلي ثنائي الاتجاه — نفس قوائم المساعد العميلي (assistant.js) للاتساق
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

// محلل توقيت عربي للتذكيرات — نفس منطق المساعد العميلي مع تخزين خادمي دائم
const AR_DIGITS = { "٠": 0, "١": 1, "٢": 2, "٣": 3, "٤": 4, "٥": 5, "٦": 6, "٧": 7, "٨": 8, "٩": 9 };
function _toNum(s) { return Number(String(s).replace(/[٠-٩]/g, (d) => AR_DIGITS[d])); }
function parseWhen(text) {
  const s = String(text || "");
  let m = s.match(/بعد\s*([٠-٩0-9]+)\s*(دقيقة|دقائق|دقيقتين|ساعة|ساعات|ساعتين|يوم|أيام)/);
  if (m) {
    const n = _toNum(m[1]);
    const unit = m[2];
    const mult = (unit === "دقيقة" || unit === "دقائق") ? 60_000
      : (unit === "دقيقتين") ? 120_000
      : (unit === "ساعة" || unit === "ساعات") ? 3_600_000
      : (unit === "ساعتين") ? 7_200_000 : 86_400_000;
    return Date.now() + n * mult;
  }
  if (/بعد\s*نصف\s*ساعة/.test(s)) return Date.now() + 1_800_000;
  if (/بعد\s*دقيقتين/.test(s)) return Date.now() + 120_000;
  if (/بعد\s*ساعتين/.test(s)) return Date.now() + 7_200_000;
  m = s.match(/الساعة\s*([٠-٩0-9]+)[:٫.]([٠-٩0-9]+)?/);
  if (m) {
    let hh = _toNum(m[1]); const mm = m[2] ? _toNum(m[2]) : 0;
    if (/(مساء|مساءً|pm)/i.test(s) && hh < 12) hh += 12;
    if (/(صباح|am)/i.test(s) && hh === 12) hh = 0;
    const d = new Date(); d.setHours(hh, mm, 0, 0);
    if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1);
    return d.getTime();
  }
  if (/غدا|غداً|tomorrow/i.test(s)) {
    m = s.match(/([٠-٩0-9]+)\s*:?([٠-٩0-9]+)?/);
    const d = new Date(); d.setDate(d.getDate() + 1);
    const hh = m ? Math.min(23, _toNum(m[1])) : 9;
    const mm = m && m[2] ? _toNum(m[2]) : 0;
    d.setHours(hh, mm, 0, 0);
    return d.getTime();
  }
  return 0;
}

// تطبيع وتجزئة للبحث وتقييم النتائج
function _tokens(q) {
  return new Set(stripTashkeel(String(q || "")).toLowerCase().replace(/[،,.!؟?:;]+/g, " ").split(/\s+/).filter((t) => t.length > 1));
}
function _score(queryTokens, text) {
  const t = stripTashkeel(String(text || "")).toLowerCase();
  let hits = 0;
  for (const tk of queryTokens) if (t.includes(tk)) hits++;
  return hits / Math.max(queryTokens.size, 1);
}

/* ============================== الأدوات ============================== */
class Tool {
  constructor(ctx) { this.ctx = ctx; }
}

/* --- 1) قاعدة المعرفة: كتابة --- */
class KbWriteTool extends Tool {
  contract = ToolContract({
    name: "kb.write", description: "حفظ ملاحظة/معلومة في قاعدة معرفة المستخدم مع مصدرها",
    permission: "kb.write", requires_approval: false,
    input_schema: { key: "string", value: "string", source: "string?" }, result_display: ["key"],
  });
  execute(args, actorId) {
    const key = String(args.key || "").trim().slice(0, 120);
    const value = String(args.value || "").trim().slice(0, 4000);
    if (!key || !value) return ToolResult({ success: false, error: "المفتاح والقيمة مطلوبان" });
    const entry = { id: newId("kb"), owner_id: String(actorId), key, value, source: String(args.source || "user").slice(0, 200), created_at: utcnow() };
    this.ctx.store.insertKb(entry);
    return ToolResult({ success: true, data: { id: entry.id, key: entry.key, value: entry.value, source: entry.source, created_at: entry.created_at } });
  }
  probe(_action, actorId, result) {
    if (!result || !result.success || !result.data) return [];
    // إصلاح: كان الفحص يقرأ action.args.id (غير موجود) فيفشل دائمًا رغم نجاح الكتابة
    const row = this.ctx.store.getKb(result.data.id, String(actorId));
    if (row && row.key === result.data.key && row.value === result.data.value) {
      return [EvidenceArtifact("readback", "إعادة قراءة من المخزن: الملاحظة محفوظة بنفس المفتاح والقيمة", { found: true })];
    }
    return [EvidenceArtifact("readback", "إعادة القراءة لم تجد الملاحظة بالقيمة نفسها", { found: false })];
  }
}

/* --- 2) قاعدة المعرفة: بحث (المتقدم يشير دائمًا إلى kb["source"] — إصلاح عيب v0.1) --- */
class KbSearchTool extends Tool {
  contract = ToolContract({
    name: "kb.search", description: "بحث في قاعدة معرفة المستخدم — المتقدم يضيف الاستشهاد بالمصدر لكل نتيجة",
    permission: "kb.read", requires_approval: false,
    input_schema: { q: "string", limit: "number?", advanced: "boolean?" }, result_display: ["results"],
  });
  execute(args, actorId) {
    const q = String(args.q || "").trim();
    if (!q) return ToolResult({ success: false, error: "استعلام البحث فارغ" });
    const limit = Math.max(1, Math.min(Number(args.limit) || 20, 50));
    const qTokens = _tokens(q);
    const rows = this.ctx.store.listKb(String(actorId), null, 500);
    const results = rows
      .map((row) => {
        const score = Math.max(_score(qTokens, row.key), _score(qTokens, row.value) * 0.9);
        return { id: row.id, key: row.key, value: row.value, source: row.source, created_at: row.created_at, score };
      })
      .filter((r) => r.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
    // في الوضع المتقدم: كل نتيجة تحمل المصدر صراحةً للاستشهاد (kb["source"])
    if (args.advanced === true) {
      for (const r of results) r.citation = r.source;
    }
    return ToolResult({ success: true, data: { results, count: results.length, query: q, advanced: args.advanced === true } });
  }
  probe(_action, _actorId, result) {
    if (!result.success) return [];
    return [EvidenceArtifact("snapshot", "لقطة ناتج البحث من قاعدة المعرفة (" + result.data.count + " نتيجة)", { row_count: result.data.count })];
  }
}

/* --- 3) كشف اللغة (inline) --- */
class LangDetectTool extends Tool {
  contract = ToolContract({
    name: "lang.detect", description: "كشف لغة النص (عربية/لاتينية) قواعديًا — بلا نموذج",
    permission: "translate.run", requires_approval: false,
    input_schema: { text: "string" }, result_display: ["lang"],
  });
  execute(args) {
    const text = String(args.text || "").trim();
    if (!text) return ToolResult({ success: false, error: "النص فارغ" });
    return ToolResult({ success: true, data: { lang: _detect_lang(text), chars: text.length } });
  }
  probe(_a, _u, result) {
    return result.success ? [EvidenceArtifact("receipt", "كشف اللغة: " + result.data.lang + " (" + result.data.chars + " حرف)")] : [];
  }
}

/* --- 4) الترجمة القاعدية المحلية --- */
class TranslateTool extends Tool {
  contract = ToolContract({
    name: "translate.run", description: "ترجمة عربية↔إنجليزية بقاموس محلي (عبارات ثم كلمة-كلمة) — بلا خدمات خارجية",
    permission: "translate.run", requires_approval: false,
    input_schema: { text: "string", to: "string?" }, result_display: ["text"],
  });
  execute(args) {
    const text = String(args.text || "").trim();
    if (!text) return ToolResult({ success: false, error: "النص فارغ" });
    const lang = _detect_lang(text);
    const target = args.to ? String(args.to).toLowerCase() : (lang === "ar" ? "en" : "ar");
    if (!["ar", "en"].includes(target)) {
      return ToolResult({ success: false, error: "القاموس المحلي يغطي العربية والإنجليزية فقط (المطلوب: " + target + ")" });
    }
    const src = lang === "ar" ? { ph: AR_PHRASES, w: AR_WORDS } : { ph: EN_PHRASES, w: EN_WORDS };
    // إصلاح: إن كانت لغة الهدف هي لغة النص أصلًا فلا معنى للترجمة — كان القاموس يرتد
    // إلى اللغة الأخرى فينتج نصًا خاطئ اللغة
    if (target === lang) {
      return ToolResult({ success: true, data: { from: lang, to: target, text, mode: "same", note: "النص أصلاً بلغة الهدف" } });
    }
    const norm = stripTashkeel(text).replace(/[،,.!؟?;:]+/g, " ").trim();
    // 1) مطابقة عبارة كاملة
    if (src.ph[norm.toLowerCase()]) {
      return ToolResult({ success: true, data: { from: lang, to: target, text: src.ph[norm.toLowerCase()], mode: "phrase" } });
    }
    // 2) ترجمة كلمة-كلمة
    let hits = 0;
    const out = norm.split(/\s+/).map((tok) => {
      const mapped = src.w[tok.toLowerCase()];
      if (mapped) { hits++; return mapped; }
      return tok;
    }).join(" ");
    if (hits === 0) {
      return ToolResult({ success: true, data: { from: lang, to: target, text: "", mode: "none", note: "القاموس المحلي لا يغطي هذه الجملة" } });
    }
    return ToolResult({ success: true, data: { from: lang, to: target, text: out, mode: "word", unknown: norm.split(/\s+/).length - hits } });
  }
  probe(_a, _u, result) {
    if (!result.success) return [];
    return [EvidenceArtifact("receipt", "ترجمة (" + result.data.mode + ") من " + result.data.from + " إلى " + result.data.to + " — طول الناتج " + (result.data.text || "").length)];
  }
}

/* --- 5) التذكيرات الشخصية (خادمية دائمة) --- */
class ReminderManageTool extends Tool {
  contract = ToolContract({
    name: "reminder.manage", description: "إنشاء/عرض/إلغاء تذكيرات شخصية — تُخزن على الخادم وتُطلق إشعارًا عند استحقاقها",
    permission: "reminder.manage", requires_approval: false,
    input_schema: { op: "create|list|dismiss", text: "string?", at_ms: "number?", reminder_id: "string?" },
    result_display: ["reminders"],
  });
  execute(args, actorId) {
    const op = String(args.op || "list");
    if (op === "create") {
      const text = String(args.text || "").trim().slice(0, 140);
      const at = Number(args.at_ms) > 0 ? Number(args.at_ms) : parseWhen(String(args.raw_text || args.text || ""));
      if (!text) return ToolResult({ success: false, error: "نص التذكير مطلوب" });
      if (!at || at <= Date.now()) return ToolResult({ success: false, error: "وقت التذكير غير صالح — مثال: «بعد 10 دقائق» أو «الساعة 9 مساءً»" });
      // حد التذكيرات النشطة لكل مستخدم — منع إغراق المخزن والإشعارات
      if (this.ctx.store.listReminders(String(actorId), true, 1000).length >= 200) {
        return ToolResult({ success: false, error: "بلغت حد التذكيرات النشطة (200) — ألغِ بعضها أولًا" });
      }
      const r = { id: newId("rem"), user_id: String(actorId), text, remind_at: at, created_at: utcnow() };
      this.ctx.store.insertReminder(r);
      return ToolResult({ success: true, data: { id: r.id, text: r.text, at: new Date(at).toISOString(), op } });
    }
    if (op === "dismiss") {
      const ok = this.ctx.store.dismissReminder(String(args.reminder_id || ""), String(actorId));
      return ok ? ToolResult({ success: true, data: { dismissed: args.reminder_id, op } })
        : ToolResult({ success: false, error: "تذكير غير معروف أو مُلغى سابقًا" });
    }
    const rows = this.ctx.store.listReminders(String(actorId), true, 50);
    return ToolResult({ success: true, data: { op, reminders: rows.map((r) => ({ id: r.id, text: r.text, at: new Date(r.remind_at).toISOString() })) } });
  }
  probe(action, actorId, result) {
    if (!result.success) return [];
    if (action.args.op === "create") {
      const row = this.ctx.store.getReminder(result.data.id, String(actorId));
      return [EvidenceArtifact("readback", row ? "التذكير محفوظ في المخزن الدائم ويستحق في " + new Date(row.remind_at).toISOString() : "التذكير غير موجود بعد الكتابة", { found: !!row })];
    }
    return [EvidenceArtifact("receipt", "عملية تذكير: " + result.data.op)];
  }
}

/* --- 6) الإشعارات (لنفس المستخدم افتراضيًا؛ للمستخدمين الآخرين يتطلب اشتراك محادثة) --- */
class NotificationManageTool extends Tool {
  contract = ToolContract({
    name: "notification.manage", description: "إنشاء/عرض/تعليم إشعارات — الإرسال لمستخدم آخر يتطلب اشتراك محادثة مشتركة",
    permission: "notification.send", requires_approval: false,
    input_schema: { op: "send|list|mark_read", text: "string?", to_user_id: "string?", notification_id: "string?" },
    result_display: ["notifications"],
  });
  _sharesConversation(a, b) {
    const yb = this.ctx.yijeeb;
    if (!yb || !yb.db) return null; // بلا قاعدة يجيب — يُمنع الإرسال المتبادل احتياطًا
    try {
      const row = yb.db.prepare(
        "SELECT COUNT(*) AS n FROM conversation_members a JOIN conversation_members b ON a.conversation_id = b.conversation_id WHERE a.user_id = ? AND b.user_id = ?"
      ).get(Number(a), Number(b));
      return row.n > 0;
    } catch { return null; }
  }
  _userExists(id) {
    const yb = this.ctx.yijeeb;
    if (!yb || !yb.db) return true; // في البيئات المعزولة بلا قاعدة يجيب لا نمنع الاختبار
    try { return !!yb.db.prepare("SELECT 1 FROM users WHERE id = ?").get(Number(id)); } catch { return false; }
  }
  execute(args, actorId) {
    const op = String(args.op || "list");
    if (op === "send") {
      const text = String(args.text || "").trim().slice(0, 500);
      if (!text) return ToolResult({ success: false, error: "نص الإشعار مطلوب" });
      const to = args.to_user_id ? String(args.to_user_id) : String(actorId);
      if (to !== String(actorId)) {
        if (!this._userExists(to)) return ToolResult({ success: false, error: "المستخدم المستهدف غير موجود" });
        const shared = this._sharesConversation(actorId, to);
        if (shared !== true) {
          return ToolResult({ success: false, error: "الإرسال لمستخدم آخر يتطلب اشتراك محادثة مشتركة موثقة" });
        }
      }
      const n = { id: newId("notif"), to_user_id: to, text, sender_id: String(actorId), due_at: "", created_at: utcnow() };
      this.ctx.store.insertNotification(n);
      if (this.ctx.push && this.ctx.push.ready) {
        try {
          const p = this.ctx.push.sendToUser(Number(to), { title: "يجيب", body: text, data: { source: "agent" } });
          if (p && p.catch) p.catch(() => { /* الدفع اختياري */ });
        } catch { /* الدفع اختياري */ }
      }
      return ToolResult({ success: true, data: { id: n.id, to: to, text, op } });
    }
    if (op === "mark_read") {
      const ok = this.ctx.store.markNotificationRead(String(args.notification_id || ""), String(actorId));
      return ok ? ToolResult({ success: true, data: { marked: args.notification_id, op } })
        : ToolResult({ success: false, error: "إشعار غير معروف" });
    }
    const rows = this.ctx.store.listNotifications(String(actorId), args.unread_only === true, 50);
    return ToolResult({ success: true, data: { op, notifications: rows.map((r) => ({ id: r.id, text: r.text, status: r.status, sender: r.sender_id, created_at: r.created_at })) } });
  }
  probe(action, actorId, result) {
    if (!result.success) return [];
    if (action.args.op === "send") {
      // إصلاح: كان الفحص يبحث في إشعارات المرسل لا المستلم — فشل خاطئ في الإرسال المتبادل
      const row = this.ctx.store.getNotification(result.data.id);
      const ok = row && row.to_user_id === String(result.data.to);
      return [EvidenceArtifact("readback", ok ? "الإشعار مقروء عكسًا من مخزن المستلم" : "الإشعار غير موجود بعد الكتابة", { found: !!ok })];
    }
    return [EvidenceArtifact("receipt", "عملية إشعار: " + result.data.op)];
  }
}

/* --- 7) مسودة تواصل (بوابة مزدوجة: موافقة خادمية ثم موافقة عميل مشفرة) --- */
class CommDraftTool extends Tool {
  contract = ToolContract({
    name: "comm.draft", description: "تحضير مسودة رسالة لمحادثة — تصل العميل مقترحةً ولا تُرسل إلا بعد موافقة المستخدم والتشفير طرف-لطرف",
    permission: "comm.draft", requires_approval: true,
    input_schema: { conversation_id: "number", text: "string" }, result_display: ["draft"],
  });
  execute(args, actorId) {
    const convId = Number(args.conversation_id);
    const text = String(args.text || "").trim().slice(0, 2000);
    if (!Number.isInteger(convId) || convId <= 0) return ToolResult({ success: false, error: "معرف المحادثة مطلوب" });
    if (!text) return ToolResult({ success: false, error: "نص المسودة فارغ" });
    // فحص عضوية (دفاع في العمق): لا مسودة لمحادثة لا ينتسب إليها صاحبها
    const yb = this.ctx.yijeeb;
    if (yb && yb.db) {
      try {
        const ok = yb.db.prepare("SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ?").get(convId, Number(actorId));
        if (!ok) return ToolResult({ success: false, error: "لا تنتسب إلى هذه المحادثة" });
      } catch { /* القاعدة غير متاحة — يُقبل في بيئة الاختبار المعزولة */ }
    }
    const d = { id: newId("draft"), owner_id: String(actorId), conversation_id: String(convId), text, created_at: utcnow() };
    this.ctx.store.insertDraft(d);
    // إشعار العميل: مسودة مقترحة — الإرسال الفعلي يتم من العميل عبر مسار E2EE بعد موافقته
    if (this.ctx.emitToUser) this.ctx.emitToUser(String(actorId), "agent:draft", { draft_id: d.id, conversation_id: convId, text });
    return ToolResult({ success: true, data: { draft: { id: d.id, conversation_id: convId, text, delivered_to: String(actorId) } } });
  }
  probe(_action, _actorId, result) {
    if (!result.success) return [];
    const row = this.ctx.store.getDraft(result.data.draft.id, result.data.draft.delivered_to);
    return [EvidenceArtifact("receipt", row ? "مسودة مسجلة ومُسلَّمة إلى صاحبها (بلا إرسال خادمي)" : "المسودة غير موجودة بعد الكتابة", { found: !!row, draft_id: result.data.draft.id })];
  }
}

/* --- 8) المستندات (مع دليل document_identity — إصلاح عيب v0.1 الخامس) --- */
class DocCreateTool extends Tool {
  contract = ToolContract({
    name: "doc.create", description: "إنشاء مستند Markdown على الخادم تحت بيانات المستخدم — مع بصمة SHA-256 لهويته",
    permission: "document.create", requires_approval: false,
    input_schema: { title: "string", content: "string" }, result_display: ["document"],
  });
  execute(args, actorId) {
    const title = String(args.title || "").trim().slice(0, 140) || "مستند";
    const content = String(args.content || "").slice(0, 200_000);
    if (!content.trim()) return ToolResult({ success: false, error: "محتوى المستند فارغ" });
    const id = newId("doc");
    const p = path.join(this.ctx.store.docsDir, id + ".md");
    fs.writeFileSync(p, "# " + title + "\n\n" + content, "utf8");
    try { fs.chmodSync(p, 0o600); } catch { /* بعض الأنظمة */ }
    const bytes = fs.statSync(p).size;
    const rec = { id, owner_id: String(actorId), title, path: p, bytes, sha256: sha256Hex(fs.readFileSync(p)), created_at: utcnow() };
    this.ctx.store.insertDoc(rec);
    return ToolResult({ success: true, data: { document: { id, title, bytes, sha256: rec.sha256, path: p, created_at: rec.created_at } } });
  }
  probe(action, _actorId, result) {
    if (!result.success) return [];
    const doc = result.data.document;
    // إعادة قراءة الملف وإعادة حساب البصمة — هوية مستقلة عن التنفيذ
    try {
      const bytes = fs.readFileSync(doc.path);
      const match = sha256Hex(bytes) === doc.sha256 && bytes.length === doc.bytes && bytes.length > 0;
      return [EvidenceArtifact("document_identity",
        "هوية المستند «" + doc.title + "» (" + doc.bytes + " بايت)", { match, sha256: doc.sha256, bytes: bytes.length })];
    } catch {
      return [EvidenceArtifact("document_identity", "تعذر إعادة قراءة المستند «" + doc.title + "»", { match: false })];
    }
  }
}

/* --- 9) التقارير (Markdown منظّم يُخزن مستندًا وقاعدة معرفة) --- */
class ReportGenerateTool extends Tool {
  contract = ToolContract({
    name: "report.generate", description: "إنتاج تقرير من أقسام مرتبة — يُخزن مستندًا مع بصمة هوية ويُلخص في قاعدة المعرفة",
    permission: "report.generate", requires_approval: false,
    input_schema: { title: "string", sections: "array{heading,body}" }, result_display: ["report"],
  });
  execute(args, actorId) {
    const title = String(args.title || "").trim().slice(0, 140) || "تقرير";
    const sections = Array.isArray(args.sections) ? args.sections.slice(0, 30) : [];
    if (!sections.length) return ToolResult({ success: false, error: "أقسام التقرير مطلوبة" });
    const md = sections.map((s, i) =>
      "## " + (i + 1) + ". " + String(s.heading || "").slice(0, 120) + "\n\n" + String(s.body || "").slice(0, 8000)
    ).join("\n\n");
    const docTool = this.ctx.registry.get("doc.create");
    const docRes = docTool.execute({ title, content: md }, actorId);
    if (!docRes.success) return ToolResult({ success: false, error: "فشل حفظ مستند التقرير: " + docRes.error });
    const doc = docRes.data.document;
    this.ctx.store.insertKb({ id: newId("kb"), owner_id: String(actorId), key: "تقرير: " + title, value: "تقرير محفوظ (" + doc.bytes + " بايت، sha256 " + doc.sha256.slice(0, 12) + "…)", source: "report.generate", created_at: utcnow() });
    return ToolResult({ success: true, data: { report: { title, sections: sections.length, bytes: doc.bytes, sha256: doc.sha256, doc_id: doc.id } } });
  }
  probe(action, _actorId, result) {
    if (!result.success) return [];
    const docTool = this.ctx.registry.get("doc.create");
    const ev = docTool.probe({ args: {} }, null, { success: true, data: { document: { title: result.data.report.title, path: path.join(this.ctx.store.docsDir, result.data.report.doc_id + ".md"), bytes: result.data.report.bytes, sha256: result.data.report.sha256 } } });
    return ev.map((e) => e.kind === "document_identity"
      ? EvidenceArtifact("document_identity", "هوية تقرير «" + result.data.report.title + "» — " + result.data.report.sections + " أقسام", e.payload)
      : e);
  }
}

/* --- 10) التحليلات (بيانات وصفية فقط — لا محتوى رسائل) --- */
class AnalyticsSummaryTool extends Tool {
  contract = ToolContract({
    name: "analytics.summary", description: "إحصاءات وصفية من محادثات المستخدم نفسه (عدود/توقيت) — لا يقرأ نص الرسائل المشفرة أبدًا",
    permission: "analytics.read", requires_approval: false,
    input_schema: {}, result_display: ["summary"],
  });
  _scope(yb, actorId) {
    try {
      return yb.db.prepare("SELECT conversation_id FROM conversation_members WHERE user_id = ?").all(Number(actorId)).map((r) => r.conversation_id);
    } catch { return null; }
  }
  execute(_args, actorId) {
    const yb = this.ctx.yijeeb;
    if (!yb || !yb.db) return ToolResult({ success: true, data: { summary: { available: false, note: "قاعدة يجيب غير متاحة في هذه البيئة" } } });
    // إصلاح خصوصية: الإحصاءات مقصورة على محادثات المستخدم نفسه — كانت أعدادًا عامة
    // (كل المستخدمين/المحادثات) تُكشف لأي مستخدم مصادق خلف بوابات وكلاء
    const ids = this._scope(yb, actorId);
    if (ids === null) return ToolResult({ success: false, error: "تعذر تحديد نطاق محادثاتك" });
    if (!ids.length) {
      return ToolResult({ success: true, data: { summary: { available: true, conversations: 0, messages_total: 0, messages_last_24h: 0, busiest_hour_utc: null } } });
    }
    try {
      const ph = ids.map(() => "?").join(",");
      const scope = `conversation_id IN (${ph})`;
      const msgs = yb.db.prepare(`SELECT COUNT(*) AS c FROM messages WHERE ${scope}`).get(...ids).c;
      const msgs24 = yb.db.prepare(`SELECT COUNT(*) AS c FROM messages WHERE ${scope} AND time > ?`).get(...ids, Date.now() - 86_400_000).c;
      // ساعة الذروة — توقيت فقط، لا محتوى
      const rows = yb.db.prepare(`SELECT strftime('%H', time / 1000, 'unixepoch') AS h, COUNT(*) AS c FROM messages WHERE ${scope} GROUP BY h ORDER BY c DESC LIMIT 1`).get(...ids);
      return ToolResult({ success: true, data: { summary: { available: true, conversations: ids.length, messages_total: msgs, messages_last_24h: msgs24, busiest_hour_utc: rows ? rows.h + ":00" : null } } });
    } catch (e) {
      return ToolResult({ success: false, error: "فشل الاستعلام الوصفي: " + e.message });
    }
  }
  probe(_a, _u, result) {
    if (!result.success) return [];
    return [EvidenceArtifact("snapshot", "لقطة إحصاءات وصفية (" + JSON.stringify(result.data.summary) + ")", { row_count: result.data.summary.messages_total ?? 0 })];
  }
}

/* --- 11) استعلام بيانات بأعمدة بيضاء (readonly حصريًا) --- */
// قائمة بيضاء مقفلة — كل مجموعة تُبنى لاحترام نطاق محادثات المستخدم نفسه (لا بيانات عابرة للمستخدمين)
const DATA_WHITELIST = Object.freeze({
  overview: {
    note: "عدّ محادثاتك ورسائلها (لا بيانات المستخدمين الآخرين)",
    build: (ph) => `SELECT (SELECT COUNT(*) FROM conversations WHERE id IN (${ph})) AS conversations,
                           (SELECT COUNT(*) FROM messages WHERE conversation_id IN (${ph})) AS messages`,
  },
  messages_daily: {
    note: "عدد رسائلك يوميًا (توقيت فقط)",
    build: (ph) => `SELECT date(time / 1000, 'unixepoch') AS day, COUNT(*) AS messages FROM messages WHERE conversation_id IN (${ph}) GROUP BY day ORDER BY day DESC LIMIT 30`,
  },
});
class DataQueryTool extends Tool {
  contract = ToolContract({
    name: "data.query", description: "استعلامات وصفية معدودة بقائمة بيضاء على اتصال readonly — نطاق محادثاتك فقط",
    permission: "data.query", requires_approval: false,
    input_schema: { dataset: "overview|messages_daily" }, result_display: ["rows"],
  });
  _scope(yb, actorId) {
    try {
      return yb.db.prepare("SELECT conversation_id FROM conversation_members WHERE user_id = ?").all(Number(actorId)).map((r) => r.conversation_id);
    } catch { return null; }
  }
  execute(args, actorId) {
    const name = String(args.dataset || "");
    const ds = DATA_WHITELIST[name];
    if (!ds) return ToolResult({ success: false, error: "مجموعة بيانات غير مسموحة — المسموح: " + Object.keys(DATA_WHITELIST).join(", ") });
    const yb = this.ctx.yijeeb;
    if (!yb || !yb.db) return ToolResult({ success: false, error: "قاعدة يجيب غير متاحة في هذه البيئة" });
    // إصلاح خصوصية: النطاق محادثات المستخدم نفسه — كانت الاستعلامات تعيد أعدادًا عالمية
    // وقائمة أسماء المستخدمين (users_recent) لأي مستخدم مصادق
    const ids = this._scope(yb, actorId);
    if (ids === null) return ToolResult({ success: false, error: "تعذر تحديد نطاق محادثاتك" });
    if (!ids.length) return ToolResult({ success: true, data: { dataset: name, note: ds.note, rows: name === "overview" ? [{ conversations: 0, messages: 0 }] : [] } });
    try {
      // معاملات موضعية ?1..?N — تُستخدم في أكثر من استعلام فرعي بالمقابل نفسه
      const ph = ids.map((_, i) => "?" + (i + 1)).join(",");
      const rows = yb.db.prepare(ds.build(ph)).all(...ids);
      return ToolResult({ success: true, data: { dataset: name, note: ds.note, rows } });
    } catch (e) {
      return ToolResult({ success: false, error: "فشل الاستعلام: " + e.message });
    }
  }
  probe(_a, _u, result) {
    if (!result.success) return [];
    // دليل مستقل: لا عمود مشفر في الناتج — فحص أسماء الأعمدة الفعلية
    const leaked = (result.data.rows || []).some((r) => Object.keys(r).some((k) => /ciphertext|iv|wrapped|secret|password|username|public_key/i.test(k)));
    return [EvidenceArtifact("receipt", leaked ? "تحذير: عمود حساس في الناتج!" : "استعلام بيضاء نظيف — لا أعمدة حساسة (" + result.data.dataset + ")", { found: !leaked })];
  }
}

/* --- 12) لوحة المعلومات (حالة الإطار للمستخدم) --- */
class DashboardSnapshotTool extends Tool {
  contract = ToolContract({
    name: "dashboard.snapshot", description: "لحظة حالة لإطار الوكلاء: معلومات قاعدة المعرفة/الذاكرة/التذكيرات + رأس السجل + سلامته",
    permission: "dashboard.view", requires_approval: false,
    input_schema: {}, result_display: ["snapshot"],
  });
  execute(_args, actorId) {
    const uid = String(actorId);
    const integrity = this.ctx.ledger.verifyIntegrity();
    const snap = {
      kb_entries: this.ctx.store.listKb(uid, null, 1000).length,
      memories: this.ctx.memory.recall(uid, { limit: 1000 }).length,
      active_reminders: this.ctx.store.listReminders(uid, true, 1000).length,
      unread_notifications: this.ctx.store.listNotifications(uid, true, 1000).length,
      pending_approvals: this.ctx.store.listApprovals(uid, false).length,
      ledger_head_seq: this.ctx.store.ledgerHead() ? this.ctx.store.ledgerHead().seq : 0,
      ledger_integrity: integrity.ok ? "سليمة" : "مكسورة!",
      generated_at: utcnow(),
    };
    return ToolResult({ success: true, data: { snapshot: snap } });
  }
  probe(_a, _u, result) {
    if (!result.success) return [];
    return [EvidenceArtifact("receipt", "لحظة حالة عند " + result.data.snapshot.generated_at + " — السجل: " + result.data.snapshot.ledger_integrity)];
  }
}

/* --- 13) التصدير (موافقة إلزامية من العقد) --- */
const EXPORT_KINDS = Object.freeze({ kb: "قاعدة المعرفة", memory: "الذاكرة", reminders: "التذكيرات", notifications: "الإشعارات" });
class ExportDataTool extends Tool {
  contract = ToolContract({
    name: "export.data", description: "تصدير بيانات المستخدم (kb/memory/reminders/notifications) إلى ملف JSON موقّع ببصمة — يتطلب موافقة",
    permission: "data.export", requires_approval: true,
    input_schema: { kind: "kb|memory|reminders|notifications" }, result_display: ["export"],
  });
  execute(args, actorId) {
    const kind = String(args.kind || "");
    if (!EXPORT_KINDS[kind]) return ToolResult({ success: false, error: "نوع تصدير غير معروف — المسموح: " + Object.keys(EXPORT_KINDS).join(", ") });
    let items;
    if (kind === "kb") items = this.ctx.store.listKb(String(actorId), null, 10_000);
    else if (kind === "memory") items = this.ctx.memory.recall(String(actorId), { limit: 10_000 });
    else if (kind === "reminders") items = this.ctx.store.listReminders(String(actorId), false, 10_000);
    else items = this.ctx.store.listNotifications(String(actorId), false, 10_000);
    const payload = { kind, count: items.length, exported_at: utcnow(), owner: String(actorId), items };
    const id = newId("exp");
    const p = path.join(this.ctx.store.exportDir, id + ".json");
    const body = JSON.stringify(payload, null, 2);
    fs.writeFileSync(p, body, "utf8");
    try { fs.chmodSync(p, 0o600); } catch { /* بعض الأنظمة */ }
    const sha = sha256Hex(fs.readFileSync(p));
    this.ctx.store.insertExport({ id, owner_id: String(actorId), kind, path: p, count: items.length, sha256: sha, created_at: utcnow() });
    return ToolResult({ success: true, data: { export: { id, kind, count: items.length, bytes: body.length, sha256: sha, path: p } } });
  }
  probe(_action, actorId, result) {
    if (!result.success) return [];
    const exp = result.data.export;
    // لقطة + قراءة عكسية مستقلة: إعادة قراءة الملف ومطابقة العدد والبصمة
    try {
      const again = JSON.parse(fs.readFileSync(exp.path, "utf8"));
      const ok = again.count === exp.count && again.kind === exp.kind && sha256Hex(fs.readFileSync(exp.path)) === exp.sha256;
      return [
        EvidenceArtifact("snapshot", "لقطة التصدير (" + exp.count + " سجل، " + exp.kind + ")", { row_count: exp.count }),
        EvidenceArtifact("readback", ok ? "إعادة قراءة الملف: العدد والبصمة مطابقان" : "إعادة قراءة الملف: عدم تطابق!", { found: ok }),
      ];
    } catch {
      return [EvidenceArtifact("readback", "تعذر إعادة قراءة ملف التصدير", { found: false })];
    }
  }
}

/* --- 14) الاستيراد (موافقة إلزامية + تحقق مخطط) --- */
const IMPORT_LIMITS = Object.freeze({ max_items: 5000, max_item_bytes: 8000 });
class ImportDataTool extends Tool {
  contract = ToolContract({
    name: "import.data", description: "استيراد عناصر JSON إلى قاعدة معرفة/ذاكرة المستخدم — يتطلب موافقة وتحقق مخطط لكل عنصر",
    permission: "data.import", requires_approval: true,
    input_schema: { kind: "kb|memory", items: "array{key?,value}|array{kind?,content}" }, result_display: ["import"],
  });
  execute(args, actorId) {
    const kind = String(args.kind || "");
    if (kind !== "kb" && kind !== "memory") return ToolResult({ success: false, error: "نوع استيراد غير معروف — المسموح: kb, memory" });
    const items = Array.isArray(args.items) ? args.items : null;
    if (!items || !items.length) return ToolResult({ success: false, error: "قائمة عناصر مطلوبة" });
    if (items.length > IMPORT_LIMITS.max_items) return ToolResult({ success: false, error: "عدد العناصر يتجاوز الحد (" + IMPORT_LIMITS.max_items + ")" });
    let inserted = 0;
    const rejected = [];
    const ids = [];
    for (const it of items) {
      if (kind === "kb") {
        const key = String((it && it.key) || "").trim().slice(0, 120);
        const value = String((it && it.value) || "").trim().slice(0, IMPORT_LIMITS.max_item_bytes);
        if (!key || !value) { rejected.push("عنصر بلا مفتاح/قيمة"); continue; }
        const id = newId("kb");
        this.ctx.store.insertKb({ id, owner_id: String(actorId), key, value, source: "import", created_at: utcnow() });
        ids.push(id);
        inserted++;
      } else {
        const content = String((it && it.content) || "").trim().slice(0, IMPORT_LIMITS.max_item_bytes);
        const itemKind = ["personal", "preference", "task"].includes(it && it.kind) ? it.kind : "personal";
        if (!content) { rejected.push("عنصر بلا محتوى"); continue; }
        const entry = this.ctx.memory.remember(String(actorId), { kind: itemKind, content, source: "import" });
        if (entry) ids.push(entry.id);
        inserted++;
      }
    }
    return ToolResult({ success: true, data: { import: { kind, requested: items.length, inserted, rejected: rejected.length, owner: String(actorId), ids } } });
  }
  probe(_action, actorId, result) {
    if (!result.success) return [];
    const imp = result.data.import;
    // إصلاح: القراءة العكسية تتحقق من معرفات هذا الاستيراد تحديدًا — كان العدّ الكلي
    // لعناصر "import" يجعل أي استيراد ثانٍ يفشل التحقق
    const check = (id) => imp.kind === "kb"
      ? !!this.ctx.store.getKb(id, String(actorId))
      : (() => { const m = this.ctx.store.getMemory(id); return !!(m && m.owner_id === String(actorId)); })();
    const sample = (imp.ids || []).slice(0, 200);
    const ok = sample.length > 0 && sample.every(check);
    return [EvidenceArtifact("readback",
      "قراءة عكسية: " + sample.filter(check).length + " من " + sample.length + " معرفًا مستوردًا موجودًا في المخزن", { found: ok })];
  }
}

/* --- 15) الأرشفة والاسترجاع --- */
class ArchiveManageTool extends Tool {
  contract = ToolContract({
    name: "archive.manage", description: "أرشفة عنصر (قاعدة معرفة/مستند) واسترجاعه — الأرشيف معزول بكل مستخدم",
    permission: "archive.manage", requires_approval: false,
    input_schema: { op: "archive|list|restore", ref_kind: "kb|doc", ref_id: "string?", reason: "string?", archive_id: "string?" },
    result_display: ["archives"],
  });
  // قراءة جسم المستند الفعلي (بدون ترويسة doc.create) — الأرشفة كانت تحفظ نصًا بديلًا
  _docBody(doc) {
    try {
      const raw = fs.readFileSync(doc.path, "utf8");
      const marker = "# " + doc.title + "\n\n";
      return raw.startsWith(marker) ? raw.slice(marker.length) : raw;
    } catch { return null; }
  }
  execute(args, actorId) {
    const op = String(args.op || "list");
    const uid = String(actorId);
    if (op === "archive") {
      const refKind = String(args.ref_kind || "kb");
      const refId = String(args.ref_id || "");
      let src = null;
      if (refKind === "kb") src = this.ctx.store.getKb(refId, uid);
      else {
        const doc = this.ctx.store.getDoc(refId, uid);
        if (doc) {
          const body = this._docBody(doc);
          if (body == null) return ToolResult({ success: false, error: "تعذر قراءة المستند من القرص للأرشفة" });
          src = { key: doc.title, value: body, source: "doc" };
        }
      }
      if (!src) return ToolResult({ success: false, error: "العنصر غير موجود أو ليس ملكك" });
      // إصلاح: يُحفظ المحتوى الفعلي (حتى 200KB) لا وصف «مستند (N بايت)» — الاسترجاع كان يفقد النص
      const content = String(src.value).slice(0, 200_000);
      const rec = { id: newId("arc"), owner_id: uid, kind: refKind, ref_id: refId, name: src.key, content, size_bytes: content.length, reason: String(args.reason || "").slice(0, 300), archived_by: uid, archived_at: utcnow() };
      this.ctx.store.insertArchive(rec);
      if (refKind === "kb") this.ctx.store.deleteKb(refId, uid);
      return ToolResult({ success: true, data: { archives: [{ id: rec.id, name: rec.name, kind: refKind, archived_at: rec.archived_at }], op } });
    }
    if (op === "restore") {
      const arc = this.ctx.store.getArchive(String(args.archive_id || ""), uid);
      if (!arc) return ToolResult({ success: false, error: "أرشيف غير موجود أو ليس ملكك" });
      if (arc.kind === "kb") {
        this.ctx.store.insertKb({ id: newId("kb"), owner_id: uid, key: arc.name, value: arc.content, source: "archive-restored", created_at: utcnow() });
      } else {
        const docTool = this.ctx.registry.get("doc.create");
        const res = docTool.execute({ title: arc.name, content: arc.content }, uid);
        if (!res.success) return ToolResult({ success: false, error: "فشلت إعادة إنشاء المستند: " + res.error });
      }
      this.ctx.store.deleteArchive(arc.id, uid);
      return ToolResult({ success: true, data: { archives: [{ restored: arc.name, kind: arc.kind }], op } });
    }
    const rows = this.ctx.store.listArchives(uid, 50);
    return ToolResult({ success: true, data: { op, archives: rows.map((r) => ({ id: r.id, name: r.name, kind: r.kind, archived_at: r.archived_at, reason: r.reason })) } });
  }
  probe(action, actorId, result) {
    if (!result.success) return [];
    if (action.args.op === "archive") {
      const rows = this.ctx.store.listArchives(String(actorId), 200);
      const found = rows.some((r) => r.id === result.data.archives[0].id);
      return [EvidenceArtifact("readback", found ? "العنصر في الأرشيف ومحذوف من مصدره" : "الأرشيف غير موجود بعد الكتابة", { found })];
    }
    return [EvidenceArtifact("receipt", "عملية أرشفة: " + result.data.op)];
  }
}

/* --- 16) صحة التكاملات (بوابة دفاع في العمق) --- */
class IntegrationHealthTool extends Tool {
  contract = ToolContract({
    name: "integration.health", description: "فحص حالة الخدمات المتاحة للإطار (دفع/قاعدة/تصدير) — قراءة فقط",
    permission: "integration.read", requires_approval: false,
    input_schema: {}, result_display: ["services"],
  });
  execute() {
    const services = {
      web_push: this.ctx.push && this.ctx.push.ready ? "متصل (VAPID)" : "غير متصل",
      agents_db: "متصل (node:sqlite)",
      yijeeb_readonly: this.ctx.yijeeb && this.ctx.yijeeb.db ? "متصل (readonly)" : "غير متاح",
      exports_dir: "متاح على الخادم", // لا مسار خادمي يُكشف للعميل
      outbound_apis: "مُعطَّل بالتصميم — لا مكالمات خارجية في v1",
    };
    return ToolResult({ success: true, data: { services } });
  }
  probe(_a, _u, result) {
    if (!result.success) return [];
    return [EvidenceArtifact("snapshot", "لقطة صحة الخدمات", { row_count: Object.keys(result.data.services).length })];
  }
}

/* --- 17) سجل التدقيق (قراءة + سلامة) --- */
class AuditQueryTool extends Tool {
  contract = ToolContract({
    name: "audit.query", description: "عرض ذيل سجل التدقيق + التحقق من سلامة السلسلة والارتكازات — قراءة فقط",
    permission: "audit.read", requires_approval: false,
    input_schema: { limit: "number?" }, result_display: ["events", "integrity"],
  });
  execute(args, actorId) {
    const limit = Math.max(1, Math.min(Number(args.limit) || 12, 50));
    // إصلاح خصوصية: عرض سجل المستخدم نفسه فقط — الذيل العالمي كان يكشف نشاط الآخرين
    // (ملخصات موافقات تحتوي نصوص ذاكرة/إشعارات ومعرفات تنفيذهم)
    const events = this.ctx.ledger.tailForUser(String(actorId), limit);
    const integrity = this.ctx.ledger.verifyIntegrity();
    return ToolResult({ success: true, data: { events, integrity, scope: "user" } });
  }
  probe(_a, _u, result) {
    if (!result.success) return [];
    return [EvidenceArtifact("receipt", "فحص سجل: " + result.data.integrity.events + " حدثًا — " + (result.data.integrity.ok ? "السلسلة سليمة" : "مشاكل: " + result.data.integrity.problems.length), { found: result.data.integrity.ok })];
  }
}

/* --- 18) تاريخ التحقق (للوكيل التقريري verifier) --- */
class VerifyHistoryTool extends Tool {
  contract = ToolContract({
    name: "verify.history", description: "استرجاع سجل تنفيذ (job_id) مع حكم المدقق وأدلته — قراءة فقط",
    permission: "verify.execute", requires_approval: false,
    input_schema: { job_id: "string" }, result_display: ["record"],
  });
  execute(args, actorId) {
    const rec = this.ctx.engine.getRecord(String(args.job_id || ""));
    // إصلاح ملكية: سجل تنفيذ المستخدم الآخر لا يُقرأ — كان أي مستخدم يملك job_id
    // (ومعرفات الوظائف تظهر في سجل التدقيق العالمي) يستطيع قراءة نتيجة تنفيذ غيره
    if (!rec || rec.user_id !== String(actorId)) return ToolResult({ success: false, error: "سجل تنفيذ غير معروف" });
    return ToolResult({
      success: true,
      data: { record: { job_id: rec.job_id, status: rec.status, tool: rec.action.tool, verified: rec.verified, evidence: rec.tool_result ? rec.tool_result.evidence : [] } },
    });
  }
  probe(_a, _u, result) {
    if (!result.success) return [];
    return [EvidenceArtifact("receipt", "سجل " + result.data.record.job_id + ": " + result.data.record.status)];
  }
}

/* --- 19) شرح السياسات (للوكيل التقريري policy) --- */
class PolicyExplainTool extends Tool {
  contract = ToolContract({
    name: "policy.explain", description: "شرح عقد أداة: صلاحيتها ومتطلب الموافقة ومخطط مدخلاتها — بلا أي تنفيذ",
    permission: "policy.explain", requires_approval: false,
    input_schema: { tool: "string" }, result_display: ["contract"],
  });
  execute(args) {
    return this.ctx.guard.explain(String(args.tool || ""));
  }
  probe(_a, _u, result) {
    if (!result.success) return [];
    return [EvidenceArtifact("receipt", "شرح عقد الأداة " + result.data.tool)];
  }
}

/* --- 20) الذاكرة الشخصية --- */
class MemoryManageTool extends Tool {
  contract = ToolContract({
    name: "memory.manage", description: "تذكر/استرجاع/نسيان ذاكرات شخصية معزولة بكل مستخدم",
    permission: "memory.manage", requires_approval: false,
    input_schema: { op: "remember|recall|forget|preference", content: "string?", memory_id: "string?", kinds: "array?" },
    result_display: ["memories"],
  });
  execute(args, actorId) {
    const op = String(args.op || "recall");
    const uid = String(actorId);
    if (op === "remember" || op === "preference") {
      const entry = op === "preference"
        ? this.ctx.memory.savePreference(uid, "personal", String(args.content || ""))
        : this.ctx.memory.remember(uid, { kind: String(args.kind || "personal"), content: String(args.content || "") });
      if (!entry) return ToolResult({ success: false, error: "محتوى الذاكرة فارغ" });
      return ToolResult({ success: true, data: { memories: [{ id: entry.id, kind: entry.kind, content: entry.content }], op } });
    }
    if (op === "forget") {
      const ok = this.ctx.memory.forget(String(args.memory_id || ""), uid);
      return ok ? ToolResult({ success: true, data: { memories: [{ forgotten: args.memory_id }], op } })
        : ToolResult({ success: false, error: "ذاكرة غير معروفة أو ليست ملكك" });
    }
    const kinds = Array.isArray(args.kinds) ? args.kinds : (args.kind ? [String(args.kind)] : null);
    const rows = this.ctx.memory.recall(uid, { kinds, limit: 50 });
    return ToolResult({ success: true, data: { op, memories: rows.map((r) => ({ id: r.id, kind: r.kind, content: r.content, permanent: !!r.permanent })) } });
  }
  probe(action, actorId, result) {
    if (!result.success) return [];
    if (action.args.op === "remember" || action.args.op === "preference") {
      const row = this.ctx.memory.get(result.data.memories[0].id);
      const ownerOk = row && row.owner_id === String(actorId);
      return [EvidenceArtifact("readback", ownerOk ? "الذاكرة مقروءة عكسًا ومالكها صحيح" : "فشل قراءة الذاكرة أو مالك خاطئ", { found: !!ownerOk })];
    }
    return [EvidenceArtifact("receipt", "عملية ذاكرة: " + result.data.op)];
  }
}

/* --- 21) المهام: إنشاء (موافقة إلزامية من العقد) --- */
class TaskCreateTool extends Tool {
  contract = ToolContract({
    name: "task.create", description: "إنشاء مهمة جديدة بعنوان ومسؤول وموعد — موافقة إلزامية قبل الإنشاء",
    permission: "task.manage", requires_approval: true,
    input_schema: { title: "string", description: "string?", assignee: "string?", due_date: "string?" },
    result_display: ["task_id", "title"],
  });
  execute(args, actorId) {
    const title = String(args.title || "").trim().slice(0, 200);
    if (!title) return ToolResult({ success: false, error: "عنوان المهمة فارغ" });
    const rec = {
      id: newId("task"), owner_id: String(actorId), title,
      description: String(args.description || "").slice(0, 2000),
      assignee: String(args.assignee || "").slice(0, 80),
      due_date: String(args.due_date || "").slice(0, 60),
      created_at: utcnow(),
    };
    this.ctx.store.insertTask(rec);
    return ToolResult({ success: true, data: { task_id: rec.id, title: rec.title, status: "open", assignee: rec.assignee, due_date: rec.due_date } });
  }
  probe(action, actorId, result) {
    if (!result.success) return [];
    const row = this.ctx.store.getTask(result.data.task_id, String(actorId));
    const ok = row && row.title === result.data.title && row.status === "open";
    return [EvidenceArtifact("readback", ok ? "إعادة قراءة من المخزن: المهمة مفتوحة بنفس العنوان والمالك" : "إعادة القراءة لم تجد المهمة كما نُشئت", { found: !!ok })];
  }
}

/* --- 22) المهام: تحديث الحالة (موافقة إلزامية من العقد) --- */
class TaskUpdateTool extends Tool {
  contract = ToolContract({
    name: "task.update", description: "تحديث حالة مهمة (open/done/cancelled) — موافقة إلزامية قبل التعديل",
    permission: "task.manage", requires_approval: true,
    input_schema: { task_id: "string", status: "string" }, result_display: ["task_id", "status"],
  });
  execute(args, actorId) {
    const taskId = String(args.task_id || "");
    const status = String(args.status || "");
    if (!taskId) return ToolResult({ success: false, error: "معرف المهمة مطلوب" });
    if (!["open", "done", "cancelled"].includes(status)) {
      return ToolResult({ success: false, error: "حالة غير صالحة — المسموح: open/done/cancelled" });
    }
    const before = this.ctx.store.getTask(taskId, String(actorId));
    if (!before) return ToolResult({ success: false, error: "مهمة غير موجودة أو ليست ملكك" });
    const ok = this.ctx.store.updateTaskStatus(taskId, String(actorId), status);
    if (!ok) return ToolResult({ success: false, error: "فشل تحديث المهمة" });
    const row = this.ctx.store.getTask(taskId, String(actorId));
    return ToolResult({ success: true, data: { task_id: taskId, status: row.status, title: row.title, previous_status: before.status } });
  }
  probe(action, actorId, result) {
    if (!result.success) return [];
    const row = this.ctx.store.getTask(String(action.args.task_id || ""), String(actorId));
    const ok = row && row.status === result.data.status;
    return [EvidenceArtifact("readback", ok ? "إعادة قراءة: حالة المهمة مطابقة بعد التحديث" : "إعادة القراءة لا تطابق الحالة المطلوبة", { found: !!ok })];
  }
}

/* --- 23) المهام: العرض (قراءة فقط — معزولة بالمالك) --- */
class TaskListTool extends Tool {
  contract = ToolContract({
    name: "task.list", description: "عرض مهام المستخدم (اختياريًا بحالة محددة) — قراءة فقط معزولة بالمالك",
    permission: "task.manage", requires_approval: false,
    input_schema: { status: "string?" }, result_display: ["tasks"],
  });
  execute(args, actorId) {
    const status = ["open", "done", "cancelled"].includes(String(args.status || "")) ? String(args.status) : null;
    const rows = this.ctx.store.listTasks(String(actorId), status, 100);
    return ToolResult({
      success: true,
      data: {
        op: status || "all",
        tasks: rows.map((r) => ({ id: r.id, title: r.title, status: r.status, assignee: r.assignee, due_date: r.due_date, created_at: r.created_at })),
      },
    });
  }
  probe(_a, _u, result) {
    if (!result.success) return [];
    const open = result.data.tasks.filter((t) => t.status === "open").length;
    return [EvidenceArtifact("snapshot", "لقطة مهام: " + result.data.tasks.length + " مهمة — " + open + " مفتوحة", { row_count: result.data.tasks.length })];
  }
}

/* --- 24) الجدولة (P1-4): إجراء مستقبلي بموافقة مرتبطة — التنفيذ عبر المحرك عند الاستحقاق --- */
const SCHEDULE_ACTIONS = Object.freeze({
  "task.create": "إنشاء مهمة",
  "notification.manage": "إشعار",
  "kb.write": "ملاحظة معرفة",
});
class ScheduleManageTool extends Tool {
  contract = ToolContract({
    name: "schedule.manage", description: "جدولة إجراء مستقبلي (مهمة/إشعار/ملاحظة) — موافقة إلزامية عند الإنشاء، والتنفيذ عند الاستحقاق عبر المحرك نفسه",
    permission: "schedule.manage", requires_approval: true,
    input_schema: { op: "create|list|cancel", text: "string?", at_ms: "number?", action: "object?", schedule_id: "string?" },
    result_display: ["schedules"],
  });
  execute(args, actorId, action) {
    const op = String(args.op || "list");
    if (op === "create") {
      const text = String(args.text || "").trim().slice(0, 140);
      const at = Number(args.at_ms) > 0 ? Number(args.at_ms) : parseWhen(String(args.raw_text || args.text || ""));
      if (!text) return ToolResult({ success: false, error: "نص الجدولة مطلوب" });
      if (!at || at <= Date.now()) return ToolResult({ success: false, error: "وقت الجدولة غير صالح — مثال: «بعد 10 دقائق» أو «الساعة 9 مساءً»" });
      const inner = args.action && typeof args.action === "object" ? args.action : null;
      if (!inner) return ToolResult({ success: false, error: "الإجراء المجدول مطلوب" });
      const toolName = String(inner.tool || "");
      if (!SCHEDULE_ACTIONS[toolName]) {
        return ToolResult({ success: false, error: "الإجراء غير مسموح للجدولة — المسموح: " + Object.keys(SCHEDULE_ACTIONS).join(", ") });
      }
      const innerArgs = inner.args && typeof inner.args === "object" ? { ...inner.args } : {};
      if (toolName === "task.create") {
        const t = String(innerArgs.title || "").trim().slice(0, 200);
        if (!t) return ToolResult({ success: false, error: "عنوان المهمة المجدولة مطلوب" });
        innerArgs.title = t;
        innerArgs.description = String(innerArgs.description || "").slice(0, 500) || "مجدولة عبر وكيل الجدولة";
        innerArgs.assignee = String(innerArgs.assignee || "").slice(0, 80);
        innerArgs.due_date = String(innerArgs.due_date || "").slice(0, 60);
      } else if (toolName === "notification.manage") {
        const tx = String(innerArgs.text || "").trim().slice(0, 500);
        if (!tx) return ToolResult({ success: false, error: "نص الإشعار المجدول مطلوب" });
        innerArgs.op = "send";
        innerArgs.text = tx;
      } else if (toolName === "kb.write") {
        const k = String(innerArgs.key || "").trim().slice(0, 120);
        const v = String(innerArgs.value || "").trim().slice(0, 2000);
        if (!k || !v) return ToolResult({ success: false, error: "مفتاح/قيمة الملاحظة المجدولة مطلوبان" });
        innerArgs.key = k; innerArgs.value = v;
        innerArgs.source = String(innerArgs.source || "schedule").slice(0, 200);
      }
      const id = newId("sched");
      const payload = { tool: toolName, args: innerArgs, summary: String(inner.summary || SCHEDULE_ACTIONS[toolName]).slice(0, 160) };
      this.ctx.store.insertSchedule({
        id, owner_id: String(actorId), text, run_at: at,
        action_json: JSON.stringify(payload),
        approval_id: String((action && action.approval_id) || ""),
        created_at: utcnow(),
      });
      return ToolResult({ success: true, data: { op, schedules: [{ id, text, run_at: new Date(at).toISOString(), action: payload }] } });
    }
    if (op === "cancel") {
      const ok = this.ctx.store.cancelSchedule(String(args.schedule_id || ""), String(actorId));
      return ok
        ? ToolResult({ success: true, data: { op, schedules: [{ cancelled: args.schedule_id }] } })
        : ToolResult({ success: false, error: "جدولة غير معروفة أو منفَّذة سابقًا" });
    }
    const rows = this.ctx.store.listSchedules(String(actorId), args.pending_only !== false, 50);
    return ToolResult({
      success: true,
      data: {
        op,
        schedules: rows.map((r) => ({
          id: r.id, text: r.text, run_at: new Date(r.run_at).toISOString(),
          action: JSON.parse(r.action_json), status: r.status,
        })),
      },
    });
  }
  probe(action, actorId, result) {
    if (!result.success) return [];
    if (action.args.op === "create") {
      const row = this.ctx.store.getSchedule(result.data.schedules[0].id, String(actorId));
      const ok = row && row.status === "pending";
      return [EvidenceArtifact("readback", ok
        ? "الجدولة محفوظة في المخزن الدائم وتستحق في " + new Date(row.run_at).toISOString()
        : "الجدولة غير موجودة بعد الكتابة", { found: !!ok })];
    }
    return [EvidenceArtifact("receipt", "عملية جدولة: " + result.data.op)];
  }
}

/* ============================== السجل ============================== */
class ToolRegistry {
  constructor(ctx) {
    this.ctx = ctx;
    const tools = [
      new KbWriteTool(ctx), new KbSearchTool(ctx), new LangDetectTool(ctx), new TranslateTool(ctx),
      new ReminderManageTool(ctx), new NotificationManageTool(ctx), new CommDraftTool(ctx),
      new DocCreateTool(ctx), new ReportGenerateTool(ctx), new AnalyticsSummaryTool(ctx),
      new DataQueryTool(ctx), new DashboardSnapshotTool(ctx), new ExportDataTool(ctx),
      new ImportDataTool(ctx), new ArchiveManageTool(ctx), new IntegrationHealthTool(ctx),
      new AuditQueryTool(ctx), new VerifyHistoryTool(ctx), new PolicyExplainTool(ctx),
      new MemoryManageTool(ctx), new TaskCreateTool(ctx), new TaskUpdateTool(ctx), new TaskListTool(ctx),
      new ScheduleManageTool(ctx),
    ];
    this._byName = new Map(tools.map((t) => [t.contract.name, t]));
  }
  register(tool) { this._byName.set(tool.contract.name, tool); }
  get(name) { return this._byName.get(String(name)) || null; }
  names() { return [...this._byName.keys()]; }
  contracts() { return [...this._byName.values()].map((t) => t.contract); }
}

module.exports = {
  ToolRegistry, Tool, _detect_lang, parseWhen, _tokens, _score,
  AR_PHRASES, AR_WORDS, DATA_WHITELIST, EXPORT_KINDS, IMPORT_LIMITS,
};
