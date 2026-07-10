/**
 * GATHER enrich-&-classify (D1): turn a raw intake event into a semantic class
 * + priority so the Office can show *meaning*, not just activity. Deterministic
 * and dependency-free (a rule model); the interface is shaped so an embeddings
 * classifier can drop in later without changing callers.
 */

export type GatherClass =
  | "incident"
  | "deployment"
  | "security"
  | "customer"
  | "commerce"
  | "data"
  | "automation"
  | "routine";

export interface Classification {
  category: GatherClass;
  /** 0–100; higher = more urgent/important. */
  priority: number;
  /** 0–1 rough confidence from how strongly the text matched. */
  confidence: number;
}

interface Rule {
  category: GatherClass;
  base: number; // baseline priority for the class
  keywords: string[];
}

// Order matters only for ties — the highest keyword score wins regardless.
const RULES: Rule[] = [
  {
    category: "security",
    base: 80,
    keywords: ["unauthorized", "forbidden", "breach", "vulnerabilit", "cve", "auth fail", "invalid token", "permission denied", "suspicious", "intrusion", "leak", "exploit", "malware", "2fa", "mfa"],
  },
  {
    category: "incident",
    base: 75,
    keywords: ["error", "failed", "failure", "exception", "crash", "outage", "down", "timeout", "500", "panic", "fatal", "alert", "incident", "degraded", "rollback", "oncall", "pagerduty", "sentry"],
  },
  {
    category: "deployment",
    base: 45,
    keywords: ["deploy", "release", "build", "ci", "pipeline", "merge", "pull request", "commit", "rollout", "version", "artifact", "docker", "workflow run", "github"],
  },
  {
    category: "commerce",
    base: 55,
    keywords: ["order", "payment", "invoice", "checkout", "subscription", "refund", "charge", "stripe", "purchase", "cart", "billing", "revenue", "paid", "transaction"],
  },
  {
    category: "customer",
    base: 50,
    keywords: ["signup", "sign up", "new user", "lead", "ticket", "support", "feedback", "churn", "onboard", "customer", "contact", "survey", "csat", "nps", "complaint"],
  },
  {
    category: "data",
    base: 35,
    keywords: ["sync", "import", "export", "etl", "record", "dataset", "query", "ingest", "warehouse", "backup", "migration", "upsert", "row", "csv"],
  },
  {
    category: "automation",
    base: 30,
    keywords: ["webhook", "trigger", "cron", "schedule", "workflow", "flow", "automation", "dispatch", "job", "task run"],
  },
];

// Urgency modifiers apply on top of the category base.
const URGENT = ["urgent", "critical", "immediately", "asap", "sev1", "sev-1", "p0", "p1", "emergency", "severe"];
const CALM = ["scheduled", "routine", "nightly", "digest", "reminder", "info", "heartbeat", "healthy", "ok", "success"];

const clamp = (n: number) => Math.max(0, Math.min(100, Math.round(n)));

// Whole-word/phrase match so short keywords ("row", "ci", "ok") don't false-hit
// inside longer words ("brown", "specific", "book"). Compiled once.
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const wordRe = (kw: string) => new RegExp(`\\b${escapeRe(kw)}\\b`);
const RULE_RES = RULES.map((r) => ({ ...r, res: r.keywords.map(wordRe) }));
const URGENT_RE = URGENT.map(wordRe);
const CALM_RE = CALM.map(wordRe);

/** Classify one intake event by its text (and optional source/kind hints). */
export function classifyEvent(input: { text: string; source?: string; kind?: string }): Classification {
  const hay = `${input.text ?? ""} ${input.source ?? ""} ${input.kind ?? ""}`.toLowerCase();

  let best: (typeof RULE_RES)[number] | null = null;
  let bestScore = 0;
  for (const rule of RULE_RES) {
    let score = 0;
    for (const re of rule.res) if (re.test(hay)) score++;
    if (score > bestScore) {
      bestScore = score;
      best = rule;
    }
  }

  const category: GatherClass = best?.category ?? "routine";
  let priority = best?.base ?? 15;
  for (const re of URGENT_RE) if (re.test(hay)) priority += 15;
  for (const re of CALM_RE) if (re.test(hay)) priority -= 12;
  // Each additional keyword match nudges priority + confidence up.
  priority += Math.min(bestScore, 3) * 3;

  const confidence = bestScore === 0 ? 0.25 : Math.min(1, 0.4 + bestScore * 0.2);
  return { category, priority: clamp(priority), confidence: Math.round(confidence * 100) / 100 };
}

/** Batch classify. */
export function classifyEvents(
  events: Array<{ id: string; text: string; source?: string; kind?: string }>
): Array<{ id: string } & Classification> {
  return events.map((e) => ({ id: e.id, ...classifyEvent(e) }));
}
