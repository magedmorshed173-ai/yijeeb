"use strict";
/* بوابة السياسات (Policy Guard) — الطبقة الحتمية الإلزامية.
   لا قرار نموذج هنا: الفحص قواعدي بحت (وجود الأداة + صلاحية).
   كل تنفيذ يمر عبر هذه الطبقة قبل لمس أي أداة — لا استثناءات.
   (نفس عقود wakil core/policy.py) */
const { ToolResult } = require("./models");

class GuardDecision {
  constructor(allowed, requires_approval = false, reasons = []) {
    this.allowed = allowed;
    this.requires_approval = requires_approval;
    this.reasons = reasons;
  }
}

class PolicyGuard {
  constructor(registry) {
    this.registry = registry;
  }

  decide(toolName, user /* UserIdentity */, _args = null) {
    const tool = this.registry.get(toolName);
    if (!tool) {
      return new GuardDecision(false, false, ["أداة غير معروفة: " + toolName]);
    }
    const contract = tool.contract;
    const reasons = [];

    if (contract.permission != null && !user.has(contract.permission)) {
      reasons.push("صلاحية ناقصة: " + contract.permission);
      return new GuardDecision(false, false, reasons);
    }

    return new GuardDecision(true, contract.requires_approval === true, reasons);
  }

  // شرح قراري (للوكيل التقريري policy) — وصف العقد بلا أي تنفيذ
  explain(toolName) {
    const tool = this.registry.get(toolName);
    if (!tool) return ToolResult({ success: false, error: "أداة غير معروفة: " + toolName });
    const c = tool.contract;
    return ToolResult({
      success: true,
      data: {
        tool: c.name,
        description: c.description,
        permission: c.permission,
        requires_approval: c.requires_approval === true,
        input_schema: c.input_schema,
        result_display: c.result_display,
        note: "بوابة حتمية: الصلاحية تُفحص قبل التنفيذ، والموافقة تُفرض من العقد لا من اقتراح الوكيل.",
      },
    });
  }
}

module.exports = { PolicyGuard, GuardDecision };
