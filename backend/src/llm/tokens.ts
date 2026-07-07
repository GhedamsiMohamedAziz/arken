import { createHash, randomBytes } from "crypto";

export interface RunTokenContext {
  tenantId: string;
  workspaceId: string;
  agentId: string;
  runId: string;
}

interface TokenEntry extends RunTokenContext {
  expiresAt: number;
}

// hash(token) -> context. In-memory: run tokens do not survive a restart,
// and boot reconciliation fails any RUNNING runs anyway.
const tokens = new Map<string, TokenEntry>();
// runId -> hash, for revocation at run end.
const byRun = new Map<string, string>();

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

/** Mints a short-lived token for one run. Returns { token, hash }. */
export function mintRunToken(
  ctx: RunTokenContext,
  ttlMs: number
): { token: string; hash: string } {
  const token = randomBytes(32).toString("hex");
  const hash = sha256(token);
  tokens.set(hash, { ...ctx, expiresAt: Date.now() + ttlMs });
  byRun.set(ctx.runId, hash);
  return { token, hash };
}

export function resolveRunToken(token: string): RunTokenContext | null {
  const entry = tokens.get(sha256(token));
  if (!entry) return null;
  if (entry.expiresAt < Date.now()) {
    tokens.delete(sha256(token));
    byRun.delete(entry.runId);
    return null;
  }
  const { expiresAt: _expiresAt, ...ctx } = entry;
  return ctx;
}

export function revokeRunToken(runId: string): void {
  const hash = byRun.get(runId);
  if (hash) tokens.delete(hash);
  byRun.delete(runId);
}
