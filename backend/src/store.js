import { pool } from "./db.js";

// Fælles datalag for REST-API'et og MCP-serveren.

export const COLUMNS =
  "id, title, description, is_completed, due_date, priority, project, tags, source, created_at, updated_at, completed_at";

export const TIME_ZONE = process.env.TASKFLOW_TIMEZONE || "Europe/Copenhagen";

export class ValidationError extends Error {}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function optionalText(value, field, max) {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw new ValidationError(`${field} skal være tekst`);
  const trimmed = value.trim();
  if (max && trimmed.length > max) throw new ValidationError(`${field} må højst være ${max} tegn`);
  return trimmed || null;
}

/**
 * Validerer og normaliserer input. Returnerer kun de felter, der er angivet.
 * Ved oprettelse (partial = false) er titel påkrævet.
 */
export function normalizeInput(body, { partial }) {
  const input = body ?? {};
  const out = {};

  if ("title" in input || !partial) {
    if (typeof input.title !== "string" || input.title.trim() === "") {
      throw new ValidationError(partial ? "Titel må ikke være tom" : "Titel er påkrævet");
    }
    if (input.title.trim().length > 255) throw new ValidationError("Titel må højst være 255 tegn");
    out.title = input.title.trim();
  }
  if ("description" in input) {
    out.description = typeof input.description === "string" ? input.description.trim() || null : null;
  }
  if ("is_completed" in input) {
    if (typeof input.is_completed !== "boolean") {
      throw new ValidationError("is_completed skal være true/false");
    }
    out.is_completed = input.is_completed;
  }
  if ("due_date" in input) {
    const d = input.due_date;
    if (d === null || d === "") {
      out.due_date = null;
    } else if (typeof d !== "string" || !DATE_RE.test(d) || Number.isNaN(Date.parse(d))) {
      throw new ValidationError("due_date skal være en dato på formen ÅÅÅÅ-MM-DD");
    } else {
      out.due_date = d;
    }
  }
  if ("priority" in input) {
    if (![1, 2, 3].includes(input.priority)) {
      throw new ValidationError("priority skal være 1 (høj), 2 (normal) eller 3 (lav)");
    }
    out.priority = input.priority;
  }
  if ("project" in input) out.project = optionalText(input.project, "project", 100);
  if ("source" in input) out.source = optionalText(input.source, "source", 50);
  if ("tags" in input) {
    if (!Array.isArray(input.tags) || input.tags.some((t) => typeof t !== "string")) {
      throw new ValidationError("tags skal være en liste af tekster");
    }
    out.tags = [...new Set(input.tags.map((t) => t.trim().toLowerCase()).filter(Boolean))];
  }
  return out;
}

/**
 * @param {object} filters
 * @param {"open"|"done"|"all"} [filters.status]
 * @param {string} [filters.project]
 * @param {string} [filters.tag]
 * @param {string} [filters.due_before] inklusiv, ÅÅÅÅ-MM-DD
 * @param {string} [filters.search] fritekst i titel og beskrivelse
 * @param {number} [filters.limit]
 */
export async function listTasks(filters = {}) {
  const where = [];
  const values = [];
  const add = (sql, value) => {
    values.push(value);
    where.push(sql.replace("?", `$${values.length}`));
  };

  if (filters.status === "open") where.push("NOT is_completed");
  if (filters.status === "done") where.push("is_completed");
  if (filters.project) add("lower(project) = lower(?)", filters.project);
  if (filters.tag) add("? = ANY(tags)", filters.tag.toLowerCase());
  if (filters.due_before) add("due_date <= ?::date", filters.due_before);
  if (filters.search) {
    values.push(`%${filters.search}%`);
    where.push(`(title ILIKE $${values.length} OR description ILIKE $${values.length})`);
  }

  values.push(Math.min(Math.max(Number(filters.limit) || 500, 1), 500));
  const { rows } = await pool.query(
    `SELECT ${COLUMNS} FROM tasks
     ${where.length ? "WHERE " + where.join(" AND ") : ""}
     ORDER BY is_completed, due_date NULLS LAST, priority, created_at DESC
     LIMIT $${values.length}`,
    values
  );
  return rows;
}

