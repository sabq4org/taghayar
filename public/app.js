// Follows live in this browser only: { [storyId]: fetch time (ms) of the newest development seen }.
(() => {
  "use strict";
  const THEME_KEY = "taghayar.theme";
  const themeButton = document.querySelector("[data-theme-toggle]");
  const themeQuery = matchMedia("(prefers-color-scheme: dark)");
  const chosenTheme = () => {
    const theme = document.documentElement.dataset.theme;
    return theme === "dark" || theme === "light" ? theme : "";
  };
  const appearanceIsDark = () => {
    const theme = chosenTheme();
    if (theme === "dark") return true;
    if (theme === "light") return false;
    return themeQuery.matches;
  };
  function paintTheme() {
    const dark = appearanceIsDark();
    if (themeButton) themeButton.setAttribute("aria-pressed", dark ? "true" : "false");
    for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
      if (!meta.dataset.scheme) continue;
      meta.media = chosenTheme()
        ? meta.dataset.scheme === (dark ? "dark" : "light")
          ? "all"
          : "not all"
        : `(prefers-color-scheme: ${meta.dataset.scheme})`;
    }
  }
  themeButton?.addEventListener("click", () => {
    const next = appearanceIsDark() ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {}
    paintTheme();
  });
  themeQuery.addEventListener("change", () => {
    if (!chosenTheme()) paintTheme();
  });
  paintTheme();

  const KEY = "taghayar.follows.v1";
  const esc = (v) =>
    String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const nf = new Intl.NumberFormat("ar-SA-u-nu-latn");

  function load() {
    try {
      const raw = JSON.parse(localStorage.getItem(KEY) || "{}");
      const out = {};
      for (const [id, seen] of Object.entries(raw)) {
        if (/^\d+$/.test(id) && Number.isInteger(seen)) out[id] = seen;
      }
      return out;
    } catch {
      return {};
    }
  }
  const MAX_FOLLOWS = 100;
  function save(follows) {
    // Keep the most recently seen stories when the list is full.
    const ids = Object.keys(follows);
    if (ids.length > MAX_FOLLOWS) {
      ids.sort((a, b) => follows[a] - follows[b]).slice(0, ids.length - MAX_FOLLOWS).forEach((id) => delete follows[id]);
    }
    try {
      localStorage.setItem(KEY, JSON.stringify(follows));
    } catch {}
  }
  let follows = load();

  // Follow alerts (Web Push). On only when the server publishes its key on <body>.
  const PUSH_KEY = document.body.dataset.pushKey || "";
  const ASKED = "taghayar.push.asked.v1";
  const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  const pushReady = Boolean(PUSH_KEY) && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  const needsHomeScreen = Boolean(PUSH_KEY) && isIOS && !standalone && !pushReady;
  let alertIds = new Set(); // stories that alert on this device, as the server has them

  const BELL = `<svg viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M8 1.5a4.5 4.5 0 0 0-4.5 4.5v2.6L2 11v1h12v-1l-1.5-2.4V6A4.5 4.5 0 0 0 8 1.5Zm-1.8 11.5a1.8 1.8 0 0 0 3.6 0Z"/></svg>`;
  const IOS_STEPS = `<ol><li>اضغط زر المشاركة أسفل سفاري.</li><li>اختر «إضافة إلى الشاشة الرئيسية».</li><li>افتح «وش تغيّر؟» من الشاشة الرئيسية، وتابع القصة من هناك، ثم اضغط «فعّل التنبيهات».</li></ol><p class="push-fine">التطبيق المضاف لا يرى متابعاتك في سفاري، فتابع القصص من داخله.</p>`;
  const DENIED = "التنبيهات محظورة لهذا الموقع في إعدادات المتصفح. اسمح بها من الإعدادات ثم أعد تحميل الصفحة.";

  function keyBytes(b64) {
    const pad = "=".repeat((4 - (b64.length % 4)) % 4);
    const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(raw, (c) => c.charCodeAt(0));
  }
  async function currentSub() {
    if (!pushReady || Notification.permission !== "granted") return null;
    try {
      const reg = await navigator.serviceWorker.getRegistration("/");
      return reg ? await reg.pushManager.getSubscription() : null;
    } catch {
      return null;
    }
  }
  // Asks the browser; call only from a click.
  async function subscribe() {
    const permission = await Notification.requestPermission();
    if (permission !== "granted") return null;
    const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
    await navigator.serviceWorker.ready;
    return (
      (await reg.pushManager.getSubscription()) ||
      (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(PUSH_KEY) }))
    );
  }
  async function pushApi(action, sub, storyId, storyIds) {
    const res = await fetch(`/api/push/${action}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ subscription: sub.toJSON(), storyId, storyIds }),
    });
    if (!res.ok) throw new Error(`push ${action}: ${res.status}`);
    return res.status === 200 ? res.json() : null;
  }
  async function loadAlertIds(sub) {
    try {
      const r = await pushApi("status", sub);
      alertIds = new Set(r?.stories ?? []);
    } catch {}
  }
  async function setAlert(id, on) {
    const sub = await currentSub();
    if (!sub) return false;
    try {
      await pushApi(on ? "follow" : "unfollow", sub, id);
      if (on) alertIds.add(id);
      else alertIds.delete(id);
      return true;
    } catch {
      return false;
    }
  }

  function paintButton(btn) {
    const on = btn.dataset.follow in follows;
    btn.setAttribute("aria-pressed", String(on));
    btn.textContent = on ? "تتابعها" : "تابع القصة";
    btn.classList.toggle("followed", on);
    btn.classList.toggle("secondary", !on);
  }
  document.querySelectorAll("[data-follow]").forEach(paintButton);
  const head = document.querySelector("[data-story]");
  const slot = document.querySelector("[data-push-slot]");

  function showNote(text) {
    if (!slot) return;
    slot.hidden = false;
    slot.innerHTML = `<div class="push-ask"><p>${esc(text)}</p></div>`;
  }

  // The line under «تتابعها» on a story page. `mode` "ask" shows whatever fits this device.
  function paintSlot(mode, sub) {
    if (!slot || !head) return;
    const id = head.dataset.story;
    let html = "";
    if (mode === "ask" && id in follows && PUSH_KEY) {
      let asked = null;
      try {
        asked = localStorage.getItem(ASKED);
      } catch {}
      if (sub) {
        const on = alertIds.has(id);
        html = `<div class="push-state${on ? "" : " off"}"><span class="bell">${BELL}${on ? "التنبيهات مفعّلة لهذه القصة" : "التنبيهات متوقفة لهذه القصة"}</span><button class="linkish" type="button" data-push-story="${esc(id)}" data-on="${on ? "0" : "1"}">${on ? "إيقاف" : "تشغيل"}</button></div>`;
      } else if (needsHomeScreen && asked !== "no") {
        html = `<div class="push-ask"><h3>لتصلك تنبيهات هذه القصة على الآيفون</h3>${IOS_STEPS}<div class="push-actions"><button class="linkish" type="button" data-push-later>لا، أتابعها هنا فقط</button></div></div>`;
      } else if (pushReady && Notification.permission === "denied") {
        html = "";
      } else if (pushReady && asked !== "no") {
        html = `<div class="push-ask" role="region" aria-label="تفعيل التنبيهات"><h3>نخبرك حين تتطور القصة؟</h3><p>تنبيه واحد عند كل تطور جديد، لا عند كل إعادة نشر للخبر نفسه. يمكنك إيقافه من «أتابعها» في أي وقت.</p><div class="push-actions"><button class="btn primary" type="button" data-push-enable>فعّل التنبيهات</button><button class="linkish" type="button" data-push-later>لا، أتابعها هنا فقط</button></div><div class="push-fine">بعد الضغط يطلب المتصفح إذنك.</div></div>`;
      }
    }
    slot.innerHTML = html;
    slot.hidden = !html;
  }

  // Trial counters (lib/metrics.js): a kind of event and nothing about the reader.
  function count(kind, extra) {
    try {
      const body = new Blob([JSON.stringify({ kind, platform: "web", ...extra })], { type: "application/json" });
      navigator.sendBeacon("/api/app/event", body);
    } catch {}
  }
  if (/^\/story\/\d+$/.test(location.pathname)) count("story_opened");
  document.addEventListener("click", (event) => {
    const out = event.target.closest("a[data-outlet]");
    if (out) count("source_clicked", { outlet: out.dataset.outlet });
  });

  document.addEventListener("click", async (event) => {
    const share = event.target.closest("[data-share-dev]");
    if (share && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
      if (!navigator.share && !navigator.clipboard) return;
      event.preventDefault();
      const text = share.dataset.shareText;
      const url = share.href;
      const status = share.parentElement.querySelector("[data-share-status]");
      status.textContent = "";
      try {
        if (navigator.share) await navigator.share({ text, url });
        else {
          await navigator.clipboard.writeText(`${text}\n${url}`);
          status.textContent = "نُسخ رابط التطور";
        }
      } catch (error) {
        if (error.name !== "AbortError") {
          location.hash = share.hash;
          status.textContent = "يمكنك نسخ رابط التطور من شريط العنوان";
        }
      }
      return;
    }
    const btn = event.target.closest("[data-follow]");
    if (btn) {
      const id = btn.dataset.follow;
      const on = !(id in follows);
      if (on) follows[id] = Number(btn.dataset.latest) || Date.now();
      if (on) count("followed");
      else delete follows[id];
      save(follows);
      document.querySelectorAll(`[data-follow="${CSS.escape(id)}"]`).forEach(paintButton);
      if (PUSH_KEY) {
        // An enabled device alerts for every story followed on it; the question waits for the story page.
        const sub = await currentSub();
        if (sub) await setAlert(id, on);
        if (head?.dataset.story === id) paintSlot(on ? "ask" : "none", sub);
      }
      refresh();
      return;
    }
    if (event.target.closest("[data-push-enable]")) {
      const btnEl = event.target.closest("[data-push-enable]");
      btnEl.disabled = true;
      try {
        const sub = await subscribe();
        if (!sub) {
          if (Notification.permission === "denied") showNote(DENIED);
          btnEl.disabled = false;
          return;
        }
        // From the story page: this story. From «أتابعها»: every story followed here, in one request.
        if (head) await setAlert(head.dataset.story, true);
        else {
          const ids = Object.keys(follows).slice(0, MAX_FOLLOWS);
          if (ids.length) {
            await pushApi("follow", sub, undefined, ids);
            ids.forEach((id) => alertIds.add(id));
          }
        }
        if (head) paintSlot("ask", sub);
        refresh();
      } catch {
        btnEl.disabled = false;
        showNote("تعذّر تفعيل التنبيهات. حاول مرة أخرى.");
      }
      return;
    }
    if (event.target.closest("[data-push-later]")) {
      try {
        localStorage.setItem(ASKED, "no");
      } catch {}
      paintSlot("none");
      return;
    }
    const storyToggle = event.target.closest("[data-push-story]");
    if (storyToggle) {
      const id = storyToggle.dataset.pushStory;
      const on = storyToggle.dataset.on === "1";
      await setAlert(id, on);
      paintSlot("ask", await currentSub());
      return;
    }
    if (event.target.closest("[data-push-all-off]")) {
      const sub = await currentSub();
      if (sub) {
        try {
          await pushApi("unsubscribe", sub);
        } catch {}
        try {
          await sub.unsubscribe();
        } catch {}
      }
      alertIds = new Set();
      refresh();
      return;
    }
    const report = event.target.closest("[data-report]");
    if (report) {
      report.disabled = true;
      const box = report.parentElement;
      const error = box.querySelector("[data-report-error]");
      error.hidden = true;
      try {
        const articleId = report.dataset.article;
        const options = { method: "POST" };
        if (articleId) {
          options.headers = { "content-type": "application/json" };
          options.body = JSON.stringify({ articleId });
        }
        const res = await fetch(`/api/stories/${encodeURIComponent(report.dataset.report)}/report`, options);
        if (!res.ok) throw new Error(`report ${res.status}`);
        report.hidden = true;
        box.querySelector("[data-report-done]").hidden = false;
      } catch {
        report.disabled = false;
        error.hidden = false;
      }
    }
  });

  // Story page: mark developments newer than the last visit, then remember this visit.
  if (head && head.dataset.story in follows) {
    const seen = follows[head.dataset.story];
    document.querySelectorAll("[data-dev-at]:not([data-opening])").forEach((el) => {
      if (Number(el.dataset.devAt) > seen) {
        el.classList.add("new");
        el.querySelector(".tag")?.removeAttribute("hidden");
      }
    });
    follows[head.dataset.story] = Number(head.dataset.latest) || seen;
    save(follows);
  }

  // «نبض الإنفاق»: mark a week that arrived since the last visit.
  const spendingWeek = document.querySelector("[data-spending-week]");
  if (spendingWeek) {
    try {
      const key = "taghayar.spending.seen.v1";
      const seen = localStorage.getItem(key);
      const week = spendingWeek.dataset.spendingWeek;
      if (seen && seen < week) spendingWeek.querySelector("[data-new-week]")?.removeAttribute("hidden");
      localStorage.setItem(key, week);
    } catch {}
  }

  function storiesText(n) {
    if (n === 1) return "قصة واحدة";
    if (n === 2) return "قصتين";
    if (n >= 3 && n <= 10) return `${nf.format(n)} قصص`;
    return `${nf.format(n)} قصة`;
  }
  function paintDevice(sub, ids) {
    const box = document.querySelector("[data-push-device]");
    if (!box) return;
    let html = "";
    box.classList.remove("ios");
    if (needsHomeScreen && ids.length) {
      box.classList.add("ios");
      html = `<b>لتصلك التنبيهات على الآيفون</b>${IOS_STEPS}`;
    } else if (pushReady && ids.length) {
      if (Notification.permission === "denied") {
        html = `<div><b>التنبيهات على هذا الجهاز: محظورة</b><span>${esc(DENIED)}</span></div>`;
      } else if (!sub) {
        html = `<div><b>التنبيهات على هذا الجهاز: متوقفة</b><span>فعّلها لتصلك التطورات في القصص التي تتابعها.</span></div><button class="btn primary" type="button" data-push-enable>فعّل التنبيهات</button>`;
      } else {
        const on = ids.filter((id) => alertIds.has(id)).length;
        const line = on === ids.length ? "تصلك تنبيهات كل القصص التي تتابعها" : on ? `تصلك تنبيهات ${nf.format(on)} من ${storiesText(ids.length)} تتابعها` : "لا تصلك تنبيهات أي قصة. اختر «نبّهني» تحت القصة.";
        html = `<div><b>التنبيهات على هذا الجهاز: مفعّلة</b><span>${esc(line)}</span></div><button class="btn secondary" type="button" data-push-all-off>إيقاف كل التنبيهات</button>`;
      }
    }
    box.innerHTML = html;
    box.hidden = !html;
  }

  document.addEventListener("change", async (event) => {
    const box = event.target.closest("[data-alert-check]");
    if (!box) return;
    box.disabled = true;
    const ok = await setAlert(box.dataset.alertCheck, box.checked);
    if (!ok) box.checked = !box.checked;
    box.disabled = false;
    paintDevice(await currentSub(), Object.keys(follows).slice(0, MAX_FOLLOWS));
  });

  async function refresh() {
    const ids = Object.keys(follows).slice(0, MAX_FOLLOWS);
    const countEl = document.querySelector("[data-new-count]");
    const since = document.getElementById("since");
    const list = document.querySelector("[data-following-list]");
    const empty = document.querySelector("[data-following-empty]");
    const sub = list ? await currentSub() : null;
    if (list && sub) await loadAlertIds(sub);
    paintDevice(sub, ids);
    if (!ids.length) {
      if (countEl) countEl.hidden = true;
      if (since) since.hidden = true;
      if (list) list.innerHTML = "";
      if (empty) empty.hidden = false;
      return;
    }
    let stories = [];
    try {
      const res = await fetch(`/api/stories?ids=${ids.join(",")}`);
      if (res.ok) stories = await res.json();
    } catch {}
    const withNew = stories
      .map((s) => ({ ...s, fresh: s.developments.filter((d) => !d.isOpening && Date.parse(d.fetchedAt) > (follows[s.id] ?? 0)) }))
      .sort((a, b) => b.fresh.length - a.fresh.length);
    const changed = withNew.filter((s) => s.fresh.length);
    for (const s of changed) s.fresh.sort((a, b) => Date.parse(b.fetchedAt) - Date.parse(a.fetchedAt));
    changed.sort((a, b) => Date.parse(b.fresh[0].fetchedAt) - Date.parse(a.fresh[0].fetchedAt));
    if (countEl) {
      countEl.hidden = !changed.length;
      countEl.textContent = nf.format(changed.length);
    }
    const item = (s) => {
      const d = s.fresh[0];
      const line = d.line || d.title;
      return `<li><a href="/story/${esc(s.id)}#dev-${esc(d.id)}"><span class="t">${esc(line)}</span><span class="d">${esc([s.title !== line && s.title, d.source].filter(Boolean).join(" · "))}</span></a></li>`;
    };
    if (since) {
      since.hidden = !changed.length;
      since.querySelector("[data-since-list]").innerHTML = changed.slice(0, 3).map(item).join("");
      since.querySelector("[data-since-more]").hidden = changed.length <= 3;
    }
    if (list) {
      empty.hidden = withNew.length > 0;
      list.innerHTML = withNew
        .map(
          (s) => `<article class="row${s.fresh.length ? "" : " quiet"}"><div class="pulse"><strong>${esc(nf.format(s.fresh.length))}</strong><span>جديد منذ زيارتك</span></div>
<div><h3><a href="/story/${esc(s.id)}">${esc(s.title)}</a></h3>${
            s.developments[0] ? `<div class="delta"><b>${s.fresh.length ? "الجديد:" : (s.developments.some((d) => !d.isOpening) ? "آخر تطور:" : "بداية القصة:")}</b> ${esc((s.fresh[0] || s.developments.find((d) => !d.isOpening) || s.developments[0]).title)}</div>` : ""
          }</div>
<div class="row-side"><button class="btn followed follow" type="button" data-follow="${esc(s.id)}" data-latest="${esc(Math.max(0, ...s.developments.map((d) => Date.parse(d.fetchedAt))))}" aria-pressed="true">تتابعها</button>${
            sub ? `<label class="alert-check"><input type="checkbox" data-alert-check="${esc(s.id)}"${alertIds.has(String(s.id)) ? " checked" : ""}> نبّهني</label>` : ""
          }</div></article>`,
        )
        .join("");
    }
  }
  if (head && PUSH_KEY && head.dataset.story in follows) {
    currentSub().then(async (sub) => {
      if (sub) await loadAlertIds(sub);
      paintSlot("ask", sub);
    });
  }
  refresh();
})();
