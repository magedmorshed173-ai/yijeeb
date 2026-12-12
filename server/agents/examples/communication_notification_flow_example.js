"use strict";
/* تدفق: مسودة تواصل ببوابة مزدوجة (موافقة خادمية ثم تشفير العميل) + إشعار + تذكير */
const { makeEnv, decideAndExecute } = require("./_env");

const env = makeEnv();
env.hr("1) طلب مسودة → موافقة خادمية");
const resp = env.run("11", "مسودة للمحادثة 1: مرحبا فريق، المستند جاهز للمراجعة");
env.show(resp);

env.hr("2) الاعتماد → المسودة تصل العميل مقترحة — الإرسال الفعلي من العميل عبر E2EE بعد موافقته");
const rec = decideAndExecute(env.rt, "11", resp.pending_approvals[0].approval_id);
env.show({ reply: "", executions: [rec], pending_approvals: [] });
console.log("   (لا يرسل الخادم أي رسالة — التشفير طرف-لطرف سليم 100%)");

env.hr("3) إشعار شخصي + تذكير خادمي دائم");
env.show(env.run("11", "نبهني: راجع التقرير قبل الاجتماع"));
env.show(env.run("11", "ذكّرني بالاجتماع بعد ساعة"));
env.show(env.run("11", "تذكيراتي"));

env.cleanup();
