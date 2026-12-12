"use strict";
/* وكيل الأرشفة — أرشفة واسترجاع عناصر المستخدم (قاعدة معرفة/مستندات) — معزول بكل مستخدم. */
const { Agent } = require("./base");
const { ProposedAction, AgentOutput } = require("../core/models");

class ArchiveAgent extends Agent {
  constructor() {
    super();
    this.name = "archive";
    this.description = "الأرشفة والاسترجاع: نقل العناصر إلى أرشيف شخصي واستعادتها";
  }

  run(package_, user, rt) {
    void user; void rt;
    const m = package_.request.message;

    const restoreMatch = m.match(/(?:استرجع|استعادة|restore)\s+(arc_[0-9a-f]+)/i);
    if (restoreMatch) {
      return AgentOutput(this.name, "سأستعيد العنصر من أرشيفك.", [
        ProposedAction({ tool: "archive.manage", args: { op: "restore", archive_id: restoreMatch[1] }, summary: "استرجاع " + restoreMatch[1] }),
      ]);
    }

    const archiveMatch = m.match(/^(?:أرشف|ارشف|أرشفة)\s+(kb|doc)\s+([a-z]+_[0-9a-f]+)(?:\s+بسبب\s+([^]+))?$/i);
    if (archiveMatch) {
      return AgentOutput(this.name, "سأنقل العنصر إلى أرشيفك الشخصي (يُحذف من مصدره ويبقى قابلًا للاسترجاع).", [
        ProposedAction({
          tool: "archive.manage",
          args: { op: "archive", ref_kind: archiveMatch[1].toLowerCase(), ref_id: archiveMatch[2], reason: (archiveMatch[3] || "").trim() },
          summary: "أرشفة " + archiveMatch[2],
        }),
      ]);
    }

    return AgentOutput(this.name, "أعرض محتويات أرشيفك… (لأرشفة: «أرشف kb kb_…»، للاسترجاع: «استرجع arc_…»)", [
      ProposedAction({ tool: "archive.manage", args: { op: "list" }, summary: "عرض الأرشيف" }),
    ]);
  }
}

module.exports = { ArchiveAgent };
