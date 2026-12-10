"use strict";
/* تدفق: بحث سريع → أرشفة عنصر → استرجاعه (معزول بكل مستخدم) */
const { makeEnv } = require("./_env");

const env = makeEnv();
env.rt.registry.get("kb.write").execute({ key: "ملاحظة الأرشفة", value: "محتوى يُنقل للأرشيف ويُستعاد", source: "مثال" }, "11");
const kbId = env.rt.registry.get("kb.search").execute({ q: "ملاحظة الأرشفة" }, "11").data.results[0].id;

env.hr("1) البحث السريع قبل الأرشفة");
env.show(env.run("11", "ابحث عن الأرشفة"));

env.hr("2) أرشفة العنصر — يزول من قاعدة المعرفة");
env.show(env.rt.orchestrator.handle(require("../core/models").AssistantRequest({ user_id: "11", message: "أرشف kb " + kbId + " بسبب تنظيف", mode: "execute" })));
env.show(env.run("11", "ابحث عن الأرشفة"));

env.hr("3) عرض الأرشيف ثم الاسترجاع");
env.show(env.run("11", "الأرشيف"));
const arcId = env.rt.store.listArchives("11", 10)[0].id;
env.show(env.rt.orchestrator.handle(require("../core/models").AssistantRequest({ user_id: "11", message: "استرجع " + arcId, mode: "execute" })));
env.show(env.run("11", "ابحث عن الأرشفة"));

env.cleanup();
