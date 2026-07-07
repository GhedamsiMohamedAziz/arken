import { readFileSync } from "fs";
import { join } from "path";

/**
 * Native app connectors baked into Arken. This is a STATIC catalog extracted
 * from the Activepieces piece registry (720+ apps) — there is NO runtime
 * dependency on Activepieces. We simply serve the JSON that ships in the repo.
 * Each connector is presented like the existing GitHub/Slack MCP servers.
 */
export type ConnectorAuthType =
  | "OAUTH2"
  | "SECRET_TEXT"
  | "CUSTOM_AUTH"
  | "BASIC_AUTH"
  | "NONE";

export interface ConnectorOAuth {
  authUrl: string;
  tokenUrl: string;
  scopes: string[];
}

export interface Connector {
  name: string;
  pieceName: string;
  displayName: string;
  logoUrl: string;
  description: string;
  categories: string[];
  authType: ConnectorAuthType;
  authOptions: string[];
  oauth: ConnectorOAuth | null;
  actionCount: number;
  triggerCount: number;
  version: string;
}

export interface ListConnectorsParams {
  q?: string;
  category?: string;
  authType?: ConnectorAuthType;
  limit?: number;
  offset?: number;
}

export interface ListConnectorsResult {
  items: Connector[];
  total: number;
}

/* ---------- Module-init load (once) ---------- */

// Read + parse the baked catalog a single time at module load. __dirname is
// available because the backend is a CommonJS package, and the JSON lives next
// to this file so it resolves the same in dev (tsx) and after a build.
const CATALOG: readonly Connector[] = (() => {
  const raw = readFileSync(join(__dirname, "catalog.json"), "utf-8");
  const parsed = JSON.parse(raw) as Connector[];
  return Object.freeze(parsed);
})();

// Distinct categories, sorted — computed once.
const CATEGORIES: readonly string[] = Object.freeze(
  Array.from(new Set(CATALOG.flatMap((c) => c.categories))).sort()
);

// Fast lookup by name for get().
const BY_NAME = new Map(CATALOG.map((c) => [c.name, c] as const));

const MAX_LIMIT = 120;

/**
 * Filtered + paginated list. `q` matches displayName/name/description
 * (case-insensitive), `category` and `authType` are exact matches. Returns the
 * page plus the total count of matches (before pagination).
 */
export function list(params: ListConnectorsParams = {}): ListConnectorsResult {
  const q = params.q?.trim().toLowerCase();
  const category = params.category?.trim();
  const authType = params.authType;
  const limit = Math.min(Math.max(params.limit ?? 60, 1), MAX_LIMIT);
  const offset = Math.max(params.offset ?? 0, 0);

  const filtered = CATALOG.filter((c) => {
    if (authType && c.authType !== authType) return false;
    if (category && !c.categories.includes(category)) return false;
    if (q) {
      const haystack = `${c.displayName} ${c.name} ${c.description}`.toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });

  return {
    items: filtered.slice(offset, offset + limit),
    total: filtered.length,
  };
}

/** Distinct connector categories, sorted alphabetically. */
export function categories(): string[] {
  return [...CATEGORIES];
}

/** A single connector by its `name`, or null when unknown. */
export function get(name: string): Connector | null {
  return BY_NAME.get(name) ?? null;
}

/** Total number of connectors in the catalog. */
export function count(): number {
  return CATALOG.length;
}
