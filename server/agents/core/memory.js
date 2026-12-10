"use strict";
/* محرك الذاكرة (MemoryEngine) — ذاكرة شخصية معزولة بكل مستخدم.
   الاسترجاع يفلتر بـ owner_id إلزاميًا في طبقة التخزين نفسها (SQL) —
   لا تسريب بين المستخدمين إطلاقًا، والوكيل لا يستطيع تجاوزه لأن الواجهة لا تسمح.
   (نفس عقود wakil core/memory.py مع تخزين دائم في agents.db) */
const { newId, utcnow } = require("./models");

class MemoryEngine {
  constructor(store) {
    this.store = store;
  }

  // كتابة
  remember(ownerId, { scope = "personal", kind = "personal", content = "", source = "user", permanent = false } = {}) {
    const text = String(content || "").trim();
    if (!text) return null;
    const entry = {
      id: newId("mem"), owner_id: String(ownerId), scope, kind,
      content: text.slice(0, 2000), source,
      permanent: permanent === true, created_at: utcnow(),
    };
    this.store.insertMemory(entry);
    return entry;
  }

  savePreference(ownerId, scope, content) {
    return this.remember(ownerId, { scope, kind: "preference", content, source: "user", permanent: true });
  }

  // قراءة — فلتر المالك في الاستعلام نفسه
  recall(ownerId, { kinds = null, limit = 100 } = {}) {
    return this.store.listMemories(String(ownerId), kinds, limit);
  }

  get(memoryId) {
    return this.store.getMemory(memoryId);
  }

  // حذف — المالك فقط
  forget(memoryId, ownerId) {
    return this.store.deleteMemory(memoryId, String(ownerId));
  }
}

module.exports = { MemoryEngine };
