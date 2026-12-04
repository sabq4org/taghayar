# واجهات الخادم

كل المسارات في `server.js`. الصفحات والـJSON مبنية من الاستعلامات نفسها، فلا يختلف ما يراه التطبيق عما يراه الموقع. كل الأوقات ISO 8601 بتوقيت UTC، وكل المعرّفات نصوص.

## صفحات الموقع

| المسار | ما يرجع |
| --- | --- |
| `GET /` | «يتحرك الآن». `?section=<قسم>` يصفّي، والقسم غير المعروف يحوّل إلى `/` |
| `GET /story/:id` | صفحة القصة، و404 إن لم توجد |
| `GET /archive?page=N` | الأرشيف، 30 قصة في الصفحة. `?page=1` يحوّل إلى `/archive`، وما بعد آخر صفحة 404 |
| `GET /following` | «أتابعها»، قائمتها في متصفح القارئ |
| `GET /spending`، `GET /spending/city/:key` | «نبض الإنفاق»، حين تكون جداوله مطبّقة |
| `GET /rss.xml` | آخر 30 قصة، تُخزَّن 5 دقائق |
| `GET /sitemap.xml` | حتى 5000 قصة غطّاها مصدران أو أكثر، تُخزَّن 10 دقائق |
| `GET /robots.txt`، `GET /sw.js`، `GET /healthz` | الروبوتات، وعامل الخدمة، وفحص الصحة (`ok`) |

- الصفحات بلا تخزين مؤقت (`no-cache`)، والملفات الثابتة ساعة، وسنة إذا حملت `?v=`.
- أي مسار بشرطة مائلة في آخره يُحوَّل إلى المسار بدونها.
- بلا قاعدة بيانات: `/` يعرض النسخة التجريبية الأولى، و`/api/app/*` يرجع 503.

## واجهة التطبيق (JSON، بلا تخزين مؤقت)

### `GET /api/app/now`

```json
{
  "outlets": 14,
  "sections": [{ "key": "local", "label": "محلي" }],
  "stories": [{
    "id": "20", "title": "…", "outlets": 8, "developments": 7, "recentDevs": 1,
    "latest": { "id": "28950", "title": "…", "line": "… أو null", "source": "سبق", "at": "…", "fetchedAt": "…" },
    "section": "local", "hourly": [0, 0, 0, 1, 0, 0],
    "lastDevelopmentAt": "…", "createdAt": "…", "repeatsSince": 2, "devsFetchedAt": "…"
  }]
}
```

`sections` تظهر فقط حين يعمل Claude. الترتيب هو ترتيب «يتحرك الآن» نفسه (`docs/ARCHITECTURE.md`، القسم 5).

### `GET /api/app/story/:id`

```json
{
  "id": "20", "title": "…", "section": "local", "createdAt": "…", "outlets": 8,
  "developments": [{
    "id": "…", "title": "…", "summary": "… أو null", "line": "… أو null",
    "source": "سبق", "sourceId": "sabq", "url": "…", "at": "…", "fetchedAt": "…",
    "repeats": [{ "source": "واس", "sourceId": "spa", "title": "…", "url": "…", "at": "…" }]
  }],
  "outletMix": [{ "name": "فرانس 24", "n": 3 }]
}
```

التطورات من الأقدم إلى الأحدث، ونسخ كل تطور في `repeats`. المقتطف حتى 320 حرفًا، ويُحذف إذا كان يكرر العنوان. القصة غير الموجودة 404.

### `GET /api/app/archive?page=N`

`{ "page", "totalPages", "total", "stories": [{ "id", "title", "outlets", "developments", "createdAt", "latest": { "title", "source", "at" } }] }`. 30 في الصفحة.

### `GET /api/stories?ids=a,b`

صفوف «أتابعها» لقائمة قصص، حتى 100 معرّف.

## الكتابة

| المسار | الجسم | الرد | الحد لكل IP |
| --- | --- | --- | --- |
| `POST /api/app/event` | `{ "kind", "platform", "outlet"? }` | 204 دائمًا، ويُعدّ فقط حين تعمل العدادات. 400 لجسم غير صالح | 120 في الدقيقة |
| `POST /api/stories/:id/report` | بلاغ قارئ عن خبر في غير مكانه | 204، أو 404 لقصة غير موجودة | 10 في الدقيقة |
| `POST /api/push/(follow\|unfollow\|unsubscribe\|status)` | اشتراك المتصفح، و`storyId` أو `storyIds` (حتى 100) | `status` يرجع `{ "stories" }`. 404 والتنبيهات مطفأة | 60 في الدقيقة |
| `POST /api/apns/(follow\|unfollow\|unsubscribe\|status)` | `{ "token", "sandbox", "storyId" }` أو `storyIds` | مثل الويب | 60 في الدقيقة |

- أنواع الأحداث المقبولة: `alert_opened`، `dev_read`، `story_opened`، `followed`، `source_clicked`. المنصة `ios` أو `web`. `outlet` (رمز الناشر) لـ`source_clicked` فقط.
- `sandbox` في الآيفون تحدده شهادة التطبيق، لا نوع البناء: نسخ TestFlight والمتجر production.

## الداخلية

`GET /internal/metrics?key=<METRICS_KEY>`: لوحة آخر 30 يومًا. المفتاح يُقارن بأمان، والمفتاح الخطأ أو الفارغ يرجع 404 لا 401.
