"use strict";
/* وكيل الذاكرة — ذاكرة شخصية معزولة بكل مستخدم (فلتر المالك في SQL نفسه). */
const { Agent } = require("./base");
const { ProposedAction, AgentOutput } = require("../core/models");

class MemoryAgent extends Agent {
  constructor() {
    super();
    this.name = "memory";
    this.description = "إدارة الذاكرة الشخصية والتفضيلات — معزولة بكل مستخدم في طبقة التخزين";
  }

  run(package_, user, rt) {
    void user; void rt;
    const m = package_.request.message;

    // نسيان: «انسَ <id>» / «امسح ذاكرة <id>»
    const forgetMatch = m.match(/(?:انسَ|انسي|امسح ذاكرة|احذف ذاكرة)\s+(mem_[0-9a-f]+)/i);
    if (forgetMatch) {
      return AgentOutput(this.name, "سأنسي هذه الذاكرة (لن ألمس ذاكرات غيرك أبدًا).", [
        ProposedAction({ tool: "memory.manage", args: { op: "forget", memory_id: forgetMatch[1] }, summary: "نسيان ذاكرة: " + forgetMatch[1] }),
      ]);
    }

    // استرجاع: «ماذا تتذكر» / «اعرض ذاكرتي» / «ذاكرتي»
    if (/(ماذا تتذكر|اعرض ذاكرتي|ذاكرتي|الذاكرة|ماذا تعرف عني|recall)/i.test(m)) {
      return AgentOutput(this.name, "أسترجع ذاكرتك الشخصية…", [
        ProposedAction({ tool: "memory.manage", args: { op: "recall" }, summary: "استرجاع الذاكرة الشخصية" }),
      ]);
    }

    // حفظ: «احفظ/تذكر أن …»
    const saveMatch = m.match(/^(?:احفظ|احفظي|تذكر|تذكّر|remember)\s+(?:أن|ان|that)?\s*([\s\S]+)$/i);
    if (saveMatch) {
      const content = saveMatch[1].trim().slice(0, 2000);
      const pref = /تفضيل|أفضل|افضل|أريد دائمًا|prefer/i.test(m);
      return AgentOutput(this.name, pref ? "سأحفظ هذا كتفضيل دائم في ذاكرتك." : "سأحفظ هذا في ذاكرتك الشخصية.", [
        ProposedAction({
          tool: "memory.manage",
          args: pref ? { op: "preference", content } : { op: "remember", content },
          summary: "حفظ في الذاكرة: " + content.slice(0, 60),
        }),
      ]);
    }

    return AgentOutput(this.name, "أسترجع ذاكرتك… (لتذكر جديد: «احفظ أن …»، وللنسيان: «انسَ mem_…»)", [
      ProposedAction({ tool: "memory.manage", args: { op: "recall" }, summary: "استرجاع الذاكرة" }),
    ]);
  }
}

module.exports = { MemoryAgent };
