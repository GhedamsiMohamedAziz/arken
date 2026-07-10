import { createHmac, timingSafeEqual } from "crypto";
import { HookProvider } from "@prisma/client";

/**
 * Native webhook authenticity + typed event parsing for the public hook ingress.
 *
 * Each provider signs its deliveries differently; we verify against the hook's
 * shared `secret` using that provider's native scheme, then distill the (often
 * huge) payload into a compact, agent-facing summary. When a hook has no secret
 * we skip verification so unsigned generic hooks keep working (opt-in security).
 */

const SLACK_MAX_SKEW_S = 300; // reject deliveries older than 5 minutes (replay guard)

type Headers = Record<string, string | string[] | undefined>;

function header(headers: Headers, name: string): string {
  const v = headers[name.toLowerCase()];
  return Array.isArray(v) ? (v[0] ?? "") : (v ?? "");
}

/** Constant-time compare of two ASCII signatures; false on any length mismatch. */
function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

function hmacHex(secret: string, data: string | Buffer): string {
  return createHmac("sha256", secret).update(data).digest("hex");
}

export interface VerifyResult {
  ok: boolean;
  reason?: string;
}

/**
 * Verifies the delivery against the hook's secret. Returns ok:true when no
 * secret is configured. `now` is injectable for deterministic tests.
 */
export function verifyWebhookSignature(
  provider: HookProvider,
  secret: string | null,
  rawBody: Buffer,
  headers: Headers,
  now: number = Date.now(),
): VerifyResult {
  if (!secret) return { ok: true }; // no secret configured → verification disabled

  switch (provider) {
    case HookProvider.GITHUB: {
      // GitHub: X-Hub-Signature-256: sha256=<hex(hmac(body))>
      const sig = header(headers, "x-hub-signature-256");
      if (!sig.startsWith("sha256=")) return { ok: false, reason: "missing X-Hub-Signature-256" };
      const expected = `sha256=${hmacHex(secret, rawBody)}`;
      return safeEqual(sig, expected) ? { ok: true } : { ok: false, reason: "signature mismatch" };
    }
    case HookProvider.SLACK: {
      // Slack: X-Slack-Signature: v0=<hex(hmac("v0:{ts}:{body}"))> with a fresh ts.
      const sig = header(headers, "x-slack-signature");
      const ts = header(headers, "x-slack-request-timestamp");
      if (!sig.startsWith("v0=") || !ts) return { ok: false, reason: "missing Slack signature headers" };
      const skew = Math.abs(now / 1000 - Number(ts));
      if (!Number.isFinite(skew) || skew > SLACK_MAX_SKEW_S) return { ok: false, reason: "stale timestamp" };
      const expected = `v0=${hmacHex(secret, `v0:${ts}:${rawBody.toString("utf8")}`)}`;
      return safeEqual(sig, expected) ? { ok: true } : { ok: false, reason: "signature mismatch" };
    }
    default: {
      // GENERIC / GMAIL / ACTIVEPIECES: X-Hook-Signature: [sha256=]<hex(hmac(body))>
      const raw = header(headers, "x-hook-signature");
      if (!raw) return { ok: false, reason: "missing X-Hook-Signature" };
      const provided = raw.startsWith("sha256=") ? raw : `sha256=${raw}`;
      const expected = `sha256=${hmacHex(secret, rawBody)}`;
      return safeEqual(provided, expected) ? { ok: true } : { ok: false, reason: "signature mismatch" };
    }
  }
}

/**
 * Slack registers an Events API URL by POSTing `{type:"url_verification",
 * challenge}` once; we must echo the challenge. Returns it, or null otherwise.
 */
export function slackUrlChallenge(provider: HookProvider, body: unknown): string | null {
  if (provider !== HookProvider.SLACK) return null;
  if (body && typeof body === "object") {
    const b = body as Record<string, unknown>;
    if (b.type === "url_verification" && typeof b.challenge === "string") return b.challenge;
  }
  return null;
}

export interface WebhookEvent {
  /** Short label appended to the trigger source, e.g. "issues.labeled". */
  eventLabel: string | null;
  /** Compact summary that becomes the agent input ({{payload}}). */
  summary: unknown;
}

function asObject(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

/**
 * Turns a provider payload into a small, meaningful summary. For GitHub/Slack
 * this pulls just the fields an agent needs (title, body, url, actor…) instead
 * of the raw hundred-field delivery. Unknown providers pass the body through.
 */
export function summarizeWebhookEvent(
  provider: HookProvider,
  headers: Headers,
  body: unknown,
): WebhookEvent {
  const b = asObject(body);

  switch (provider) {
    case HookProvider.GITHUB: {
      const event = header(headers, "x-github-event") || "event";
      const action = str(b.action);
      const target = asObject(b.issue ?? b.pull_request);
      const hasTarget = Object.keys(target).length > 0;
      const summary: Record<string, unknown> = {
        event,
        action,
        repository: asObject(b.repository).full_name,
        sender: asObject(b.sender).login,
      };
      if (hasTarget) {
        summary.number = target.number;
        summary.title = target.title;
        summary.url = target.html_url;
        summary.body = typeof target.body === "string" ? target.body.slice(0, 4000) : undefined;
        summary.labels = Array.isArray(target.labels)
          ? target.labels.map((l) => (typeof l === "object" && l ? (l as Record<string, unknown>).name : l))
          : undefined;
      }
      return { eventLabel: action ? `${event}.${action}` : event, summary };
    }
    case HookProvider.SLACK: {
      const ev = asObject(b.event);
      if (Object.keys(ev).length > 0) {
        return {
          eventLabel: str(ev.type) ?? "event",
          summary: { type: ev.type, text: ev.text, user: ev.user, channel: ev.channel, ts: ev.ts },
        };
      }
      return { eventLabel: str(b.type) ?? null, summary: b };
    }
    default:
      return { eventLabel: null, summary: body };
  }
}
