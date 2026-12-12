"use strict";
/* وكيل المستندات — إنشاء مستندات Markdown مع بصمة هوية SHA-256 يتحقق منها المدقق مستقلًا. */
const { Agent } = require("./base");
const { ProposedAction, AgentOutput } = require("../core/models");

class DocumentAgent extends Agent {
  constructor() {
    super();
    this.name = "document";
    this.description = "إنشاء مستندات خادمية موقعة ببصمة هوية، مع حفظ ملخصها في قاعدة المعرفة";
  }

  run(package_, user, rt) {
    void user; void rt;
    const m = package_.request.message;
    // «أنشئ مستند <عنوان>: <نص>» — أو النص كله محتوى بعنوان افتراضي
    const mMatch = m.match(/^(?:أنشئ مستند|أنشئ وثيقة|دوّن مستند|أنشئ ملف)\s*«?([^:：»]+)»?\s*[:：]\s*([\s\S]+)$/i);
    const title = mMatch ? mMatch[1].trim().slice(0, 120) : ("ملاحظة " + new Date().toISOString().slice(0, 10));
    const content = mMatch ? mMatch[2].trim().slice(0, 50_000) : m.replace(/^(أنشئ مستند|دوّن)\s*/i, "").trim().slice(0, 50_000);
    if (!content) {
      return AgentOutput(this.name, "اكتب محتوى المستند — مثال: «أنشئ مستند خطة العمل: السطر الأول…».", []);
    }
    return AgentOutput(this.name, "سأنشئ المستند وأمضه ببصمة SHA-256 — المدقق المستقل سيعيد قراءته ويطابق الهوية قبل إعلان النجاح.", [
      ProposedAction({ tool: "doc.create", args: { title, content }, summary: "مستند: «" + title.slice(0, 60) + "»" }),
    ]);
  }
}

module.exports = { DocumentAgent };
