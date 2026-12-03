(() => {
  "use strict";
  const stories = window.NEWS_STORIES;
  const main = document.getElementById("app");
  const nav = document.getElementById("nav");
  const announcer = document.getElementById("announcer");
  const categories = [...new Set(stories.map((story) => story.category))];
  const kinds = {
    time: "تغيّر الموعد",
    scope: "تغيّر النطاق",
    confirmation: "تطوّر التأكيد",
  };
  const pages = {
    home: "الموجز",
    following: "أتابعها",
    search: "البحث",
    about: "عن المشروع",
  };
  const keyPrefix = "wash-taghayyar.v1.";
  const memory = new Map();
  const escape = (value) =>
    String(value ?? "").replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    );
  const arabic = (n) => n.toLocaleString("ar-SA");
  const storyUrl = (story) => "#/story/" + encodeURIComponent(story.id);
  function state(story) {
    let raw = memory.get(story.id);
    try {
      const entry = localStorage.getItem(keyPrefix + story.id);
      if (entry !== null) raw = JSON.parse(entry);
    } catch {}
    const bounded = (n, lo, hi) =>
      Number.isInteger(n) ? Math.max(lo, Math.min(hi, n)) : lo;
    const visible = bounded(raw?.visible, story.initial, story.events.length);
    return {
      followed: raw?.followed === true,
      read: bounded(raw?.read, 0, visible),
      visible,
    };
  }
  function store(story, value) {
    memory.set(story.id, value);
    try {
      localStorage.setItem(keyPrefix + story.id, JSON.stringify(value));
    } catch {}
  }
  const eventsFor = (story) => story.events.slice(0, state(story).visible);
  const unread = (story) => {
    const s = state(story);
    return s.followed ? s.visible - s.read : 0;
  };
  const latest = (story) => eventsFor(story).at(-1);
  const normalized = (text) =>
    text
      .normalize("NFKC")
      .replace(/[\u064B-\u065F\u0670ـ]/g, "")
      .replace(/[إأآٱ]/g, "ا")
      .replace(/ى/g, "ي")
      .replace(/ة/g, "ه")
      .toLowerCase()
      .trim();
  const intro = (title, description = "") =>
    `<div class="page-intro"><h1>${escape(title)}</h1>${description ? `<p>${escape(description)}</p>` : ""}</div>`;
  const meta = (e) =>
    `<div class="meta">${escape(e.date)} <span aria-hidden="true">/</span> <bdi>${escape(e.time)}</bdi></div>`;
  const badge = (n) =>
    n ? `<span class="badge">${arabic(n)} جديد</span>` : "";
  const externalUrl = (url) => {
    try {
      const link = new URL(url);
      return ["https:", "http:"].includes(link.protocol) ? link.href : "";
    } catch {
      return "";
    }
  };
  function card(story) {
    const e = latest(story),
      link = storyUrl(story);
    return `<article class="card" data-story="${escape(story.id)}">
      <a class="card-art" href="${link}" aria-label="${escape(e.title)}"><img loading="lazy" src="${escape(story.image)}" alt="${escape(story.imageAlt)}"></a>
      <div class="card-body"><div class="eyebrow">${escape(story.category)} <span class="kind">${kinds[story.type]}</span> ${badge(unread(story))}</div>
      <h2><a href="${link}">${escape(e.title)}</a></h2><p>${escape(e.summary)}</p>${meta(e)}</div>
    </article>`;
  }
  function ticket(story) {
    const ev = eventsFor(story),
      e = ev.at(-1),
      previous = ev.at(-2);
    const stamp =
      story.id === "metro-night" && /^\d\d:/.test(e.value)
        ? "آخر قطار"
        : story.category;
    return `<div class="ticket"><small>${escape(stamp)}</small><strong><bdi>${escape(e.value)}</bdi></strong>
      <span>${previous ? `في التحديث السابق <bdi>${escape(previous.value)}</bdi>` : escape(e.sourceType)}</span></div>`;
  }
  function home(params) {
    const filter = categories.includes(params.get("category"))
      ? params.get("category")
      : "الكل";
    const feature = stories[0],
      e = latest(feature);
    const list =
      filter === "الكل"
        ? stories.slice(1)
        : stories.filter((s) => s.category === filter);
    const chips = ["الكل", ...categories]
      .map(
        (cat) =>
          `<button class="chip ${cat === filter ? "active" : ""}" aria-pressed="${cat === filter}" data-filter="${escape(cat)}">${escape(cat)}</button>`,
      )
      .join("");
    return (
      intro("موجز التغيّرات", "آخر ما استجدّ في القصص التي تهمّك.") +
      `<section class="hero"><div class="hero-art"><img fetchpriority="high" src="${feature.image}" alt="${escape(feature.imageAlt)}">${ticket(feature)}</div>
      <div class="hero-copy"><div class="eyebrow">قصة الغلاف <span>/</span> ${escape(feature.category)}</div><h2>${escape(e.title)}</h2>
      <p>${escape(e.summary)}</p>${meta(e)}<a class="btn primary" href="${storyUrl(feature)}">اقرأ القصة</a></div></section>
      <section id="feed"><div class="feed-head"><h2>المزيد من القصص</h2><div class="filters" aria-label="تصفية حسب القسم">${chips}</div></div>
      <div class="cards">${list.map(card).join("")}</div></section>`
    );
  }
  function following() {
    const list = stories
      .filter((s) => state(s).followed)
      .sort((a, b) => unread(b) - unread(a));
    return (
      intro("أتابعها", "القصص التي اخترت متابعتها، والجديد منذ آخر قراءة.") +
      (list.length
        ? `<section class="cards">${list.map(card).join("")}</section>`
        : '<div class="empty"><h2>أيّ قصة تهمّك؟</h2><p>افتح قصة من الموجز واضغط «تابع هذه القصة». ستجد تطوّراتها هنا.</p><a class="btn primary" href="#/">تصفّح الموجز</a></div>')
    );
  }
  function search(params) {
    const q = (params.get("q") || "").trim(),
      terms = normalized(q).split(/\s+/).filter(Boolean);
    const matches = stories.filter((s) => {
      const fields = [
        s.title,
        s.category,
        s.summary,
        ...eventsFor(s).flatMap((e) => [
          e.title,
          e.summary,
          e.source,
          e.sourceText,
          e.value,
        ]),
      ];
      const text = normalized(fields.join(" "));
      return terms.every(
        (term) =>
          text.includes(term) ||
          (term.startsWith("ال") &&
            term.length > 4 &&
            text.includes(term.slice(2))),
      );
    });
    return (
      intro("البحث", "ابحث باسم قصة أو مصدر أو كلمة من تحديث.") +
      `<form class="toolbar search-form"><label class="sr-only" for="search-input">كلمات البحث</label>
      <input id="search-input" name="q" type="search" value="${escape(q)}" placeholder="القطار، مكتبات، أو اسم المصدر"><button class="btn primary">ابحث</button></form>` +
      (terms.length
        ? matches.length
          ? `<p class="meta">عدد القصص المطابقة: ${arabic(matches.length)}</p><section class="cards">${matches.map(card).join("")}</section>`
          : '<div class="empty">لم نجد قصة بهذه الكلمات. جرّب اسم قسم أو كلمة أقصر.</div>'
        : "")
    );
  }
  function eventMarkup(story, e, index, progress) {
    const isNew = progress.followed && index >= progress.read;
    return `<article class="event ${index === progress.visible - 1 ? "latest" : ""}">${meta(e)}
      <h3>${escape(e.title)} ${isNew ? '<span class="badge">منذ قراءتك</span>' : ""}</h3><p>${escape(e.summary)}</p>
      <a class="source-link" href="${storyUrl(story)}/source/${index}">${escape(e.sourceType)} <span>·</span> ${escape(e.source)} ↗</a></article>`;
  }
  function milestone(story, events) {
    const e = events.at(-1),
      before = events.at(-2);
    const sameUnit =
      story.type !== "time" ||
      [before?.value, e.value].every((v) => /^\d{2}:\d{2}$/.test(v || ""));
    const kind = sameUnit ? kinds[story.type] : "تطوّر القصة";
    return `<aside class="panel milestone"><img src="${escape(story.image)}" alt="${escape(story.imageAlt)}">
      <div class="milestone-copy"><div class="eyebrow">${kind}</div>${before ? `<div class="prior">سابقًا <bdi>${escape(before.value)}</bdi></div>` : ""}
      <strong><bdi>${escape(e.value)}</bdi></strong><p>${escape(e.title)}</p></div></aside>`;
  }
  function detail(story) {
    const progress = state(story),
      events = eventsFor(story),
      e = events.at(-1),
      count = unread(story);
    return `<div class="detail"><a class="back" href="#/">الموجز / ${escape(story.category)}</a>
      <div class="detail-head"><div class="eyebrow">${escape(story.category)} ${badge(count)}</div><h1>${escape(story.title)}</h1>
      <p>${escape(story.summary)}</p><div class="toolbar">
      <button data-follow="${story.id}" class="btn ${progress.followed ? "secondary" : "primary"}" aria-pressed="${progress.followed}">${progress.followed ? "إلغاء المتابعة" : "تابع هذه القصة"}</button>
      ${count ? `<button data-read="${story.id}" class="btn primary">قرأت التحديث</button>` : ""}
      ${progress.followed && progress.visible < story.events.length ? `<button data-next="${story.id}" class="btn secondary">عرض التحديث التالي <small>تجريبي</small></button>` : ""}
      </div></div><div class="detail-grid">${milestone(story, events)}
      <section class="panel timeline"><h2>تسلسل القصة</h2>${events
        .map((evt, i) => eventMarkup(story, evt, i, progress))
        .reverse()
        .join("")}</section></div>
      <details class="panel qa"><summary>أسئلة عن القصة</summary><h3>ماذا نعرف الآن؟</h3><p>${escape(e.summary)}</p>
      <h3>من أين جاءت المعلومة؟</h3><p>${escape(e.sourceText)}</p><a href="${storyUrl(story)}/source/${events.length - 1}">افتح ${escape(e.sourceType)}</a></details></div>`;
  }
  function source(story, index) {
    if (!/^\d+$/.test(index) || Number(index) >= state(story).visible)
      return missing();
    const e = story.events[Number(index)],
      link = externalUrl(e.url);
    return `<a class="back" href="${storyUrl(story)}">العودة إلى القصة</a>${intro("دفتر المصادر")}
      <article class="panel source-detail"><div class="eyebrow">${escape(e.sourceType)} / وثيقة توضيحية</div><h2>${escape(e.source)}</h2>
      ${meta(e)}<blockquote>${escape(e.sourceText)}</blockquote><p>يرتبط هذا المصدر بتحديث «${escape(e.title)}».</p>
      ${link ? `<a class="btn primary" href="${escape(link)}" target="_blank" rel="noopener noreferrer">اقرأ لدى المصدر ↗</a>` : ""}</article>`;
  }
  function about() {
    return (
      intro("عن وش تغيّر؟") +
      `<section class="panel about-panel"><h2>تعود إلى القصة من حيث توقّفت.</h2>
    <p>إذا نقلت عشر صحف البيان نفسه، يكفي القارئ تحديث واحد. وعندما يظهر موعد جديد أو تتسع خدمة أو يؤكّد نادٍ خبرًا، نبيّن ما تغيّر ونربطه بمن أضاف المعلومة.</p>
    <h3>كيف أجرّبها؟</h3><p>تابع قصة، ثم اختر «عرض التحديث التالي». افتح «أتابعها» لترى أين طرأ الجديد. بعد قراءته، اضغط «قرأت التحديث».</p>
    <h3>ما مصادر هذه النسخة؟</h3><p>القصص والوثائق أمثلة تحريرية افتراضية، والصور توضيحية. يحفظ المتصفح متابعاتك وموضع القراءة على هذا الجهاز.</p>
    <a class="btn primary" href="#/story/metro-night">جرّب قصة القطار</a></section>`
    );
  }
  function missing() {
    return (
      intro("تعذّر العثور على الصفحة") +
      '<p>قد يكون الرابط غير صحيح أو التحديث غير متاح بعد.</p><a class="btn primary" href="#/">العودة إلى الموجز</a>'
    );
  }
  function render({ focus = false } = {}) {
    const [path, query = ""] = location.hash.replace(/^#\/?/, "").split("?");
    const [section, id, subsection, index, ...extra] = path.split("/");
    const params = new URLSearchParams(query),
      story = stories.find((s) => s.id === id);
    let screen = section || "home",
      html;
    if (section === "story" && story && !extra.length) {
      html =
        subsection === "source"
          ? source(story, index)
          : !subsection
            ? detail(story)
            : missing();
    } else if (id || section === "story") {
      html = missing();
    } else if (screen === "home") html = home(params);
    else if (screen === "following") html = following();
    else if (screen === "search") html = search(params);
    else if (screen === "about") html = about();
    else html = missing();
    const newCount = stories.filter((s) => unread(s) > 0).length;
    nav.innerHTML = Object.entries(pages)
      .map(([key, name]) => {
        const active = key === screen;
        return `<a data-nav="${key}" href="#/${key === "home" ? "" : key}" class="${active ? "active" : ""}" ${active ? 'aria-current="page"' : ""}>${name}${key === "following" && newCount ? `<span class="nav-badge" aria-label="قصص لها تحديث جديد">${arabic(newCount)}</span>` : ""}</a>`;
      })
      .join("");
    main.innerHTML = html;
    document.title =
      (main.querySelector("h1")?.textContent || "الموجز") + " | وش تغيّر؟";
    if (focus) {
      main.focus({ preventScroll: true });
      window.scrollTo(0, 0);
    }
  }
  document.addEventListener("click", (event) => {
    const filter = event.target.closest("[data-filter]");
    if (filter) {
      const category = filter.dataset.filter;
      history.pushState(
        null,
        "",
        category === "الكل"
          ? "#/"
          : "#/?category=" + encodeURIComponent(category),
      );
      render();
      [...main.querySelectorAll("[data-filter]")]
        .find((b) => b.dataset.filter === category)
        ?.focus({ preventScroll: true });
      return;
    }
    const btn = event.target.closest("[data-follow],[data-next],[data-read]");
    if (!btn) return;
    const story = stories.find(
      (s) =>
        s.id === (btn.dataset.follow || btn.dataset.next || btn.dataset.read),
    );
    if (!story) return;
    const progress = state(story);
    let message;
    if (btn.hasAttribute("data-follow")) {
      progress.followed = !progress.followed;
      progress.read = progress.visible;
      message = progress.followed ? "بدأت متابعة القصة" : "أُلغيت متابعة القصة";
    } else if (!progress.followed) return;
    else if (btn.hasAttribute("data-next")) {
      progress.visible = Math.min(story.events.length, progress.visible + 1);
      message = "وصل تحديث جديد";
    } else {
      progress.read = progress.visible;
      message = "تم حفظ موضع قراءتك";
    }
    store(story, progress);
    render();
    announcer.textContent = message;
    const nextFocus = btn.hasAttribute("data-next")
      ? "[data-read]"
      : "[data-follow]";
    main.querySelector(nextFocus)?.focus({ preventScroll: true });
  });
  document.addEventListener("submit", (event) => {
    if (!event.target.matches(".search-form")) return;
    event.preventDefault();
    const q = new FormData(event.target).get("q").trim();
    location.hash = "#/search" + (q ? "?q=" + encodeURIComponent(q) : "");
  });
  window.addEventListener("hashchange", () => render({ focus: true }));
  window.addEventListener("storage", (event) => {
    if (event.key === null || event.key.startsWith(keyPrefix)) {
      memory.clear();
      render();
    }
  });
  render();
})();
