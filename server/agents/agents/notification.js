"use strict";
/* وكيل الإشعارات — إشعارات شخصية، والإرسال لمستخدم آخر يتطلب اشتراك محادثة مشتركة
   (فحص SQL في الأداة نفسها — دفاع في العمق) + إشعار دفع عند توفر VAPID. */
const { Agent } = require("./base");
const { ProposedAction, AgentOutput } = require("../core/models");

class NotificationAgent extends Agent {
  constructor() {
    super();
    this.name = "notification";
    this.description = "إنشاء وعرض وإدارة الإشعارات والتنبيهات الشخصية";
  }

  run(package_, user, rt) {
    void user; void rt;
    const m = package_.request.message;

    const markMatch = m.match(/(?:علّم|كمقروء|mark read)\s*(notif_[0-9a-f]+)/i);
    if (markMatch) {
      return AgentOutput(this.name, "سأعلم الإشعار كمقروء.", [
        ProposedAction({ tool: "notification.manage", args: { op: "mark_read", notification_id: markMatch[1] }, summary: "تعليم «مقروء»" }),
      ]);
    }

    const sendMatch = m.match(/^(?:نبهني|أبلغني|أنشئ إشعار|إشعار)\s*[:：]?\s*([\s\S]+)$/i);
    if (sendMatch) {
      const text = sendMatch[1].trim().slice(0, 500);
      return AgentOutput(this.name, "سأنشئ إشعارًا شخصيًا لك (وبدفع ويب عند توفر VAPID).", [
        ProposedAction({ tool: "notification.manage", args: { op: "send", text }, summary: "إشعار: «" + text.slice(0, 50) + "»" }),
      ]);
    }

    return AgentOutput(this.name, "أعرض إشعاراتك… (لإنشاء: «نبهني: نص التنبيه»)", [
      ProposedAction({ tool: "notification.manage", args: { op: "list", unread_only: false }, summary: "عرض الإشعارات" }),
    ]);
  }
}

module.exports = { NotificationAgent };
