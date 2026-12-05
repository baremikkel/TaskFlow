const KEY_STORAGE = "taskflow-api-key";
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null));
  return node;
};

let data = { programs: [], last: [], weights: [], recent: [] };
let currentId = null;
let editing = false;

async function request(url, options = {}, retried = false) {
  const headers = { "Content-Type": "application/json" };
  const key = localStorage.getItem(KEY_STORAGE);
  if (key) headers.Authorization = `Bearer ${key}`;
  const res = await fetch(url, { ...options, headers });
  if (res.status === 401 && !retried) {
    const entered = prompt("TaskFlow kræver en API-nøgle:");
    if (entered) {
      localStorage.setItem(KEY_STORAGE, entered.trim());
      return request(url, options, true);
    }
  }
  if (res.status === 401) localStorage.removeItem(KEY_STORAGE);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Fejl ${res.status}`);
  return body;
}

function showError(msg) {
  $("error").textContent = msg;
  $("error").hidden = !msg;
}

const fmt = (sets) => sets.map(([kg, r]) => `${kg ?? "?"}x${r ?? "?"}`).join(", ");
const lastOf = (name) => data.last.find((l) => l.exercise.toLowerCase() === name.toLowerCase());
const current = () => data.programs.find((p) => p.id === currentId);

async function load() {
  try {
    data = await request("/api/fitness/overview");
    if (!current()) currentId = data.programs[0]?.id ?? null;
    showError("");
  } catch (err) {
    showError(err.message);
  }
  render();
}

function render() {
  const tabs = $("tabs");
  tabs.replaceChildren(
    ...data.programs.map((p) =>
      el("button", { className: p.id === currentId ? "tab active" : "tab", onclick: () => { currentId = p.id; editing = false; render(); } }, p.name)
    ),
    el("button", { className: "tab", onclick: newProgram }, "+ Nyt program")
  );
  const view = $("view");
  view.replaceChildren();
  const p = current();
  if (p) {
    const bar = el("div", { className: "row" },
      el("button", { onclick: () => { editing = !editing; render(); } }, editing ? "Færdig med at rette" : "Ret program"),
      el("button", { onclick: () => removeProgram(p) }, "Slet program"));
    view.append(bar, editing ? editor(p) : logger(p));
  }
  const w = data.weights;
  $("weights").textContent = w.length ? w.slice(0, 10).map((x) => `${x.date}: ${x.kg} kg`).join("  ·  ") : "Ingen målinger endnu.";
  const t = $("recent");
  t.replaceChildren(
    el("thead", {}, el("tr", {}, ...["Dato", "Øvelse", "Sæt"].map((h) => el("th", {}, h)))),
    el("tbody", {}, ...data.recent.map((r) => el("tr", {}, el("td", {}, `${r.date} ${r.weekday ?? ""}`), el("td", {}, r.exercise), el("td", {}, fmt(r.sets)))))
  );
}

function logger(p) {
  const wrap = el("div");
  for (const day of p.days) {
    const inputs = [];
    const card = el("div", { className: "card" }, el("strong", {}, day.name));
    for (const ex of day.exercises) {
      const l = lastOf(ex.name);
      const sets = [0, 1, 2].map((k) => {
        const kg = el("input", { type: "number", step: "0.5", placeholder: "kg", className: "num", value: l?.sets[k]?.[0] ?? "" });
        const reps = el("input", { type: "number", placeholder: "reps", className: "num", value: l?.sets[k]?.[1] ?? "" });
        return [kg, reps];
      });
      inputs.push([ex.name, sets]);
      card.append(el("div", { className: "ex" },
        el("div", {}, el("b", {}, ex.name), ex.note ? ` (${ex.note})` : ""),
        el("div", { className: "muted" }, `Sidste session: ${l ? `${l.date}: ${fmt(l.sets)}` : "ingen endnu"}`),
        el("div", { className: "row" }, ...sets.map(([kg, r], k) => el("span", {}, `S${k + 1} `, kg, " ", r)))));
    }
    const msg = el("span", { className: "muted" });
    card.append(el("button", { className: "primary", onclick: async () => {
      const entries = inputs.map(([exercise, sets]) => ({ exercise, sets: sets.map(([a, b]) => [a.value, b.value]) }))
        .filter((e) => e.sets.some(([a, b]) => a || b));
      if (!entries.length) { msg.textContent = "Ingen sæt udfyldt."; return; }
      try {
        await request("/api/fitness/sessions", { method: "POST", body: JSON.stringify({ program: p.name, entries }) });
        await load();
      } catch (err) { showError(err.message); }
    } }, "Gem session"), " ", msg);
    wrap.append(card);
  }
  return wrap;
}

function editor(p) {
  const draft = JSON.parse(JSON.stringify(p));
  const wrap = el("div");
  const name = el("input", { value: draft.name, placeholder: "Programnavn", maxLength: 100 });
  const dayBoxes = el("div");
  function drawDays() {
    dayBoxes.replaceChildren(...draft.days.map((d, i) => {
      const dn = el("input", { value: d.name, placeholder: "Dagens navn", oninput: () => (d.name = dn.value) });
      const exs = d.exercises.map((e, j) => {
        const en = el("input", { value: e.name, placeholder: "Øvelse", oninput: () => (e.name = en.value) });
        const note = el("input", { value: e.note ?? "", placeholder: "fx 3×8–10", oninput: () => (e.note = note.value) });
        return el("div", { className: "row" }, en, note, el("button", { onclick: () => { d.exercises.splice(j, 1); drawDays(); } }, "✕"));
      });
      return el("div", { className: "card" }, dn, ...exs,
        el("button", { onclick: () => { d.exercises.push({ name: "" }); drawDays(); } }, "+ Øvelse"), " ",
        el("button", { onclick: () => { draft.days.splice(i, 1); drawDays(); } }, "Fjern dag"));
    }));
  }
  drawDays();
  wrap.append(el("div", { className: "card" }, name), dayBoxes,
    el("button", { onclick: () => { draft.days.push({ name: `Dag ${draft.days.length + 1}`, exercises: [{ name: "" }] }); drawDays(); } }, "+ Ny dag"), " ",
    el("button", { className: "primary", onclick: async () => {
      draft.name = name.value;
      draft.days = draft.days.map((d) => ({ ...d, exercises: d.exercises.filter((e) => e.name.trim()).map((e) => ({ name: e.name.trim(), ...(e.note?.trim() ? { note: e.note.trim() } : {}) })) }));
      try {
        await request(`/api/fitness/programs/${p.id}`, { method: "PUT", body: JSON.stringify({ name: draft.name, days: draft.days }) });
        editing = false;
        await load();
      } catch (err) { showError(err.message); }
    } }, "Gem program"));
  return wrap;
}

async function newProgram() {
  try {
    const p = await request("/api/fitness/programs", { method: "POST", body: JSON.stringify({ name: "Nyt program", days: [{ name: "Dag 1", exercises: [] }] }) });
    currentId = p.id;
    editing = true;
    await load();
  } catch (err) { showError(err.message); }
}

async function removeProgram(p) {
  if (!confirm(`Slet "${p.name}"? Dine loggede sæt bliver gemt.`)) return;
  try {
    await request(`/api/fitness/programs/${p.id}`, { method: "DELETE" });
    currentId = null;
    await load();
  } catch (err) { showError(err.message); }
}

$("weight-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    await request("/api/fitness/weights", { method: "POST", body: JSON.stringify({ kg: $("kg").value }) });
    $("kg").value = "";
    await load();
  } catch (err) { showError(err.message); }
});

load();
