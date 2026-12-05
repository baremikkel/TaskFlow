import { Router } from "express";
import { pool } from "./db.js";
import { ValidationError, createTask } from "./store.js";

// Madplaner: Claude gemmer et udkast (MCP save_meal_plan), brugeren ser det på /madplan.html
// og godkender det. Ved godkendelse bliver indkøbslisten til opgaver i TaskFlow.

const COLUMNS =
  "id, week_start, title, status, budget::float AS budget, total_estimate::float AS total_estimate, " +
  "summary, days, recipes, shopping, feedback, created_at, updated_at, approved_at";

export const SHOPPING_PROJECT = "Madplan";
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function text(value, field, { required = false, max } = {}) {
  if (value === undefined || value === null || value === "") {
    if (required) throw new ValidationError(`${field} er påkrævet`);
    return null;
  }
  if (typeof value !== "string") throw new ValidationError(`${field} skal være tekst`);
  const t = value.trim();
  if (max && t.length > max) throw new ValidationError(`${field} må højst være ${max} tegn`);
  return t || null;
}

function money(value, field) {
  if (value === undefined || value === null || value === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw new ValidationError(`${field} skal være et beløb`);
  return Math.round(n * 100) / 100;
}

function list(value, field, mapItem) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new ValidationError(`${field} skal være en liste`);
  return value.map((item, i) => {
    if (!item || typeof item !== "object") throw new ValidationError(`${field}[${i}] skal være et objekt`);
    return mapItem(item, `${field}[${i}]`);
  });
}

const mapDay = (d, f) => ({
  day: text(d.day, `${f}.day`, { required: true, max: 40 }),
  date: d.date && DATE_RE.test(d.date) ? d.date : null,
  breakfast: text(d.breakfast, `${f}.breakfast`, { max: 300 }),
  lunch: text(d.lunch, `${f}.lunch`, { max: 300 }),
  dinner: text(d.dinner, `${f}.dinner`, { max: 300 }),
});

const mapRecipe = (r, f) => ({
  name: text(r.name, `${f}.name`, { required: true, max: 200 }),
  url: url(r.url, `${f}.url`),
  source: text(r.source, `${f}.source`, { max: 100 }),
  servings: text(r.servings, `${f}.servings`, { max: 50 }),
  ingredients: text(r.ingredients, `${f}.ingredients`, { max: 5000 }),
  how: text(r.how, `${f}.how`, { max: 5000 }),
});

