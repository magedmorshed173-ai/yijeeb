"use strict";
/* وكيل البيانات — استعلامات وصفية معدودة بقائمة بيضاء على اتصال readonly.
   لا نصوص مشفرة ولا أي محتوى رسائل في أي ناتج — عدود وتوقيتات فقط. */
const { Agent } = require("./base");
const { AgentOutput, ProposedAction } = require("../core/models");

class DataAgent extends Agent {
  constructor() {
    super();
    this.name = "data";
    this.description = "الاستعلام عن البيانات المنظمة وحساب الإحصائيات (قائمة بيضاء — readonly)";
  }

  run(package_, user, rt) {
    void user; void rt;
    const m = package_.request.message;
    let dataset = "overview";
    if (/(يومي|كل يوم|daily|رسائل يوم)/i.test(m)) dataset = "messages_daily";
    // إصلاح خصوصية: أُزيلت مجموعة «أحدث المستخدمين» — كانت تكشف أسماء كل المستخدمين
    return AgentOutput(this.name,
      "سأستعلم بقائمة بيضاء مقفلة (عدود وأزمنة من محادثاتك فقط — اتصال readonly ولا عمود مشفر في الناتج، والمدقق يفحص ذلك تلقائيًا).", [
      ProposedAction({ tool: "data.query", args: { dataset }, summary: "استعلام «" + dataset + "»" }),
    ]);
  }
}

module.exports = { DataAgent };
