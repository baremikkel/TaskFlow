import { Router } from "express";
import {
  ValidationError,
  createTask,
  deleteTask,
  getTask,
  listTasks,
  updateTask,
  dailyOverview,
} from "./store.js";

const router = Router();

function parseId(req, res) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: "Ugyldigt id" });
    return null;
  }
  return id;
}

function handle(fn) {
  return async (req, res, next) => {
    try {
      await fn(req, res);
    } catch (err) {
      if (err instanceof ValidationError) return res.status(400).json({ error: err.message });
      next(err);
    }
  };
}

// READ (alle) – valgfri filtre: ?status=open|done|all&project=&tag=&due_before=&search=
router.get(
  "/",
  handle(async (req, res) => {
    const { status, project, tag, due_before, search, limit } = req.query;
    res.json(await listTasks({ status, project, tag, due_before, search, limit }));
  })
);

// Dagens overblik (skal stå før /:id)
router.get(
  "/overview",
  handle(async (_req, res) => {
    res.json(await dailyOverview());
  })
);

// READ (én)
router.get(
  "/:id",
  handle(async (req, res) => {
    const id = parseId(req, res);
    if (id === null) return;
    const task = await getTask(id);
    if (!task) return res.status(404).json({ error: "Opgave ikke fundet" });
    res.json(task);
  })
);

// CREATE
router.post(
  "/",
  handle(async (req, res) => {
    res.status(201).json(await createTask(req.body));
  })
);

// UPDATE
router.patch(
  "/:id",
  handle(async (req, res) => {
    const id = parseId(req, res);
    if (id === null) return;
    const task = await updateTask(id, req.body);
    if (!task) return res.status(404).json({ error: "Opgave ikke fundet" });
    res.json(task);
  })
);

// DELETE
router.delete(
  "/:id",
  handle(async (req, res) => {
    const id = parseId(req, res);
    if (id === null) return;
    if (!(await deleteTask(id))) return res.status(404).json({ error: "Opgave ikke fundet" });
    res.status(204).end();
  })
);

export default router;
