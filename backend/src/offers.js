// Ugens tilbud fra tilbudsaviserne via Tjek (eTilbudsavis' API).
// API'et er ikke officielt dokumenteret til privat brug og kan ændre sig.
// Sæt TJEK_API_KEY, hvis Tjek kræver en nøgle (sendes som X-Api-Key).

const BASE = process.env.TJEK_API_URL || "https://squid-api.tjek.com";
const PAGE_SIZE = 100;
const MAX_RESULTS = 1000;
const CACHE_MS = 6 * 60 * 60 * 1000;

export const DEFAULT_STORES = (process.env.OFFER_STORES || "Netto,Føtex,Bilka")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

export class OffersError extends Error {}

const cache = new Map(); // key -> { at, data }

function cached(key, ttl, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.data;
  const promise = fn().catch((err) => {
    cache.delete(key);
    throw err;
  });
  cache.set(key, { at: Date.now(), data: promise });
  return promise;
}

function location() {
  // Standard: København. Kædernes aviser er landsdækkende, så placeringen betyder sjældent noget.
  return {
    r_lat: process.env.OFFERS_LAT || "55.6761",
    r_lng: process.env.OFFERS_LNG || "12.5683",
    r_radius: process.env.OFFERS_RADIUS_M || "50000",
  };
}

async function tjek(path, params = {}) {
  const url = new URL(path, BASE);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
  }
  const headers = { Accept: "application/json", "Accept-Language": "da-DK" };
  if (process.env.TJEK_API_KEY) headers["X-Api-Key"] = process.env.TJEK_API_KEY;

  let res;
  try {
    res = await fetch(url, { headers, signal: AbortSignal.timeout(20000) });
  } catch (err) {
    throw new OffersError(`Kunne ikke kontakte Tjek (${url.host}): ${err.message}`);
  }
  if (!res.ok) {
    const body = (await res.text().catch(() => "")).slice(0, 300);
    throw new OffersError(`Tjek svarede ${res.status} på ${url.pathname}: ${body}`);
  }
  return res.json();
}

const norm = (s) =>
  String(s)
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/ø/g, "o")
    .replace(/æ/g, "ae")
    .replace(/[^a-z0-9]/g, "");

/** Alle danske kæder hos Tjek: [{ id, name }] (caches et døgn). */
export function listDealers() {
  return cached("dealers", 24 * 60 * 60 * 1000, async () => {
    const all = [];
    for (let offset = 0; offset < 1000; offset += PAGE_SIZE) {
      const page = await tjek("/v2/dealers", { country_id: "DK", limit: PAGE_SIZE, offset });
      all.push(...page.map((d) => ({ id: d.id, name: d.name })));
      if (page.length < PAGE_SIZE) break;
    }
    return all;
  });
}

async function resolveStores(stores) {
  const dealers = await listDealers();
  return stores.map((name) => {
    const wanted = norm(name);
    const dealer =
      dealers.find((d) => norm(d.name) === wanted) ||
      dealers.find((d) => norm(d.name).startsWith(wanted));
    if (!dealer) throw new OffersError(`Kender ikke kæden "${name}" hos Tjek`);
    return dealer;
  });
}

function range(r) {
  if (!r) return null;
  const { from, to } = r;
  if (from == null && to == null) return null;
  return from === to || to == null ? from : `${from}-${to}`;
}

/** Gør et Tjek-tilbud kort og ensartet. */
export function simplifyOffer(o) {
  const q = o.quantity || {};
  const unit = q.unit?.symbol || null;
  const size = q.size || {};
  const pieces = range(q.pieces);
  const price = o.pricing?.price ?? null;

  // Kilopris/literpris, når mængden er angivet entydigt.
  let unit_price = null;
  const si = q.unit?.si;
  if (price != null && si?.factor && size.from && size.from === (size.to ?? size.from)) {
    const amount = size.from * si.factor * (q.pieces?.from || 1);
    if (amount > 0) unit_price = `${(price / amount).toFixed(2)} kr/${si.symbol}`;
  }

  const offer = {
    name: o.heading,
    description: o.description || null,
    price,
    pre_price: o.pricing?.pre_price ?? null,
    amount: [range(size), unit].filter(Boolean).join(" ") || null,
    pieces: pieces && pieces !== 1 ? pieces : null,
    unit_price,
    valid_from: o.run_from?.slice(0, 10) ?? null,
    valid_to: o.run_till?.slice(0, 10) ?? null,
  };
  // Udelad tomme felter, så svaret til Claude bliver kort.
  for (const k of Object.keys(offer)) if (offer[k] == null) delete offer[k];
  return offer;
}

function storeOffers(dealer, query) {
  return cached(`offers:${dealer.id}:${query || ""}`, CACHE_MS, async () => {
    const path = query ? "/v2/offers/search" : "/v2/offers";
    const out = [];
    // Tjek tillader højst 1000 resultater pr. søgning (offset + limit).
    for (let offset = 0; offset + PAGE_SIZE <= MAX_RESULTS; offset += PAGE_SIZE) {
      const page = await tjek(path, {
        dealer_ids: dealer.id,
        query,
        ...location(),
        limit: PAGE_SIZE,
        offset,
      });
      out.push(...page.map((o) => simplifyOffer(o)));
      if (page.length < PAGE_SIZE) break;
    }
    return out;
  });
}

/**
 * Aktuelle tilbud fra de valgte kæder.
 * @param {{ stores?: string[], query?: string, valid_on?: string, limit?: number }} opts
 */
export async function getOffers({ stores, query, valid_on, limit = 300 } = {}) {
  const chosen = stores?.length ? stores : DEFAULT_STORES;
  const dealers = await resolveStores(chosen);
  const day = valid_on || new Date().toISOString().slice(0, 10);

  const result = { valid_on: day, stores: [] };
  for (const dealer of dealers) {
    const offers = (await storeOffers(dealer, query?.trim()))
      .filter((o) => (!o.valid_from || o.valid_from <= day) && (!o.valid_to || o.valid_to >= day))
      .filter((o) => o.price != null);
    result.stores.push({
      store: dealer.name,
      count: offers.length,
      truncated: offers.length > limit,
      offers: offers.slice(0, limit),
    });
  }
  return result;
}
