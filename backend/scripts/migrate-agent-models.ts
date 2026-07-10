/**
 * One-time data migration for the model-routing change (cost governance).
 *
 * Templates now default non-Developer roles to Haiku 4.5 (see agents/templates.ts).
 * This flips EXISTING agents still on the old blanket default (claude-sonnet-5)
 * to claude-haiku-4-5 for every role EXCEPT Developer, which stays on the
 * stronger coding model. Run once per environment:
 *
 *   npx tsx scripts/migrate-agent-models.ts
 *
 * Safe to re-run, but note it is a ONE-TIME migration: if a user later sets a
 * non-Developer agent to sonnet-5 on purpose, re-running would flip it back —
 * so run it once after deploying the templates change, not on a schedule.
 */
import { prisma } from "../src/prisma";

const OLD_DEFAULT = "claude-sonnet-5";
const LIGHT_MODEL = "claude-haiku-4-5";

async function main() {
  const res = await prisma.agent.updateMany({
    where: { model: OLD_DEFAULT, type: { not: "DEVELOPER" } },
    data: { model: LIGHT_MODEL },
  });
  console.log(`Migrated ${res.count} non-Developer agent(s) ${OLD_DEFAULT} → ${LIGHT_MODEL}.`);
}

main()
  .catch((e) => {
    console.error("migration failed:", e.message);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
