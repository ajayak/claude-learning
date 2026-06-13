/*
 * app.js — render loop and interactions for the learning guide.
 *
 * Classic <script>, loaded after seed.js and db.js. Reads/writes IndexedDB
 * through window.LG_DB. Progress bars are always computed from the full
 * resource set; filters only change which rows are visible.
 */
(function () {
  "use strict";

  // ---- tiny DOM helpers -------------------------------------------------
  function $(sel) {
    return document.querySelector(sel);
  }

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (v === null || v === undefined || v === false) return;
        if (k === "class") node.className = v;
        else if (k === "text") node.textContent = v;
        else if (k === "html") node.innerHTML = v; // never used with user data
        else if (k === "dataset") {
          Object.keys(v).forEach(function (dk) {
            node.dataset[dk] = v[dk];
          });
        } else if (k in node && k !== "list") {
          try {
            node[k] = v;
          } catch (e) {
            node.setAttribute(k, v);
          }
        } else {
          node.setAttribute(k, v);
        }
      });
    }
    if (children != null) {
      (Array.isArray(children) ? children : [children]).forEach(function (c) {
        if (c == null) return;
        node.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
      });
    }
    return node;
  }

  function byOrder(a, b) {
    return a.order - b.order;
  }

  // ---- state ------------------------------------------------------------
  var state = {
    modules: [],
    resources: [],
    byModule: {},
    progress: {}, // resourceId -> { resourceId, status, note, updatedAt }
    filters: { status: "all", type: "all", difficulty: "all" },
    rowEls: {}, // resourceId -> { row, checkbox, saved }
    moduleEls: {}, // moduleId -> { card, fill, count }
  };
  var noteTimers = {};
  var DONE = "done";
  var TODO = "todo";

  function progressOf(id) {
    return state.progress[id] || { resourceId: id, status: TODO, note: "" };
  }

  // ---- boot -------------------------------------------------------------
  document.addEventListener("DOMContentLoaded", init);

  function init() {
    wireTheme();
    ensureReady()
      .then(loadData)
      .then(function () {
        buildFilters();
        renderModules();
        applyFilters();
        updateProgress();
        var loading = $("#loading");
        if (loading) loading.hidden = true;
        var app = $("#app");
        if (app) app.hidden = false;
      })
      .catch(showFatal);
  }

  function ensureReady() {
    if (!window.LG_SEED) {
      return Promise.reject(new Error("seed.js did not load — curriculum data is missing."));
    }
    if (!window.LG_DB) {
      return Promise.reject(new Error("db.js did not load — storage layer is missing."));
    }
    return window.LG_DB.ensureSeeded(window.LG_SEED);
  }

  function loadData() {
    return Promise.all([
      window.LG_DB.getAll("modules"),
      window.LG_DB.getAll("resources"),
      window.LG_DB.getAll("progress"),
    ]).then(function (res) {
      state.modules = (res[0] || []).slice().sort(byOrder);
      state.resources = (res[1] || []).slice().sort(byOrder);
      state.byModule = {};
      state.resources.forEach(function (r) {
        if (!state.byModule[r.moduleId]) state.byModule[r.moduleId] = [];
        state.byModule[r.moduleId].push(r);
      });
      state.progress = {};
      (res[2] || []).forEach(function (p) {
        state.progress[p.resourceId] = p;
      });
    });
  }

  // ---- filters ----------------------------------------------------------
  function distinct(list, key) {
    var seen = {};
    var out = [];
    list.forEach(function (item) {
      if (!seen[item[key]]) {
        seen[item[key]] = true;
        out.push(item[key]);
      }
    });
    return out;
  }

  function titleCase(s) {
    return s.charAt(0).toUpperCase() + s.slice(1);
  }

  function buildFilters() {
    var container = $("#filters");
    if (!container) return;
    container.textContent = "";

    var statusSel = makeSelect("filter-status", "Status", [
      { value: "all", label: "All" },
      { value: TODO, label: "To do" },
      { value: DONE, label: "Done" },
    ]);

    var typeOpts = [{ value: "all", label: "All" }].concat(
      distinct(state.resources, "type")
        .sort()
        .map(function (t) {
          return { value: t, label: titleCase(t) };
        })
    );
    var typeSel = makeSelect("filter-type", "Type", typeOpts);

    var diffOpts = [{ value: "all", label: "All" }].concat(
      distinct(state.resources, "difficulty")
        .sort()
        .map(function (d) {
          return { value: d, label: titleCase(d) };
        })
    );
    var diffSel = makeSelect("filter-difficulty", "Difficulty", diffOpts);

    statusSel.select.addEventListener("change", function (e) {
      state.filters.status = e.target.value;
      applyFilters();
    });
    typeSel.select.addEventListener("change", function (e) {
      state.filters.type = e.target.value;
      applyFilters();
    });
    diffSel.select.addEventListener("change", function (e) {
      state.filters.difficulty = e.target.value;
      applyFilters();
    });

    container.appendChild(statusSel.wrap);
    container.appendChild(typeSel.wrap);
    container.appendChild(diffSel.wrap);
  }

  function makeSelect(id, labelText, options) {
    var select = el("select", { id: id, class: "filter-select" });
    options.forEach(function (o) {
      select.appendChild(el("option", { value: o.value, text: o.label }));
    });
    var label = el("label", { class: "filter-label", htmlFor: id, text: labelText });
    var wrap = el("div", { class: "filter" }, [label, select]);
    return { wrap: wrap, select: select };
  }

  function matchesFilters(resource) {
    var f = state.filters;
    if (f.status !== "all" && progressOf(resource.id).status !== f.status) return false;
    if (f.type !== "all" && resource.type !== f.type) return false;
    if (f.difficulty !== "all" && resource.difficulty !== f.difficulty) return false;
    return true;
  }

  function applyFilters() {
    var anyVisible = false;
    state.modules.forEach(function (m) {
      var resources = state.byModule[m.id] || [];
      var visibleCount = 0;
      resources.forEach(function (r) {
        var visible = matchesFilters(r);
        var refs = state.rowEls[r.id];
        if (refs) refs.row.hidden = !visible;
        if (visible) visibleCount++;
      });
      var modRefs = state.moduleEls[m.id];
      if (modRefs) modRefs.card.hidden = visibleCount === 0;
      if (visibleCount > 0) anyVisible = true;
    });
    var empty = $("#empty-state");
    if (empty) empty.hidden = anyVisible || state.resources.length === 0;
  }

  // ---- rendering --------------------------------------------------------
  function renderModules() {
    var root = $("#modules");
    if (!root) return;
    root.textContent = "";
    state.rowEls = {};
    state.moduleEls = {};

    state.modules.forEach(function (m) {
      var resources = state.byModule[m.id] || [];
      var totalMin = resources.reduce(function (sum, r) {
        return sum + (Number(r.estMinutes) || 0);
      }, 0);

      var fill = el("div", { class: "bar-fill" });
      var bar = el(
        "div",
        {
          class: "bar",
          role: "progressbar",
          "aria-valuemin": "0",
          "aria-valuemax": "100",
          "aria-valuenow": "0",
        },
        fill
      );
      var count = el("span", { class: "module-count", text: "0 / " + resources.length });

      var header = el("div", { class: "module-head" }, [
        el("div", { class: "module-head-top" }, [
          el("h2", { class: "module-title" }, [
            el("span", { class: "module-order", text: "Module " + m.order }),
            el("span", { text: m.title }),
          ]),
          count,
        ]),
        el("p", { class: "module-summary", text: m.summary }),
        el("div", { class: "module-meta" }, [
          el("span", { text: resources.length + " resources" }),
          el("span", { class: "dot", text: "•" }),
          el("span", { text: "≈ " + formatMinutes(totalMin) }),
        ]),
        bar,
      ]);

      var list = el("ul", { class: "resource-list" });
      resources.forEach(function (r) {
        list.appendChild(renderResource(r));
      });

      var card = el("section", { class: "module-card" }, [header, list]);
      root.appendChild(card);
      state.moduleEls[m.id] = { card: card, fill: fill, bar: bar, count: count, total: resources.length };
    });
  }

  function renderResource(r) {
    var p = progressOf(r.id);
    var isDone = p.status === DONE;

    var checkbox = el("input", {
      type: "checkbox",
      class: "res-check",
      checked: isDone,
      "aria-label": "Mark '" + r.title + "' as done",
    });
    checkbox.addEventListener("change", function () {
      toggleDone(r.id, checkbox.checked);
    });

    var link = el("a", {
      class: "res-title",
      href: r.url,
      target: "_blank",
      rel: "noopener noreferrer",
      text: r.title,
    });

    var chips = el("div", { class: "res-chips" }, [
      el("span", { class: "chip chip-source", text: r.source }),
      el("span", { class: "chip chip-type", dataset: { type: r.type }, text: r.type }),
      el("span", {
        class: "chip chip-diff",
        dataset: { diff: r.difficulty },
        text: r.difficulty,
      }),
      el("span", { class: "chip chip-time", text: "≈ " + formatMinutes(r.estMinutes) }),
    ]);

    var why = el("p", { class: "res-why", text: r.why });

    var saved = el("span", { class: "note-saved", text: "Saved", "aria-live": "polite" });
    var notes = el("textarea", {
      class: "res-notes",
      rows: 2,
      placeholder: "Notes…",
      "aria-label": "Notes for " + r.title,
    });
    notes.value = p.note || "";
    notes.addEventListener("input", function () {
      scheduleNoteSave(r.id, notes.value, saved);
    });
    notes.addEventListener("blur", function () {
      flushNoteSave(r.id, notes.value, saved);
    });

    var notesWrap = el("div", { class: "res-notes-wrap" }, [notes, saved]);

    var headlineChildren = [link];
    if (r.video && r.video.url) {
      var watch = el("a", {
        class: "res-watch",
        href: r.video.url,
        target: "_blank",
        rel: "noopener noreferrer",
        title:
          "Watch instead: " +
          r.video.title +
          (r.video.channel ? " — " + r.video.channel : ""),
      });
      watch.appendChild(
        el("span", { class: "res-watch-icon", "aria-hidden": "true", text: "▶" })
      );
      watch.appendChild(document.createTextNode(" Watch"));
      headlineChildren.push(watch);
    }

    var main = el("div", { class: "res-main" }, [
      el("div", { class: "res-headline" }, headlineChildren),
      chips,
      why,
      notesWrap,
    ]);

    var row = el("li", { class: "resource" + (isDone ? " done" : "") }, [
      el("label", { class: "res-check-wrap" }, [checkbox]),
      main,
    ]);

    state.rowEls[r.id] = { row: row, checkbox: checkbox, saved: saved };
    return row;
  }

  function formatMinutes(min) {
    min = Number(min) || 0;
    if (min < 60) return min + " min";
    var h = Math.floor(min / 60);
    var m = min % 60;
    return m === 0 ? h + " h" : h + " h " + m + " min";
  }

  // ---- progress math (always over ALL resources, ignores filters) -------
  function updateProgress() {
    var overallDone = 0;
    var overallTotal = state.resources.length;
    var remainingMin = 0;
    var totalMin = 0;

    state.modules.forEach(function (m) {
      var resources = state.byModule[m.id] || [];
      var done = 0;
      resources.forEach(function (r) {
        var mins = Number(r.estMinutes) || 0;
        totalMin += mins;
        if (progressOf(r.id).status === DONE) {
          done++;
          overallDone++;
        } else {
          remainingMin += mins;
        }
      });
      var refs = state.moduleEls[m.id];
      if (refs) {
        var pct = refs.total ? Math.round((done / refs.total) * 100) : 0;
        refs.fill.style.width = pct + "%";
        refs.bar.setAttribute("aria-valuenow", String(pct));
        refs.count.textContent = done + " / " + refs.total;
        refs.card.classList.toggle("module-complete", refs.total > 0 && done === refs.total);
      }
    });

    var overallPct = overallTotal ? Math.round((overallDone / overallTotal) * 100) : 0;
    var fill = $("#overall-fill");
    var bar = $("#overall-bar");
    if (fill) fill.style.width = overallPct + "%";
    if (bar) bar.setAttribute("aria-valuenow", String(overallPct));

    var label = $("#overall-label");
    if (label) {
      label.textContent =
        overallDone + " of " + overallTotal + " done · " + overallPct + "%";
    }
    var sub = $("#overall-sub");
    if (sub) {
      sub.textContent =
        "≈ " + formatMinutes(totalMin) + " total · ≈ " + formatMinutes(remainingMin) + " left";
    }
  }

  // ---- mutations --------------------------------------------------------
  function toggleDone(resourceId, checked) {
    var existing = progressOf(resourceId);
    var record = {
      resourceId: resourceId,
      status: checked ? DONE : TODO,
      note: existing.note || "",
      updatedAt: new Date().toISOString(),
    };
    state.progress[resourceId] = record;

    var refs = state.rowEls[resourceId];
    if (refs) {
      refs.row.classList.toggle("done", checked);
      if (refs.checkbox.checked !== checked) refs.checkbox.checked = checked;
    }
    updateProgress();
    applyFilters(); // a status filter may hide/show this row now

    window.LG_DB.put("progress", record).catch(function (err) {
      announceError("Could not save progress: " + err.message);
    });
  }

  function scheduleNoteSave(resourceId, value, savedEl) {
    if (noteTimers[resourceId]) clearTimeout(noteTimers[resourceId]);
    noteTimers[resourceId] = setTimeout(function () {
      flushNoteSave(resourceId, value, savedEl);
    }, 600);
  }

  function flushNoteSave(resourceId, value, savedEl) {
    if (noteTimers[resourceId]) {
      clearTimeout(noteTimers[resourceId]);
      delete noteTimers[resourceId];
    }
    var existing = progressOf(resourceId);
    if ((existing.note || "") === value && state.progress[resourceId]) return; // nothing changed
    var record = {
      resourceId: resourceId,
      status: existing.status || TODO,
      note: value,
      updatedAt: new Date().toISOString(),
    };
    state.progress[resourceId] = record;
    window.LG_DB.put("progress", record)
      .then(function () {
        flashSaved(savedEl);
      })
      .catch(function (err) {
        announceError("Could not save note: " + err.message);
      });
  }

  function flashSaved(savedEl) {
    if (!savedEl) return;
    savedEl.classList.add("visible");
    if (savedEl._timer) clearTimeout(savedEl._timer);
    savedEl._timer = setTimeout(function () {
      savedEl.classList.remove("visible");
    }, 1400);
  }

  // ---- theme ------------------------------------------------------------
  function effectiveTheme() {
    if (document.documentElement.dataset.theme) {
      return document.documentElement.dataset.theme;
    }
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light";
  }

  function wireTheme() {
    var btn = $("#theme-toggle");
    if (!btn) return;
    updateThemeButton(btn);
    btn.addEventListener("click", function () {
      var next = effectiveTheme() === "dark" ? "light" : "dark";
      document.documentElement.dataset.theme = next;
      try {
        localStorage.setItem("lg-theme", next);
      } catch (e) {
        /* storage may be unavailable; theme still applies for this session */
      }
      updateThemeButton(btn);
    });
  }

  function updateThemeButton(btn) {
    var current = effectiveTheme();
    var dark = current === "dark";
    btn.textContent = dark ? "☀ Light" : "🌙 Dark";
    btn.setAttribute("aria-label", "Switch to " + (dark ? "light" : "dark") + " theme");
    btn.setAttribute("title", "Switch to " + (dark ? "light" : "dark") + " theme");
  }

  // ---- errors -----------------------------------------------------------
  function announceError(message) {
    var banner = $("#error");
    if (!banner) return;
    banner.textContent = message;
    banner.hidden = false;
  }

  function showFatal(err) {
    var loading = $("#loading");
    if (loading) loading.hidden = true;
    var banner = $("#error");
    var msg =
      (err && err.message ? err.message : String(err)) +
      " — if you opened this file directly and storage is blocked, serve the folder over http (see the README/run note).";
    if (banner) {
      banner.textContent = "Could not start: " + msg;
      banner.hidden = false;
    }
    // Surface in console only on genuine failure (clean loads stay silent).
    if (window.console && console.error) console.error("[learning-guide]", err);
  }
})();
