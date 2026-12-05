import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import tasksRouter from "./tasks.js";
import mcpRouter from "./mcp.js";
import { requireApiKey } from "./auth.js";
import { migrate } from "./db.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 3000;

app.set("trust proxy", 1);
app.use(express.json());

app.get("/healthz", (_req, res) => res.json({ ok: true }));
app.use("/api/tasks", requireApiKey, tasksRouter);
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
