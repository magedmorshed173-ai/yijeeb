"use strict";
/* وكيل البحث السريع — بحث فوري في قاعدة معرفة المستخدم (وضع متقدم اختياري). */
const { Agent } = require("./base");
const { ProposedAction, AgentOutput } = require("../core/models");

class SearchAgent extends Agent {
  constructor() {
    super();
    this.name = "search";
    this.description = "البحث السريع والمتقدم في قاعدة المعرفة الشخصية";
  }

  run(package_, user, rt) {
    void user; void rt;
    const advanced = /متقدم|advanced/i.test(package_.request.message);
    const q = package_.request.message
      .replace(/^(ابحث|أبحث|دوّر|دور|اعثر|أوجد|بحث)\s*(عن|في)?\s*/i, "")
      .replace(/\s*(بحث\s*متقدم|بشكل متقدم|advanced)\s*$/i, "")
      .trim();
    if (!q) {
      return AgentOutput(this.name, "اكتب ما تبحث عنه — مثال: «ابحث عن موعد الاجتماع» أو «ابحث متقدمًا عن المشروع».", []);
    }
    return AgentOutput(this.name, "أبحث في قاعدة معرفتك" + (advanced ? " (وضع متقدم مع الاستشهاد بالمصدر)" : "") + "…",
      [ProposedAction({ tool: "kb.search", args: { q, limit: advanced ? 20 : 10, advanced }, summary: "بحث عن: " + q.slice(0, 70) })]);
  }
}

module.exports = { SearchAgent };
