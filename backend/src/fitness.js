import { Router } from "express";
import { pool } from "./db.js";
import { ValidationError } from "./store.js";

// Træning: programmer, logførte sæt (kg og reps) og vægt. Siden er /traening.html.

const TZ = process.env.TASKFLOW_TIMEZONE || "Europe/Copenhagen";
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function str(value, field, max, required = false) {
  if (value === undefined || value === null || value === "") {
    if (required) throw new ValidationError(`${field} er påkrævet`);
    return null;
  }
  if (typeof value !== "string") throw new ValidationError(`${field} skal være tekst`);
  const t = value.trim();
  if (t.length > max) throw new ValidationError(`${field} må højst være ${max} tegn`);
  if (!t && required) throw new ValidationError(`${field} er påkrævet`);
  return t || null;
}

function num(value, field) {
  if (value === undefined || value === null || value === "") return null;
  const n = Number(String(value).replace(",", "."));
  if (!Number.isFinite(n) || n < 0 || n > 10000) throw new ValidationError(`${field} skal være et tal`);
  return n;
}

function today() {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date());
  return parts; // ÅÅÅÅ-MM-DD
}

function weekdayOf(dateStr) {
  const d = new Date(`${dateStr}T12:00:00Z`);
  return new Intl.DateTimeFormat("da-DK", { weekday: "long", timeZone: "UTC" }).format(d);
}

function cleanDays(days) {
  if (!Array.isArray(days) || days.length === 0) throw new ValidationError("days skal være en liste med mindst én dag");
  if (days.length > 14) throw new ValidationError("Højst 14 dage pr. program");
  return days.map((d, i) => {
    const exercises = Array.isArray(d?.exercises) ? d.exercises : [];
    if (exercises.length > 40) throw new ValidationError("Højst 40 øvelser pr. dag");
    return {
      name: str(d?.name, `days[${i}].name`, 100, true),
      exercises: exercises.map((e, j) => ({
        name: str(e?.name, `days[${i}].exercises[${j}].name`, 100, true),
        note: str(e?.note, `days[${i}].exercises[${j}].note`, 200) ?? undefined,
      })),
    };
  });
}

export async function listPrograms() {
  const { rows } = await pool.query("SELECT id, name, days FROM workout_programs ORDER BY id");
  return rows;
}

export async function saveProgram({ id, name, days }) {
  const n = str(name, "name", 100, true);
  const d = cleanDays(days);
  if (id !== undefined && id !== null) {
    const { rows } = await pool.query(
      "UPDATE workout_programs SET name = $1, days = $2, updated_at = NOW() WHERE id = $3 RETURNING id, name, days",
      [n, JSON.stringify(d), id]
    );
    return rows[0] ?? null;
  }
  const { rows } = await pool.query(
    "INSERT INTO workout_programs (name, days) VALUES ($1, $2) RETURNING id, name, days",
    [n, JSON.stringify(d)]
  );
  return rows[0];
}

export async function deleteProgram(id) {
  const { rowCount } = await pool.query("DELETE FROM workout_programs WHERE id = $1", [id]);
  return rowCount > 0;
}

/** Seneste session pr. øvelse (til forududfyldning). */
export async function lastSessions() {
  const { rows } = await pool.query(
    `SELECT DISTINCT ON (lower(exercise)) exercise, logged_on::text AS date, sets
     FROM workout_logs ORDER BY lower(exercise), logged_on DESC, id DESC`
  );
  return rows;
}

export async function history({ exercise, limit = 50 } = {}) {
  const lim = Math.min(Math.max(Number(limit) || 50, 1), 500);
  const params = [lim];
  let where = "";
  if (exercise) {
    params.push(`%${exercise}%`);
    where = "WHERE exercise ILIKE $2";
  }
  const { rows } = await pool.query(
    `SELECT id, logged_on::text AS date, weekday, program, exercise, sets
     FROM workout_logs ${where} ORDER BY logged_on DESC, id DESC LIMIT $1`,
    params
  );
  return rows;
}

export async function logSession({ program, date, entries }) {
  if (!Array.isArray(entries) || entries.length === 0) throw new ValidationError("entries skal indeholde mindst én øvelse");
  const on = date ?? today();
  if (!DATE_RE.test(on)) throw new ValidationError("date skal være ÅÅÅÅ-MM-DD");
  const prog = str(program, "program", 100);
  const saved = [];
  for (const [i, e] of entries.entries()) {
    const exercise = str(e?.exercise, `entries[${i}].exercise`, 100, true);
    const sets = (Array.isArray(e?.sets) ? e.sets : [])
      .slice(0, 12)
      .map((s, k) => [num(s?.[0], `entries[${i}].sets[${k}] kg`), num(s?.[1], `entries[${i}].sets[${k}] reps`)])
      .filter(([kg, reps]) => kg !== null || reps !== null);
    if (sets.length === 0) continue;
    const { rows } = await pool.query(
      `INSERT INTO workout_logs (logged_on, weekday, program, exercise, sets)
       VALUES ($1, $2, $3, $4, $5) RETURNING id, logged_on::text AS date, weekday, program, exercise, sets`,
      [on, weekdayOf(on), prog, exercise, JSON.stringify(sets)]
    );
    saved.push(rows[0]);
  }
  if (saved.length === 0) throw new ValidationError("Ingen sæt var udfyldt");
  return saved;
}

export async function listWeights(limit = 200) {
  const { rows } = await pool.query(
    "SELECT logged_on::text AS date, kg::float AS kg FROM weight_log ORDER BY logged_on DESC LIMIT $1",
    [Math.min(Number(limit) || 200, 1000)]
  );
  return rows;
}

export async function saveWeight({ kg, date }) {
  const v = num(kg, "kg");
  if (v === null || v < 20 || v > 500) throw new ValidationError("kg skal være mellem 20 og 500");
  const on = date ?? today();
  if (!DATE_RE.test(on)) throw new ValidationError("date skal være ÅÅÅÅ-MM-DD");
  const { rows } = await pool.query(
    `INSERT INTO weight_log (logged_on, kg) VALUES ($1, $2)
     ON CONFLICT (logged_on) DO UPDATE SET kg = EXCLUDED.kg
     RETURNING logged_on::text AS date, kg::float AS kg`,
    [on, v]
  );
  return rows[0];
}

// REST til siden /traening.html
const router = Router();

function handle(fn) {
  return async (req, res, next) => {
    try {
      const result = await fn(req);
      if (result === null) return res.status(404).json({ error: "Findes ikke" });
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

router.get("/overview", handle(async () => {
  const [programs, last, weights, recent] = await Promise.all([
    listPrograms(), lastSessions(), listWeights(60), history({ limit: 30 }),
  ]);
  return { programs, last, weights, recent };
}));
router.post("/programs", handle((req) => saveProgram(req.body ?? {})));
router.put("/programs/:id", handle((req) => saveProgram({ ...(req.body ?? {}), id: idParam(req) })));
router.delete("/programs/:id", handle(async (req) => ((await deleteProgram(idParam(req))) ? { deleted: true } : null)));
router.post("/sessions", handle((req) => logSession(req.body ?? {})));
router.post("/weights", handle((req) => saveWeight(req.body ?? {})));

export default router;
