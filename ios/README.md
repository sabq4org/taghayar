# تطبيق «وش تغيّر؟» للآيفون

تطبيق أصلي بـ SwiftUI (iOS 17 فأحدث) يقرأ من المحرّك نفسه الذي يبني صفحات الموقع، عبر `/api/app/now` و`/api/app/story/:id` و`/api/stories`.

## المكوّنات

| المجلد | المحتوى |
| --- | --- |
| `Taghayar/` | التطبيق: «الآن»، والقصة، و«أتابعها»، وورقة إذن التنبيهات، و«نبض الإنفاق» (صفحة الموقع بلا ترويسته) |
| `TaghayarNotify/` | امتداد التنبيه المفتوح: آخر ما قرأته، ثم ما استجد منذ قراءتك، ومعه أزرار «قرأتها» و«افتح عند ما استجد» و«أوقف تنبيهات هذه القصة» |
| `Shared/` | النماذج، وخط القراءة المشترك عبر App Group، والخط IBM Plex Sans Arabic، وصياغة العدد والوقت كما في `lib/views.js` |
| `Config/` | ملفات Info والصلاحيات (`aps-environment` و`group.com.taghayar.app`) |

خط القراءة لكل قصة هو وقت جلب أحدث تطور رآه القارئ، ولا يتحرك إلا إلى الأمام. يُحفظ على الجهاز فقط. لا يرسل التطبيق إلى الخادم إلا رمز الجهاز وأرقام القصص المتابَعة.

## التشغيل على المحاكي

1. شغّل المحرّك المحلي على المنفذ 4195 (الإعداد `taghayar-app-api` في `.claude/launch.json`). نسخة Debug تقرأ منه، ونسخة Release تقرأ من `https://taghayar.com`.
2. افتح `Taghayar.xcodeproj` في Xcode، واختر الهدف `Taghayar`، ثم شغّله على محاكٍ.

## تجربة التنبيه دون مفاتيح Apple

يبني `scripts/apns-preview.js` التنبيه نفسه الذي سيرسله الخادم لقصة ما، ويقرأ من القاعدة دون أن يكتب فيها. افترض أن القارئ قرأ القصة حتى الوقت المعطى:

```bash
DATABASE_URL=postgres://taghayar@127.0.0.1:5499/taghayar node scripts/apns-preview.js 20 2026-12-03T20:58:04.837Z > /tmp/alert.apns
```

في نسخة Debug يضبط الوسيط `-seedRead <القصة>=<الوقت>` خط القراءة على الوقت نفسه، ثم يُرسَل التنبيه إلى المحاكي:

```bash
xcrun simctl launch booted com.taghayar.app -seedRead 20=2026-12-03T20:58:04.837Z
```

```bash
xcrun simctl push booted com.taghayar.app /tmp/alert.apns
```

لفتح التنبيه الموسّع على المحاكي: اسحب التنبيه في مركز الإشعارات إلى اليسار، ثم اختر View.

## قبل النشر

- حساب Apple Developer، ثم ضبط `DEVELOPMENT_TEAM` ومعرّف التطبيق (حاليًا `com.taghayar.app` و`com.taghayar.app.notify`) ومعرّف App Group.
- مفتاح APNs بصيغة `.p8` في متغيرات الخادم (`APNS_KEY_ID` و`APNS_TEAM_ID` و`APNS_BUNDLE_ID` و`APNS_KEY`)، وتطبيق `db/schema_apns.sql`. التفاصيل في قسم «تطبيق الآيفون» في README الرئيسي.
- نسخة Release ترسل `sandbox: false`، ونسخة Debug ترسل `sandbox: true`.
