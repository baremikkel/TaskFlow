const KEY_STORAGE = "taskflow-api-key";
const STATUS = {
  draft: "Venter på godkendelse",
  changes_requested: "Ændringer ønsket",
  approved: "Godkendt",
};
const kr = (n) => (n == null ? "" : `${Number(n).toFixed(2).replace(".", ",")} kr`);
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null));
  return node;
};

let plan = null;
let savedUrls = new Set();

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

function recipeItem(r, { saved }) {
  const title = r.url
    ? el("a", { href: r.url, target: "_blank", rel: "noopener", textContent: r.name })
    : el("strong", { textContent: r.name });
  const li = el(
    "li",
    { className: "card recipe" },
    el("div", { className: "recipe-head" }, title, r.source ? el("span", { className: "muted", textContent: ` · ${r.source}` }) : null)
  );
  if (r.servings) li.append(el("p", { className: "muted", textContent: r.servings }));
  if (r.ingredients || r.how) {
    const d = el("details", {}, el("summary", { textContent: "Ingredienser og fremgangsmåde" }));
    if (r.ingredients) d.append(el("pre", { textContent: r.ingredients }));
    if (r.how) d.append(el("p", { textContent: r.how }));
    li.append(d);
  }
  if (r.notes) li.append(el("p", { className: "muted", textContent: r.notes }));
  if (saved) {
    const del = el("button", { className: "link", textContent: "Fjern" });
    del.onclick = async () => {
      if (!confirm(`Fjern "${r.name}" fra dine opskrifter?`)) return;
      await request(`/api/recipes/${r.id}`, { method: "DELETE" }).catch((e) => showError(e.message));
      loadSaved();
    };
    li.append(del);
  } else {
    const isSaved = r.url && savedUrls.has(r.url);
    const btn = el("button", { className: "link", textContent: isSaved ? "Gemt ✓" : "Gem opskrift", disabled: isSaved });
    btn.onclick = async () => {
      btn.disabled = true;
      try {
        await request("/api/recipes", { method: "POST", body: JSON.stringify(r) });
        btn.textContent = "Gemt ✓";
        loadSaved();
      } catch (e) {
        btn.disabled = false;
        showError(`Kunne ikke gemme: ${e.message}`);
      }
    };
    li.append(btn);
  }
  return li;
}

function renderPlan() {
  $("empty").hidden = !!plan;
  $("plan").hidden = !plan;
  if (!plan) return;

  $("plan-title").textContent = plan.title;
  $("plan-meta").textContent = [
    plan.total_estimate != null ? `Anslået ${kr(plan.total_estimate)}` : null,
    plan.budget != null ? `budget ${kr(plan.budget)}` : null,
  ].filter(Boolean).join(" af ");
  const status = $("plan-status");
  status.textContent = STATUS[plan.status] || plan.status;
  status.className = `badge status-${plan.status}`;
  $("plan-summary").textContent = plan.summary || "";
  $("actions").hidden = plan.status === "approved";
  $("action-msg").textContent =
    plan.status === "changes_requested" ? `Sendt til Claude: "${plan.feedback}"` : "";

  $("days").replaceChildren(
    ...plan.days.map((d) =>
      el("tr", {},
        el("th", { textContent: d.day }),
        el("td", { textContent: d.breakfast || "" }),
        el("td", { textContent: d.lunch || "" }),
        el("td", { textContent: d.dinner || "" }))
    )
  );

  $("recipes").replaceChildren(...plan.recipes.map((r) => recipeItem(r, { saved: false })));

  const byStore = new Map();
  for (const item of plan.shopping) {
    if (!byStore.has(item.store)) byStore.set(item.store, []);
    byStore.get(item.store).push(item);
  }
  $("shopping").replaceChildren(
    ...[...byStore].map(([store, items]) => {
      const total = items.reduce((s, i) => s + (i.price || 0), 0);
      return el("div", { className: "card store" },
        el("h4", { textContent: `${store} · ${kr(total)}` }),
        el("ul", {}, ...items.map((i) =>
          el("li", {},
            el("span", { textContent: [i.name, i.quantity].filter(Boolean).join(", ") }),
            i.on_offer ? el("span", { className: "badge offer", textContent: "tilbud" }) : null,
            el("span", { className: "price", textContent: kr(i.price) })))));
    })
  );
}

async function loadSaved() {
  try {
    const recipes = await request("/api/recipes");
    savedUrls = new Set(recipes.map((r) => r.url).filter(Boolean));
    $("saved").replaceChildren(...recipes.map((r) => recipeItem(r, { saved: true })));
    $("saved-empty").hidden = recipes.length > 0;
    if (plan) $("recipes").replaceChildren(...plan.recipes.map((r) => recipeItem(r, { saved: false })));
  } catch (e) {
    showError(`Kunne ikke hente opskrifter: ${e.message}`);
  }
}

async function loadPlan(id) {
  try {
    plan = await request(id ? `/api/mealplans/${id}` : "/api/mealplans/latest").catch((e) => {
      if (/findes ikke/.test(e.message)) return null;
      throw e;
    });
    renderPlan();
    const history = await request("/api/mealplans");
    $("history").replaceChildren(
      ...history.map((p) => {
        const a = el("a", { href: `?id=${p.id}`, textContent: p.title });
        return el("li", {}, a, el("span", { className: "muted", textContent: ` · ${STATUS[p.status] || p.status}` }));
      })
    );
  } catch (e) {
    showError(`Kunne ikke hente madplan: ${e.message}`);
  }
}

$("approve").onclick = async () => {
  if (!plan) return;
  $("approve").disabled = true;
  try {
    const result = await request(`/api/mealplans/${plan.id}/approve`, { method: "POST" });
    plan = result.plan;
    renderPlan();
    $("actions").hidden = false;
    $("approve").hidden = true;
    $("action-msg").textContent = `Godkendt. ${result.tasks_created} varer er lagt i TaskFlow under projektet "Madplan".`;
  } catch (e) {
    showError(`Kunne ikke godkende: ${e.message}`);
  } finally {
    $("approve").disabled = false;
  }
};

$("send-feedback").onclick = async () => {
  const feedback = $("feedback").value.trim();
  if (!plan || !feedback) return;
  try {
    plan = await request(`/api/mealplans/${plan.id}/feedback`, {
      method: "POST",
      body: JSON.stringify({ feedback }),
    });
    $("feedback").value = "";
    renderPlan();
  } catch (e) {
    showError(`Kunne ikke sende: ${e.message}`);
  }
};

const id = new URLSearchParams(location.search).get("id");
loadSaved().then(() => loadPlan(id));
