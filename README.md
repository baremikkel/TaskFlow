# TaskFlow

En simpel to-do-app, der dækker CRUD (Create, Read, Update, Delete) hele vejen fra UI til database.
Den har også en MCP-server, så Claude kan læse og skrive opgaverne direkte og give et dagligt overblik.

| Lag      | Teknologi                          | Placering        |
|----------|------------------------------------|------------------|
| Frontend | HTML, CSS, vanilla JavaScript      | `frontend/`      |
| Backend  | Node.js + Express (REST API)       | `backend/`       |
| Database | PostgreSQL 16 (via Docker Compose) | `db/init.sql`    |
| MCP      | `@modelcontextprotocol/sdk` (Streamable HTTP) | `backend/src/mcp.js` |

## Kom i gang

Kræver Node.js 22.9+ og Docker.

```bash
# 1. Start databasen
docker compose up -d

# 2. Start backend'en
cd backend
cp .env.example .env   # hvis .env ikke findes
npm install
npm run dev            # eller: npm start
```

Åbn <http://localhost:3000>. Express serverer både API'et og frontend'en.
Backend'en kører `db/init.sql` ved hver opstart, så en eksisterende database automatisk får de nye kolonner.

## Database

| Kolonne        | Type          | Bemærkning                                   |
|----------------|---------------|----------------------------------------------|
| `id`           | `SERIAL`      | Primærnøgle                                  |
| `title`        | `VARCHAR(255)`| Påkrævet                                     |
| `description`  | `TEXT`        |                                              |
| `is_completed` | `BOOLEAN`     |                                              |
| `due_date`     | `DATE`        | Deadline                                     |
| `priority`     | `SMALLINT`    | 1 = høj, 2 = normal (standard), 3 = lav      |
| `project`      | `VARCHAR(100)`| Fx "Arbejde", "Hjem"                         |
| `tags`         | `TEXT[]`      | Gemmes med små bogstaver                     |
| `source`       | `VARCHAR(50)` | Hvor opgaven kom fra, fx "mail" eller "chat" |
| `created_at`, `updated_at`, `completed_at` | `TIMESTAMPTZ` | `completed_at` sættes automatisk |

## REST API

| Metode   | Endpoint          | Beskrivelse                     | Body (JSON)                                   |
|----------|-------------------|---------------------------------|-----------------------------------------------|
| `GET`    | `/api/tasks`      | Hent opgaver. Filtre: `?status=open\|done\|all&project=&tag=&due_before=&search=` | –  |
| `GET`    | `/api/tasks/overview` | Dagens overblik (forsinket, i dag, kommende, vigtige uden dato) | – |
| `GET`    | `/api/tasks/:id`  | Hent én opgave                  | –                                             |
| `POST`   | `/api/tasks`      | Opret opgave → `201`            | `{ "title", "description"?, "due_date"?, "priority"?, "project"?, "tags"?, "source"? }` |
| `PATCH`  | `/api/tasks/:id`  | Opdater felter                  | Samme felter + `"is_completed"`, alle valgfri |
| `DELETE` | `/api/tasks/:id`  | Slet opgave → `204`             | –                                             |

Fejl returneres som `{ "error": "..." }` med `400` (ugyldigt input), `401` (manglende API-nøgle), `404` (findes ikke) eller `500`.

Er `API_KEY` sat, kræver `/api` og `/mcp` headeren `Authorization: Bearer <API_KEY>` (eller `X-API-Key`). Frontend'en spørger efter nøglen én gang og gemmer den i browseren.

### Eksempler med curl

```bash
curl -X POST localhost:3000/api/tasks -H 'Content-Type: application/json' \
     -d '{"title":"Køb mælk","due_date":"2026-12-24","priority":1,"tags":["indkøb"]}'
curl localhost:3000/api/tasks
curl -X PATCH localhost:3000/api/tasks/1 -H 'Content-Type: application/json' \
     -d '{"is_completed":true}'
curl -X DELETE localhost:3000/api/tasks/1
```

## Sådan hænger det sammen

1. Brugeren klikker i UI'et → `frontend/app.js` sender en `fetch`-request til `/api/tasks`.
2. Express-routeren i `backend/src/tasks.js` validerer input og kører en parametriseret SQL-query via `pg`.
3. PostgreSQL returnerer rækken, API'et sender den tilbage som JSON, og frontend'en gen-renderer listen.

## MCP-server (Claude)

`backend/src/mcp.js` giver Claude disse værktøjer:

