import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import tasksRouter from "./tasks.js";
import mcpRouter from "./mcp.js";
import { OffersError, getOffers } from "./offers.js";
import mealPlansRouter, { recipesRouter } from "./mealplans.js";
import fitnessRouter from "./fitness.js";
import { requireApiKey } from "./auth.js";
import { migrate } from "./db.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 3000;

app.set("trust proxy", 1);
app.use(express.json());

app.get("/healthz", (_req, res) => res.json({ ok: true }));
app.use("/api/tasks", requireApiKey, tasksRouter);
app.use("/api/mealplans", requireApiKey, mealPlansRouter);
app.use("/api/recipes", requireApiKey, recipesRouter);
app.use("/api/fitness", requireApiKey, fitnessRouter);
app.get("/api/offers", requireApiKey, async (req, res, next) => {
  try {
    const stores = req.query.stores ? String(req.query.stores).split(",") : undefined;
    const limit = req.query.limit ? Number(req.query.limit) : undefined;
    res.json(await getOffers({ stores, query: req.query.query, valid_on: req.query.valid_on, limit }));
  } catch (err) {
    if (err instanceof OffersError) return res.status(502).json({ error: err.message });
    next(err);
  }
});
app.use("/mcp", mcpRouter);

// Server frontend'en som statiske filer fra samme origin (ingen CORS nødvendig)
app.use(express.static(path.join(__dirname, "../../frontend")));

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: "Intern serverfejl" });
});

if (!process.env.API_KEY) {
  console.warn("ADVARSEL: API_KEY er ikke sat. API og /mcp er åbne (kun ok lokalt).");
}

await migrate();
app.listen(PORT, () => {
  console.log(`TaskFlow kører på http://localhost:${PORT}`);
});
