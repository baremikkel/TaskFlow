import pg from "pg";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// DATE-kolonner returneres som "YYYY-MM-DD" i stedet for JS Date (undgår tidszone-skift)
pg.types.setTypeParser(1082, (value) => value);

export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
});

export async function migrate() {
  const sql = await fs.readFile(path.join(__dirname, "../../db/init.sql"), "utf8");
  await pool.query(sql);
}