export async function getTask(id) {
  const { rows } = await pool.query(`SELECT ${COLUMNS} FROM tasks WHERE id = $1`, [id]);
  return rows[0] ?? null;
}

export async function createTask(body) {
  const data = normalizeInput(body, { partial: false });
  const fields = Object.keys(data);
  const values = fields.map((f) => data[f]);
  if (data.is_completed) {
    fields.push("completed_at");
    values.push(new Date());
  }
  const { rows } = await pool.query(
    `INSERT INTO tasks (${fields.join(", ")})
     VALUES (${fields.map((_, i) => `$${i + 1}`).join(", ")})
     RETURNING ${COLUMNS}`,
    values
  );
  return rows[0];
}

/** Returnerer den opdaterede opgave, eller null hvis den ikke findes. */
export async function updateTask(id, body) {
  const data = normalizeInput(body, { partial: true });
  const fields = Object.keys(data);
  if (fields.length === 0) throw new ValidationError("Ingen felter at opdatere");

  const values = fields.map((f) => data[f]);
  const sets = fields.map((f, i) => `${f} = $${i + 1}`);
  sets.push("updated_at = NOW()");
  if ("is_completed" in data) {
    sets.push(
      `completed_at = CASE WHEN $${fields.indexOf("is_completed") + 1}
         THEN COALESCE(completed_at, NOW()) ELSE NULL END`
    );
  }
  values.push(id);
  const { rows } = await pool.query(
    `UPDATE tasks SET ${sets.join(", ")} WHERE id = $${values.length} RETURNING ${COLUMNS}`,
    values
  );
  return rows[0] ?? null;
}

/** Returnerer true hvis opgaven blev slettet. */
export async function deleteTask(id) {
  const { rowCount } = await pool.query("DELETE FROM tasks WHERE id = $1", [id]);
  return rowCount > 0;
}

/** Dagens overblik i TASKFLOW_TIMEZONE (standard Europe/Copenhagen). */
export async function dailyOverview({ days = 7 } = {}) {
  const { rows } = await pool.query(
    `WITH today AS (SELECT (NOW() AT TIME ZONE $1)::date AS d)
     SELECT ${COLUMNS},
       CASE
         WHEN is_completed THEN 'completed_today'
         WHEN due_date < (SELECT d FROM today) THEN 'overdue'
         WHEN due_date = (SELECT d FROM today) THEN 'due_today'
         WHEN due_date <= (SELECT d FROM today) + $2::int THEN 'upcoming'
         WHEN priority = 1 THEN 'high_priority_unscheduled'
         ELSE 'other'
       END AS bucket
     FROM tasks
     WHERE NOT is_completed
        OR (completed_at AT TIME ZONE $1)::date = (SELECT d FROM today)
     ORDER BY due_date NULLS LAST, priority, created_at`,
    [TIME_ZONE, days]
  );
  const { rows: [{ today }] } = await pool.query(
    "SELECT to_char((NOW() AT TIME ZONE $1)::date, 'YYYY-MM-DD') AS today",
    [TIME_ZONE]
  );

  const buckets = {
    overdue: [],
    due_today: [],
    upcoming: [],
    high_priority_unscheduled: [],
    completed_today: [],
  };
  let otherOpen = 0;
  for (const { bucket, ...task } of rows) {
    if (bucket === "other") otherOpen++;
    else buckets[bucket].push(task);
  }
  return {
    date: today,
    time_zone: TIME_ZONE,
    ...buckets,
    other_open_count: otherOpen,
    open_count: rows.filter((t) => !t.is_completed).length,
  };
}
