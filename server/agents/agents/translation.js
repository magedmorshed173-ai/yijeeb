"use strict";
/* وكيل الترجمة — كشف لغة قواعدي + ترجمة قاموس محلي (عربية↔إنجليزية).
   بلا خدمات خارجية — الخصوصية أولًا. ملاحظة: كشف اللغة معرَّف داخل
   execution/tools.js محليًا (لا استيراد من الوكلاء — منع الاستيراد الدائري). */
const { Agent } = require("./base");
const { ProposedAction, AgentOutput } = require("../core/models");

class TranslationAgent extends Agent {
  constructor() {
    super();
    this.name = "translation";
    this.description = "الترجمة المحلية عربية↔إنجليزية (عبارات ثم كلمة-كلمة) مع كشف لغة قواعدي";
  }

  run(package_, user, rt) {
    void user; void rt;
    const body = package_.request.message
      .replace(/^(ترجم|ترجمي|translate)[:：]?\s*/i, "")
      .replace(/^(إلى\s*(الإنجليزية|العربية|ar|en))\s*/i, "")
      .trim();
    if (!body) {
      return AgentOutput(this.name, "اكتب النص بعد كلمة «ترجم» — مثال: «ترجم: صباح الخير».", []);
    }
    const toMatch = package_.request.message.match(/إلى\s*(الإنجليزية|العربية|english|arabic|ar|en)/i);
    let to = null;
    if (toMatch) {
      const w = toMatch[1].toLowerCase();
      to = (w.includes("العربية") || w === "ar" || w === "arabic") ? "ar" : "en";
    }
    return AgentOutput(this.name, "أترجم محليًا (القاموس لا يغادر الخادم، ولا نص رسائل يُلمس أصلًا)…", [
      ProposedAction({ tool: "lang.detect", args: { text: body }, summary: "كشف لغة النص" }),
      ProposedAction({ tool: "translate.run", args: { text: body, to }, summary: "ترجمة قاموسية محلية" }),
    ]);
  }
}

module.exports = { TranslationAgent };
