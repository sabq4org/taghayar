// Follows live in this browser only: { [storyId]: fetch time (ms) of the newest development seen }.
(() => {
  "use strict";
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

  function paintButton(btn) {
    const on = btn.dataset.follow in follows;
    btn.setAttribute("aria-pressed", String(on));
    btn.textContent = on ? "تتابعها" : "تابع القصة";
    btn.classList.toggle("followed", on);
    btn.classList.toggle("secondary", !on);
  }
  document.querySelectorAll("[data-follow]").forEach(paintButton);

  document.addEventListener("click", async (event) => {
    const btn = event.target.closest("[data-follow]");
    if (btn) {
      const id = btn.dataset.follow;
      if (id in follows) delete follows[id];
      else follows[id] = Number(btn.dataset.latest) || Date.now();
      save(follows);
      document.querySelectorAll(`[data-follow="${CSS.escape(id)}"]`).forEach(paintButton);
      refresh();
      return;
    }
    const report = event.target.closest("[data-report]");
    if (report) {
      report.disabled = true;
      try {
        await fetch(`/api/stories/${encodeURIComponent(report.dataset.report)}/report`, { method: "POST" });
      } catch {}
      report.hidden = true;
      document.querySelector("[data-report-done]")?.removeAttribute("hidden");
    }
  });

  // Story page: mark developments newer than the last visit, then remember this visit.
  const head = document.querySelector("[data-story]");
  if (head && head.dataset.story in follows) {
    const seen = follows[head.dataset.story];
    document.querySelectorAll("[data-dev-at]").forEach((el) => {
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

  async function refresh() {
    const ids = Object.keys(follows).slice(0, MAX_FOLLOWS);
    const countEl = document.querySelector("[data-new-count]");
    const since = document.getElementById("since");
    const list = document.querySelector("[data-following-list]");
    const empty = document.querySelector("[data-following-empty]");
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
      .map((s) => ({ ...s, fresh: s.developments.filter((d) => Date.parse(d.fetchedAt) > (follows[s.id] ?? 0)) }))
      .sort((a, b) => b.fresh.length - a.fresh.length);
    const changed = withNew.filter((s) => s.fresh.length);
    if (countEl) {
      countEl.hidden = !changed.length;
      countEl.textContent = nf.format(changed.length);
    }
    const item = (s) =>
      `<li><a href="/story/${esc(s.id)}"><span class="n">${esc(nf.format(s.fresh.length))} جديد</span><span class="t">${esc(s.title)}</span><span class="d">${esc(s.fresh[0].title)}</span></a></li>`;
    if (since) {
      since.hidden = !changed.length;
      since.querySelector("[data-since-list]").innerHTML = changed.slice(0, 5).map(item).join("");
    }
    if (list) {
      empty.hidden = withNew.length > 0;
      list.innerHTML = withNew
        .map(
          (s) => `<article class="row${s.fresh.length ? "" : " quiet"}"><div class="pulse"><strong>${esc(nf.format(s.fresh.length))}</strong><span>جديد منذ زيارتك</span></div>
<div><h3><a href="/story/${esc(s.id)}">${esc(s.title)}</a></h3>${
            s.developments[0] ? `<div class="delta"><b>${s.fresh.length ? "الجديد:" : "آخر تطور:"}</b> ${esc(s.developments[0].title)}</div>` : ""
          }</div>
<button class="btn followed follow" type="button" data-follow="${esc(s.id)}" data-latest="${esc(Math.max(0, ...s.developments.map((d) => Date.parse(d.fetchedAt))))}" aria-pressed="true">تتابعها</button></article>`,
        )
        .join("");
    }
  }
  refresh();
})();