function url(value, field) {
  const t = text(value, field, { max: 2000 });
  if (t && !/^https?:\/\//i.test(t)) throw new ValidationError(`${field} skal være et http(s)-link`);
  return t;
}

const mapItem = (s, f) => ({
  store: text(s.store, `${f}.store`, { max: 50 }) || "Andet",
  name: text(s.name, `${f}.name`, { required: true, max: 200 }),
  quantity: text(s.quantity, `${f}.quantity`, { max: 60 }),
  price: money(s.price, `${f}.price`),
  on_offer: Boolean(s.on_offer),
  note: text(s.note, `${f}.note`, { max: 200 }),
});

function normalizePlan(body, { partial }) {
  const b = body ?? {};
  const out = {};
  if (!partial || "week_start" in b) {
    if (typeof b.week_start !== "string" || !DATE_RE.test(b.week_start)) {
      throw new ValidationError("week_start skal være en dato på formen ÅÅÅÅ-MM-DD");
    }
    out.week_start = b.week_start;
  }
  if (!partial || "title" in b) out.title = text(b.title, "title", { required: true, max: 255 });
  if ("budget" in b) out.budget = money(b.budget, "budget");
  if ("total_estimate" in b) out.total_estimate = money(b.total_estimate, "total_estimate");
  if ("summary" in b) out.summary = text(b.summary, "summary", { max: 5000 });
  const days = list(b.days, "days", mapDay);
  const recipes = list(b.recipes, "recipes", mapRecipe);
  const shopping = list(b.shopping, "shopping", mapItem);
  if (days) out.days = JSON.stringify(days);
  if (recipes) out.recipes = JSON.stringify(recipes);
  if (shopping) out.shopping = JSON.stringify(shopping);
  return out;
}

export async function listMealPlans({ limit = 20 } = {}) {
  const { rows } = await pool.query(
    `SELECT id, week_start, title, status, total_estimate::float AS total_estimate, created_at, approved_at
     FROM meal_plans ORDER BY week_start DESC, id DESC LIMIT $1`,
    [Math.min(Math.max(Number(limit) || 20, 1), 100)]
  );
  return rows;
}

/** Én madplan ud fra id, eller den nyeste uden id. */
export async function getMealPlan(id) {
  const { rows } = id
    ? await pool.query(`SELECT ${COLUMNS} FROM meal_plans WHERE id = $1`, [id])
    : await pool.query(`SELECT ${COLUMNS} FROM meal_plans ORDER BY week_start DESC, id DESC LIMIT 1`);
  return rows[0] ?? null;
}

/** Opret et nyt udkast, eller ret et eksisterende (som så bliver et udkast igen). */
export async function saveMealPlan(body, id) {
  if (id) {
    const existing = await getMealPlan(id);
    if (!existing) return null;
    if (existing.status === "approved") {
      throw new ValidationError("Madplanen er allerede godkendt. Gem en ny i stedet.");
    }
    const data = normalizePlan(body, { partial: true });
    const fields = Object.keys(data);
    const sets = fields.map((f, i) => `${f} = $${i + 1}`);
    sets.push("status = 'draft'", "updated_at = NOW()");
    const { rows } = await pool.query(
      `UPDATE meal_plans SET ${sets.join(", ")} WHERE id = $${fields.length + 1} RETURNING ${COLUMNS}`,
      [...fields.map((f) => data[f]), id]
    );
    return rows[0];
  }
  const data = normalizePlan(body, { partial: false });
  const fields = Object.keys(data);
  const { rows } = await pool.query(
    `INSERT INTO meal_plans (${fields.join(", ")})
     VALUES (${fields.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING ${COLUMNS}`,
    fields.map((f) => data[f])
  );
  return rows[0];
}

/** Brugeren beder om ændringer. Claude læser feedback med get_meal_plan. */
export async function requestChanges(id, feedback) {
  const fb = text(feedback, "feedback", { required: true, max: 5000 });
  const { rows } = await pool.query(
    `UPDATE meal_plans SET status = 'changes_requested', feedback = $1, updated_at = NOW()
     WHERE id = $2 AND status <> 'approved' RETURNING ${COLUMNS}`,
    [fb, id]
  );
  if (!rows[0] && (await getMealPlan(id))) throw new ValidationError("Madplanen er allerede godkendt");
  return rows[0] ?? null;
}

/** Godkend: markér planen og læg indkøbslisten ind som opgaver (én pr. vare). */
export async function approveMealPlan(id) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `UPDATE meal_plans SET status = 'approved', approved_at = NOW(), updated_at = NOW()
       WHERE id = $1 AND status <> 'approved' RETURNING ${COLUMNS}`,
      [id]
    );
    if (!rows[0]) {
      await client.query("ROLLBACK");
      const existing = await getMealPlan(id);
      if (!existing) return null;
      return { plan: existing, tasks_created: 0, already_approved: true };
    }
    await client.query("COMMIT");
    const plan = rows[0];
    let created = 0;
    for (const item of plan.shopping) {
      const details = [
        item.quantity,
        item.price != null ? `${item.price.toFixed(2).replace(".", ",")} kr${item.on_offer ? " (tilbud)" : ""}` : null,
        item.note,
      ].filter(Boolean);
      await createTask({
        title: `${item.name} (${item.store})`.slice(0, 255),
        description: [details.join(" · "), `Madplan: ${plan.title}`].filter(Boolean).join("\n"),
        due_date: plan.week_start,
        project: SHOPPING_PROJECT,
        tags: ["indkøb", item.store],
        source: "madplan",
      });
      created++;
    }
    return { plan, tasks_created: created, already_approved: false };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// Gemte opskrifter (favoritter)
