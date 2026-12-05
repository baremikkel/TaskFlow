import { Router } from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { requireApiKey, safeEqual } from "./auth.js";
import {
  ValidationError,
  createTask,
  dailyOverview,
  deleteTask,
  getTask,
  listTasks,
  updateTask,
} from "./store.js";
import { DEFAULT_STORES, OffersError, getOffers } from "./offers.js";
import { history, listPrograms, saveProgram } from "./fitness.js";
import { getMealPlan, listMealPlans, listRecipes, saveMealPlan, saveRecipe } from "./mealplans.js";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("Dato på formen ÅÅÅÅ-MM-DD");
const priority = z
  .union([z.literal(1), z.literal(2), z.literal(3)])
  .describe("1 = høj, 2 = normal, 3 = lav");

const editableFields = {
  description: z.string().nullable().optional().describe("Uddybning, links, noter"),
  due_date: date.nullable().optional().describe("Deadline (ÅÅÅÅ-MM-DD), null fjerner den"),
  priority: priority.optional(),
  project: z.string().max(100).nullable().optional().describe("Fx 'Arbejde', 'Hjem', 'Bryllup'"),
  tags: z.array(z.string()).optional().describe("Korte etiketter, fx ['indkøb', 'telefon']"),
  source: z
    .string()
    .max(50)
    .nullable()
    .optional()
    .describe("Hvor opgaven kom fra, fx 'mail', 'kalender', 'chat'"),
};

function ok(data) {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

function fail(message) {
  return { isError: true, content: [{ type: "text", text: message }] };
}

async function run(fn) {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ValidationError || err instanceof OffersError) return fail(err.message);
    console.error(err);
    return fail("Intern fejl i TaskFlow");
  }
}

