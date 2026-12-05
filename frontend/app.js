const API = "/api/tasks";

const form = document.getElementById("task-form");
const titleInput = document.getElementById("title");
const descInput = document.getElementById("description");
const dueInput = document.getElementById("due_date");
const priorityInput = document.getElementById("priority");
const projectInput = document.getElementById("project");
const list = document.getElementById("task-list");
const template = document.getElementById("task-template");
const errorEl = document.getElementById("error");
const emptyEl = document.getElementById("empty");
const counterEl = document.getElementById("counter");

const dateFormat = new Intl.DateTimeFormat("da-DK", { dateStyle: "medium", timeStyle: "short" });
const dueFormat = new Intl.DateTimeFormat("da-DK", { day: "numeric", month: "short" });
const PRIORITY_LABEL = { 1: "Høj", 3: "Lav" };
const KEY_STORAGE = "taskflow-api-key";

let tasks = [];

// Kører serveren med API_KEY, spørges der efter nøglen én gang, og den gemmes i browseren.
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
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `Fejl ${res.status}`);
  }
  return res.status === 204 ? null : res.json();
}

function showError(message) {
  errorEl.textContent = message;
  errorEl.hidden = !message;
}

function todayString() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// Samme rækkefølge som API'et: åbne først, så deadline, prioritet og nyeste
function sortTasks() {
  tasks.sort(
    (a, b) =>
      a.is_completed - b.is_completed ||
      (a.due_date ?? "9999").localeCompare(b.due_date ?? "9999") ||
      a.priority - b.priority ||
      new Date(b.created_at) - new Date(a.created_at)
  );
}

function setBadge(el, text, className) {
  el.textContent = text ?? "";
  el.hidden = !text;
  if (className) el.classList.add(className);
}

function render() {
  list.replaceChildren(
    ...tasks.map((task) => {
      const li = template.content.firstElementChild.cloneNode(true);
      li.dataset.id = task.id;
      li.classList.toggle("done", task.is_completed);
      li.querySelector(".toggle").checked = task.is_completed;
      li.querySelector(".title").textContent = task.title;
      li.querySelector(".description").textContent = task.description ?? "";
      setBadge(li.querySelector(".priority"), PRIORITY_LABEL[task.priority], `p${task.priority}`);
      const overdue = !task.is_completed && task.due_date && task.due_date < todayString();
      setBadge(
        li.querySelector(".due"),
        task.due_date && `Frist ${dueFormat.format(new Date(`${task.due_date}T12:00`))}`,
        overdue ? "overdue" : null
      );
      setBadge(li.querySelector(".project"), task.project);
      li.querySelector(".tags").textContent = (task.tags ?? []).map((t) => `#${t}`).join(" ");
      const time = li.querySelector(".date");
      time.dateTime = task.created_at;
      time.textContent = dateFormat.format(new Date(task.created_at));
      return li;
    })
  );
  emptyEl.hidden = tasks.length > 0;
  const remaining = tasks.filter((t) => !t.is_completed).length;
  counterEl.textContent = tasks.length ? `${remaining} af ${tasks.length} tilbage` : "";
}

// READ
async function loadTasks() {
  try {
    tasks = await request(API);
    render();
  } catch (err) {
    showError(`Kunne ikke hente opgaver: ${err.message}`);
  }
}

// CREATE
form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const title = titleInput.value.trim();
  if (!title) return;

  const button = form.querySelector("button");
  button.disabled = true;
  try {
    const task = await request(API, {
      method: "POST",
      body: JSON.stringify({
        title,
        description: descInput.value,
        due_date: dueInput.value || null,
        priority: Number(priorityInput.value),
        project: projectInput.value,
      }),
    });
    tasks.push(task);
    sortTasks();
    render();
    form.reset();
    titleInput.focus();
    showError("");
  } catch (err) {
    showError(`Kunne ikke oprette opgave: ${err.message}`);
  } finally {
    button.disabled = false;
  }
});

// UPDATE (toggle) og DELETE via event delegation
list.addEventListener("change", async (e) => {
  if (!e.target.classList.contains("toggle")) return;
  const id = Number(e.target.closest(".task").dataset.id);
  try {
    const updated = await request(`${API}/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ is_completed: e.target.checked }),
    });
    tasks = tasks.map((t) => (t.id === id ? updated : t));
    sortTasks();
    render();
    showError("");
  } catch (err) {
    e.target.checked = !e.target.checked;
    showError(`Kunne ikke opdatere opgave: ${err.message}`);
  }
});

list.addEventListener("click", async (e) => {
  if (!e.target.classList.contains("delete")) return;
  const id = Number(e.target.closest(".task").dataset.id);
  try {
    await request(`${API}/${id}`, { method: "DELETE" });
    tasks = tasks.filter((t) => t.id !== id);
    render();
    showError("");
  } catch (err) {
    showError(`Kunne ikke slette opgave: ${err.message}`);
  }
});

loadTasks();