const RECIPE_COLUMNS = "id, name, url, source, servings, ingredients, how, notes, tags, created_at";

export async function listRecipes({ search, tag, limit = 100 } = {}) {
  const where = [];
  const values = [];
  if (search) {
    values.push(`%${search}%`);
    where.push(`(name ILIKE $${values.length} OR ingredients ILIKE $${values.length} OR notes ILIKE $${values.length})`);
  }
  if (tag) {
    values.push(String(tag).toLowerCase());
    where.push(`$${values.length} = ANY(tags)`);
  }
  values.push(Math.min(Math.max(Number(limit) || 100, 1), 500));
  const { rows } = await pool.query(
    `SELECT ${RECIPE_COLUMNS} FROM recipes ${where.length ? "WHERE " + where.join(" AND ") : ""}
     ORDER BY created_at DESC LIMIT $${values.length}`,
    values
  );
  return rows;
}

/** Gem en opskrift. Findes linket allerede, opdateres den i stedet. */
export async function saveRecipe(body) {
  const r = mapRecipe(body ?? {}, "opskrift");
  const notes = text(body?.notes, "notes", { max: 2000 });
  const tags = Array.isArray(body?.tags)
    ? [...new Set(body.tags.filter((t) => typeof t === "string").map((t) => t.trim().toLowerCase()).filter(Boolean))]
    : [];
  const values = [r.name, r.url, r.source, r.servings, r.ingredients, r.how, notes, tags];
  const { rows } = await pool.query(
    r.url
      ? `INSERT INTO recipes (name, url, source, servings, ingredients, how, notes, tags)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (url) WHERE url IS NOT NULL DO UPDATE SET
           name = EXCLUDED.name, source = COALESCE(EXCLUDED.source, recipes.source),
           servings = COALESCE(EXCLUDED.servings, recipes.servings),
           ingredients = COALESCE(EXCLUDED.ingredients, recipes.ingredients),
           how = COALESCE(EXCLUDED.how, recipes.how), notes = COALESCE(EXCLUDED.notes, recipes.notes),
           tags = CASE WHEN cardinality(EXCLUDED.tags) > 0 THEN EXCLUDED.tags ELSE recipes.tags END
         RETURNING ${RECIPE_COLUMNS}`
      : `INSERT INTO recipes (name, url, source, servings, ingredients, how, notes, tags)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${RECIPE_COLUMNS}`,
    values
  );
  return rows[0];
}

export async function deleteRecipe(id) {
  const { rowCount } = await pool.query("DELETE FROM recipes WHERE id = $1", [id]);
  return rowCount > 0;
}

// REST til siden /madplan.html
const router = Router();

function handle(fn) {
  return async (req, res, next) => {
    try {
      const result = await fn(req, res);
      if (result === null) return res.status(404).json({ error: "Madplanen findes ikke" });
      res.json(result);
    } catch (err) {
      if (err instanceof ValidationError) return res.status(400).json({ error: err.message });
      next(err);
    }
  };
}

const idParam = (req) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) throw new ValidationError("Ugyldigt id");
  return id;
};

router.get("/", handle(() => listMealPlans()));
router.get("/latest", handle(() => getMealPlan()));
router.get("/:id", handle((req) => getMealPlan(idParam(req))));
router.post("/:id/approve", handle((req) => approveMealPlan(idParam(req))));
router.post("/:id/feedback", handle((req) => requestChanges(idParam(req), req.body?.feedback)));

export const recipesRouter = Router();
recipesRouter.get("/", handle((req) => listRecipes({ search: req.query.search, tag: req.query.tag })));
recipesRouter.post("/", handle((req) => saveRecipe(req.body)));
recipesRouter.delete("/:id", handle(async (req) => ((await deleteRecipe(idParam(req))) ? { deleted: true } : null)));

export default router;