| Værktøj          | Hvad det gør                                                  |
|------------------|---------------------------------------------------------------|
| `daily_overview` | Forsinkede opgaver, deadline i dag, kommende, vigtige uden dato, klaret i dag |
| `list_tasks`     | Find opgaver (status, projekt, tag, deadline, fritekst)       |
| `get_task`       | Hent én opgave                                                |
| `add_task`       | Opret opgave                                                  |
| `update_task`    | Ret felter                                                    |
| `complete_task`  | Markér som færdig eller genåbn                                |
| `delete_task`    | Slet permanent                                                |
| `get_offers`     | Ugens tilbud fra tilbudsaviserne (Netto, Føtex, Bilka m.fl.) til madplan og indkøbsliste |
| `save_meal_plan` | Gem et madplan-udkast (eller ret et efter feedback) til godkendelse på `/madplan.html` |
| `get_meal_plan`, `list_meal_plans` | Hent en madplan med status og feedback, eller tidligere planer |
| `list_recipes`, `save_recipe` | Gemte favoritopskrifter (med link til kilden) |

Serveren er stateless Streamable HTTP og findes to steder:

- `POST /mcp` med `Authorization: Bearer <API_KEY>`. Til Claude Code og andre klienter, der kan sende headers:
  `claude mcp add --transport http taskflow https://<din-app>/mcp --header "Authorization: Bearer <API_KEY>"`
- `POST /mcp/<MCP_URL_SECRET>` uden header. Til claude.ai, hvor en custom connector ellers kun kan være uden login eller bruge OAuth.
  URL'en er selve nøglen, så del den ikke. Lad `MCP_URL_SECRET` være tom for at slå den fra.

## Tilbudsaviser (`get_offers`)

`backend/src/offers.js` henter aktuelle tilbud fra Tjek (eTilbudsavis' API) og gør dem korte:
navn, beskrivelse, pris, før-pris, mængde, kilo-/literpris og gyldighed. Kædenavne slås op hos Tjek
og svarene caches i 6 timer. Det samme findes som `GET /api/offers?stores=Netto,Føtex&query=kylling`.

| Variabel          | Standard              | Bemærkning                                         |
|-------------------|-----------------------|----------------------------------------------------|
| `OFFER_STORES`    | `Netto,Føtex,Bilka`   | Kæder når `stores` ikke angives                     |
| `TJEK_API_KEY`    | –                     | Sendes som `X-Api-Key`, hvis Tjek kræver en nøgle   |
| `OFFERS_LAT`/`OFFERS_LNG`/`OFFERS_RADIUS_M` | København, 50 km | Placering for tilbuddene |

Tjeks API er ikke officielt dokumenteret til privat brug og kan ændre sig.

## Madplan (`/madplan.html`)

Claude laver ugens madplan ud fra tilbuddene og gemmer den som udkast med `save_meal_plan`.
På siden *Madplan* ser du ugeplan, opskrifter (links til rigtige opskrifter på nettet) og indkøbsliste pr. butik.

- **Godkend** sætter planen til godkendt og lægger hver vare ind som en opgave i projektet *Madplan*
  (tags `indkøb` og butikken, deadline = planens første dag).
- **Bed om ændringer** gemmer din feedback, som Claude læser med `get_meal_plan` og retter planen efter.
- **Gem opskrift** gemmer en opskrift som favorit, så Claude kan bruge den igen (`list_recipes`).

REST: `GET /api/mealplans`, `GET /api/mealplans/latest`, `GET /api/mealplans/:id`,
`POST /api/mealplans/:id/approve`, `POST /api/mealplans/:id/feedback`, `GET|POST /api/recipes`, `DELETE /api/recipes/:id`.

## Deploy (Render + Neon, gratis)

1. **Database:** Opret et projekt på [neon.tech](https://neon.tech) (region Frankfurt) og kopiér connection string (`postgres://...?sslmode=require`).
2. **App:** På [render.com](https://render.com) vælg *New → Blueprint* og peg på dette repo. `render.yaml` opretter web-servicen.
   Indsæt Neon-strengen som `DATABASE_URL`. `API_KEY` og `MCP_URL_SECRET` genereres automatisk (se dem under *Environment*).
3. **Claude:** I claude.ai under *Settings → Connectors → Add custom connector* indsæt `https://<din-app>.onrender.com/mcp/<MCP_URL_SECRET>`.

Render's gratis plan sover efter ca. 15 minutters inaktivitet, så første kald derefter tager op til et minut.