function buildServer() {
  const server = new McpServer(
    { name: "taskflow", version: "2.0.0" },
    {
      instructions:
        "TaskFlow er brugerens personlige to do-liste. Brug daily_overview til at give et overblik " +
        "over dagen, list_tasks til at finde opgaver, og add_task når brugeren nævner noget, der skal gøres. " +
        "Datoer er ÅÅÅÅ-MM-DD i brugerens tidszone. get_offers giver ugens tilbud fra tilbudsaviserne " +
        "(fx til madplan og indkøbsliste). Madplaner gemmes med save_meal_plan og godkendes af brugeren " +
        "på siden /madplan.html; ved godkendelse bliver indkøbslisten til opgaver i projektet 'Madplan'. " +
        "Brug rigtige opskrifter fra nettet med link, og foretræk brugerens gemte opskrifter (list_recipes).",
    }
  );

  server.registerTool(
    "daily_overview",
    {
      title: "Dagens overblik",
      description:
        "Overblik over i dag: forsinkede opgaver, opgaver med deadline i dag, kommende deadlines " +
        "(næste 'days' dage), vigtige opgaver uden dato og hvad der er klaret i dag.",
      inputSchema: { days: z.number().int().min(1).max(60).optional().describe("Horisont, standard 7") },
      annotations: { readOnlyHint: true },
    },
    ({ days }) => run(async () => ok(await dailyOverview({ days })))
  );

  server.registerTool(
    "list_tasks",
    {
      title: "Find opgaver",
      description: "List opgaver med valgfri filtre. Uden filtre returneres alle åbne opgaver.",
      inputSchema: {
        status: z.enum(["open", "done", "all"]).optional().describe("Standard 'open'"),
        project: z.string().optional(),
        tag: z.string().optional(),
        due_before: date.optional().describe("Kun opgaver med deadline til og med denne dato"),
        search: z.string().optional().describe("Fritekst i titel og beskrivelse"),
        limit: z.number().int().min(1).max(500).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    (args) => run(async () => ok(await listTasks({ status: "open", ...args })))
  );

  server.registerTool(
    "get_task",
    {
      title: "Hent opgave",
      description: "Hent én opgave ud fra id.",
      inputSchema: { id: z.number().int().positive() },
      annotations: { readOnlyHint: true },
    },
    ({ id }) =>
      run(async () => {
        const task = await getTask(id);
        return task ? ok(task) : fail(`Opgave ${id} findes ikke`);
      })
  );

  server.registerTool(
    "add_task",
    {
      title: "Opret opgave",
      description: "Opret en ny opgave på to do-listen.",
      inputSchema: { title: z.string().min(1).max(255), ...editableFields },
    },
    (args) => run(async () => ok(await createTask(args)))
  );

  server.registerTool(
    "update_task",
    {
      title: "Opdater opgave",
      description: "Ret felter på en opgave. Kun de felter, du sender med, ændres.",
      inputSchema: {
        id: z.number().int().positive(),
        title: z.string().min(1).max(255).optional(),
        is_completed: z.boolean().optional(),
        ...editableFields,
      },
      annotations: { idempotentHint: true },
    },
    ({ id, ...fields }) =>
      run(async () => {
        const task = await updateTask(id, fields);
        return task ? ok(task) : fail(`Opgave ${id} findes ikke`);
      })
  );

  server.registerTool(
    "complete_task",
    {
      title: "Markér som færdig",
      description: "Markér en opgave som færdig (eller genåbn den med done=false).",
      inputSchema: { id: z.number().int().positive(), done: z.boolean().optional() },
      annotations: { idempotentHint: true },
    },
    ({ id, done = true }) =>
      run(async () => {
        const task = await updateTask(id, { is_completed: done });
        return task ? ok(task) : fail(`Opgave ${id} findes ikke`);
      })
  );

  server.registerTool(
    "delete_task",
    {
      title: "Slet opgave",
      description: "Slet en opgave permanent. Foretræk complete_task, medmindre brugeren beder om sletning.",
      inputSchema: { id: z.number().int().positive() },
      annotations: { destructiveHint: true, idempotentHint: true },
    },
    ({ id }) =>
      run(async () => ((await deleteTask(id)) ? ok({ deleted: id }) : fail(`Opgave ${id} findes ikke`)))
  );

  server.registerTool(
    "get_offers",
    {
      title: "Ugens tilbud",
      description:
        "Aktuelle tilbud fra tilbudsaviserne (via eTilbudsavis/Tjek) for udvalgte kæder. " +
        "Giver pr. tilbud: butik, navn, beskrivelse, pris, før-pris, mængde, kilo-/literpris og gyldighed. " +
        `Uden stores bruges ${DEFAULT_STORES.join(", ")}. Brug query til at søge efter en bestemt vare.`,
      inputSchema: {
        stores: z.array(z.string()).optional().describe("Kædenavne, fx ['Netto', 'Føtex', 'Bilka']"),
        query: z.string().optional().describe("Søg efter en vare, fx 'hakket oksekød'"),
        valid_on: date.optional().describe("Kun tilbud der gælder denne dato (standard i dag)"),
        limit: z.number().int().min(1).max(1000).optional().describe("Maks. tilbud pr. kæde, standard 300"),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    (args) =>
      run(async () => ({ content: [{ type: "text", text: JSON.stringify(await getOffers(args)) }] }))
  );

  const recipeShape = z.object({
    name: z.string().min(1).max(200),
    url: z.string().url().optional().describe("Link til opskriften på nettet"),
    source: z.string().max(100).optional().describe("Fx 'Valdemarsro', 'Arla', 'DR Mad'"),
    servings: z.string().max(50).optional(),
    ingredients: z.string().max(5000).optional().describe("Ingredienser, én pr. linje"),
    how: z.string().max(5000).optional().describe("Kort fremgangsmåde"),
  });

  server.registerTool(
    "save_meal_plan",
    {
      title: "Gem madplan",
      description:
        "Gem en madplan som udkast, så brugeren kan se og godkende den på /madplan.html. " +
        "Uden id oprettes en ny; med id rettes et udkast (fx efter brugerens feedback). " +
        "Opskrifter skal være rigtige opskrifter fra nettet med url. Indkøbslisten bliver til opgaver, når brugeren godkender.",
      inputSchema: {
        id: z.number().int().positive().optional().describe("Ret denne madplan i stedet for at oprette en ny"),
        week_start: date.describe("Første dag i planen"),
        title: z.string().min(1).max(255),
        budget: z.number().nonnegative().optional(),
        total_estimate: z.number().nonnegative().optional().describe("Anslået samlet pris i kr"),
        summary: z.string().max(5000).optional().describe("Kort overblik og antagelser"),
        days: z
          .array(
            z.object({
              day: z.string().max(40).describe("Fx 'Søndag'"),
              date: date.optional(),
              breakfast: z.string().max(300).optional(),
              lunch: z.string().max(300).optional(),
              dinner: z.string().max(300).optional(),
            })
          )
          .optional(),
        recipes: z.array(recipeShape).optional(),
        shopping: z
          .array(
            z.object({
              store: z.string().max(50).describe("Fx 'Netto'"),
              name: z.string().min(1).max(200),
              quantity: z.string().max(60).optional(),
              price: z.number().nonnegative().optional().describe("Pris i kr"),
              on_offer: z.boolean().optional().describe("Fra tilbudsavisen"),
              note: z.string().max(200).optional(),
            })
          )
          .optional(),
      },
    },
    ({ id, ...plan }) =>
      run(async () => {
        const saved = await saveMealPlan(plan, id);
        return saved ? ok({ id: saved.id, status: saved.status, page: "/madplan.html" }) : fail(`Madplan ${id} findes ikke`);
      })
  );

  server.registerTool(
    "get_meal_plan",
    {
      title: "Hent madplan",
      description:
        "Hent en madplan (uden id: den nyeste) med status ('draft', 'changes_requested', 'approved') og brugerens feedback.",
      inputSchema: { id: z.number().int().positive().optional() },
      annotations: { readOnlyHint: true },
    },
    ({ id }) =>
      run(async () => {
        const plan = await getMealPlan(id);
        return plan ? ok(plan) : fail(id ? `Madplan ${id} findes ikke` : "Der er ingen madplaner endnu");
      })
  );

  server.registerTool(
    "list_meal_plans",
    {
      title: "Tidligere madplaner",
      description: "List madplaner, nyeste først (id, uge, titel, status, pris). Brug til at undgå gentagelser.",
      inputSchema: { limit: z.number().int().min(1).max(100).optional() },
      annotations: { readOnlyHint: true },
    },
    ({ limit }) => run(async () => ok(await listMealPlans({ limit })))
  );

  server.registerTool(
    "list_workout_programs",
    {
      title: "Træningsprogrammer",
      description: "Brugerens træningsprogrammer (dage og øvelser). Programmerne ses og logges på /traening.html.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    () => run(async () => ok(await listPrograms()))
  );

  server.registerTool(
    "save_workout_program",
    {
      title: "Gem træningsprogram",
      description: "Opret et træningsprogram, eller ret et eksisterende med id. Dage har øvelser med navn og evt. note (fx '3×8–10').",
      inputSchema: {
        id: z.number().int().positive().optional().describe("Ret dette program i stedet for at oprette et nyt"),
        name: z.string().max(100),
        days: z.array(z.object({
          name: z.string().max(100),
          exercises: z.array(z.object({ name: z.string().max(100), note: z.string().max(200).optional() })),
        })).min(1),
      },
    },
    (args) => run(async () => {
      const saved = await saveProgram(args);
      return saved ? ok({ ...saved, page: "/traening.html" }) : fail(`Program ${args.id} findes ikke`);
    })
  );

  server.registerTool(
    "get_workout_history",
    {
      title: "Træningshistorik",
      description: "Brugerens loggede sæt (kg x reps), nyeste først. Filtrér på øvelse. Brug til at følge fremgang.",
      inputSchema: { exercise: z.string().optional(), limit: z.number().int().min(1).max(500).optional() },
      annotations: { readOnlyHint: true },
    },
    (args) => run(async () => ok(await history(args)))
  );

  server.registerTool(
    "list_recipes",
    {
      title: "Gemte opskrifter",
      description: "Brugerens gemte favoritopskrifter. Brug dem gerne i madplanen, når tilbuddene passer.",
      inputSchema: {
        search: z.string().optional().describe("Fritekst i navn, ingredienser og noter"),
        tag: z.string().optional(),
        limit: z.number().int().min(1).max(500).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    (args) => run(async () => ok(await listRecipes(args)))
  );

  server.registerTool(
    "save_recipe",
    {
      title: "Gem opskrift",
      description: "Gem en opskrift som favorit (findes linket allerede, opdateres den).",
      inputSchema: {
        ...recipeShape.shape,
        notes: z.string().max(2000).optional().describe("Brugerens egne noter"),
        tags: z.array(z.string()).optional().describe("Fx ['kylling', 'hverdag']"),
      },
    },
    (args) => run(async () => ok(await saveRecipe(args)))
  );

  return server;
}

// Stateless Streamable HTTP: ny server + transport pr. request.
async function handleMcp(req, res) {
  const server = buildServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on("close", () => {
    transport.close();
    server.close();
  });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    console.error(err);
    if (!res.headersSent) {
      res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Intern fejl" }, id: null });
    }
  }
}

function methodNotAllowed(_req, res) {
  res.status(405).set("Allow", "POST").json({
    jsonrpc: "2.0",
    error: { code: -32000, message: "Method not allowed" },
    id: null,
  });
}

const router = Router();

// 1) /mcp med API-nøgle i header (Claude Code, Claude Desktop, connectors med request headers)
router.post("/", requireApiKey, handleMcp);
router.get("/", methodNotAllowed);
router.delete("/", methodNotAllowed);

// 2) /mcp/<MCP_URL_SECRET> uden header, til claude.ai custom connectors uden header-understøttelse.
//    URL'en er selve nøglen: hold den hemmelig.
//    Render's generateValue giver base64, som kan indeholde "/", så resten af stien er hemmeligheden.
function requireUrlSecret(req, res, next) {
  const secret = process.env.MCP_URL_SECRET;
  const provided = [].concat(req.params.secret ?? []).join("/");
  if (secret && secret.length >= 24 && safeEqual(provided, secret)) return next();
  res.status(404).json({ error: "Ikke fundet" });
}
router.post("/*secret", requireUrlSecret, handleMcp);
router.get("/*secret", requireUrlSecret, methodNotAllowed);
router.delete("/*secret", requireUrlSecret, methodNotAllowed);

export default router;
