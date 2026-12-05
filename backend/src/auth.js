import { timingSafeEqual } from "node:crypto";

export function safeEqual(a, b) {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/**
 * Kræver API_KEY som "Authorization: Bearer <nøgle>" eller "X-API-Key: <nøgle>".
 * Er API_KEY ikke sat (lokal udvikling), er alt åbent.
 */
export function requireApiKey(req, res, next) {
  const expected = process.env.API_KEY;
  if (!expected) return next();

  const header = req.get("authorization") ?? "";
  const bearer = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : null;
  const provided = bearer ?? req.get("x-api-key");
  if (provided && safeEqual(provided, expected)) return next();

  res.set("WWW-Authenticate", 'Bearer realm="taskflow"');
  res.status(401).json({ error: "Manglende eller forkert API-nøgle" });
}
