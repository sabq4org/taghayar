# التشغيل والنشر والإصدار

## البيئات

| البيئة | العنوان | من أين |
| --- | --- | --- |
| الإنتاج | https://taghayar.com (وعلى Railway: https://taghayar-production.up.railway.app) | مشروع `taghayar` على Railway، فرع `main` |
| التطبيق | TestFlight، المعرّف `com.taghayar.app` | فريق Apple `CBU7MJEC5R` |
| المحلي | `http://localhost:8080` افتراضيًا (نسخة Debug من التطبيق تقرأ من `http://localhost:4195`) | نسختك من المستودع |

## متغيرات الخادم

| المتغير | الافتراضي | الوظيفة |
| --- | --- | --- |
| `DATABASE_URL` | — | قاعدة PostgreSQL. بدونها يعرض الخادم النسخة التجريبية الأولى فقط |
| `PORT` | 8080 | المنفذ |
| `BASE_URL` | `https://taghayar.com` | أصل الروابط المرجعية والخريطة |
| `COLLECT_EVERY_MINUTES` | 5 | فترة الجمع، و0 يوقفه |
| `POS_EVERY_HOURS` | 6 | فترة «نبض الإنفاق»، و0 يوقفه |
| `ANTHROPIC_API_KEY` | — | يشغّل سطر «الجديد» والأقسام وحكم «لا جديد» |
| `STORY_MERGE` | — | `on` تجعل القصص التي يراها Claude قصة واحدة تُدمج. دونها تُسجَّل القرارات فقط |
| `FEED_JUDGE` | — | `on` تجعل الواجهة تتبع حكم Claude على القصص. دونها يُخزَّن الحكم للمقارنة فقط |
| `VAPID_PUBLIC_KEY`، `VAPID_PRIVATE_KEY`، `VAPID_SUBJECT` | — | تنبيهات الويب. تغيير المفتاحين يبطل كل الاشتراكات |
| `APNS_KEY_ID`، `APNS_TEAM_ID`، `APNS_BUNDLE_ID`، `APNS_KEY` أو `APNS_KEY_FILE` | — | تنبيهات الآيفون. `APNS_KEY` نص ملف `.p8` |
| `METRICS_KEY` | فارغ | يفتح `/internal/metrics`. فارغًا تبقى اللوحة مغلقة |
| `TEST_DATABASE_URL` | — | للاختبارات فقط |

القيم السرية في متغيرات Railway فقط، لا في المستودع.

## الجداول

تُطبَّق يدويًا مرة واحدة لكل ميزة، والأساس أولًا. الخادم يتفقدها عند التشغيل (بعضها كل 5 دقائق حتى توجد).

```bash
psql "$DATABASE_URL" -f db/schema.sql           # الأساس
psql "$DATABASE_URL" -f db/schema_llm.sql       # «الجديد» والأقسام
psql "$DATABASE_URL" -f db/schema_push.sql      # تنبيهات الويب
psql "$DATABASE_URL" -f db/schema_apns.sql      # تنبيهات الآيفون
psql "$DATABASE_URL" -f db/schema_metrics.sql   # القياس
psql "$DATABASE_URL" -f db/schema_pos.sql       # «نبض الإنفاق»
```

سطر «الجديد» والقياس يُتفقدان مرة عند التشغيل فقط: بعد تطبيق جدوليهما أعد تشغيل الخادم.

## التشغيل المحلي

```bash
npm install
DATABASE_URL=postgres://... PORT=8080 npm start
```

Node 22.x (`package.json`). يعمل على أحدث منه مع تحذير `EBADENGINE`.

## الاختبارات

```bash
npm test
```

```bash
TEST_DATABASE_URL=postgres://.../taghayar_test npm test
```

اختبارات القاعدة **تحذف الجداول وتعيد إنشاءها**، فاستخدم لها قاعدة فارغة مخصّصة، لا قاعدة الإنتاج. بدون `TEST_DATABASE_URL` تُتخطى ستة اختبارات.

## نشر الخادم

1. افتح PR إلى `main` وادمجه.
2. Railway ينشر `main` تلقائيًا (دقيقة تقريبًا).
3. تحقق:
   - `https://taghayar.com/healthz` يرجع `ok`.
   - في سجل النشر عند الإقلاع: `llm tables ready: «الجديد» lines and sections enabled`، وإلا فـClaude مطفأ (مفتاح أو جداول ناقصة).
   - `https://taghayar.com/api/app/now` يرجع 200.
4. للتراجع: من Railway، النشر السابق ← Rollback. أو ادمج revert إلى `main`.

تغيير يمس بيانات الإنتاج، مثل تحويل التطورات إلى نسخ، يعمل تلقائيًا في أول جولة بعد النشر.

## إصدار نسخة TestFlight

1. ارفع رقم البناء `CURRENT_PROJECT_VERSION` في `ios/Taghayar.xcodeproj/project.pbxproj` (أربعة مواضع: الهدفان × Debug وRelease). آبل ترفض رقمًا مكررًا. آخر رقم مرفوع: **10** (4 ديسمبر 2026). الإصدار `MARKETING_VERSION` يبقى 1.0 حتى نسخة المتجر.
2. ادمج التغيير إلى `main`، وابنِ من `main` نفسه حتى تطابق النسخة المرفوعة الشيفرة.
3. البناء والرفع على جهاز Mac مسجّل فيه حساب الفريق في Xcode:

```bash
xcodebuild -project ios/Taghayar.xcodeproj -scheme Taghayar -configuration Release -destination 'generic/platform=iOS' -archivePath /tmp/Taghayar.xcarchive -allowProvisioningUpdates archive
```

```bash
xcodebuild -exportArchive -archivePath /tmp/Taghayar.xcarchive -exportOptionsPlist ExportOptions.plist -exportPath /tmp/export -allowProvisioningUpdates
```

`ExportOptions.plist`:

```xml
<dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>upload</string>
  <key>teamID</key><string>CBU7MJEC5R</string>
  <key>signingStyle</key><string>automatic</string>
  <key>manageAppVersionAndBuildNumber</key><false/>
</dict>
```

4. النجاح: `Upload succeeded`. تظهر النسخة في TestFlight بعد معالجة آبل (10 إلى 30 دقيقة عادة)، ثم تُفعَّل للمختبرين من App Store Connect.

التوقيع تلقائي (`CODE_SIGN_STYLE = Automatic`)، وشهادة التوزيع تُنشأ عند الحاجة بـ`-allowProvisioningUpdates`. التطبيق يعلن أنه لا يستخدم تشفيرًا غير معفى (`ITSAppUsesNonExemptEncryption = false`)، فلا يظهر سؤال التصدير.

## السجلات المفيدة

السجلات JSON سطرًا سطرًا. أهم الأحداث:

| `event` | معناه |
| --- | --- |
| `llm-first` | الدفعة السريعة قبل التنبيهات: `lines` و`failed` و`demoted` (تطورات صارت نسخًا) |
| `llm` | بقية الجولة بعد التنبيهات: `lines` و`sections` و`failed` و`demoted` |
| `llm-check` | تعذّر فحص جداول Claude عند الإقلاع |
| `push-temporary`، `apns-temporary` | أخطاء إرسال مؤقتة، يُعاد بعدها |
