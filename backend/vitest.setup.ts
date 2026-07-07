/**
 * Vitest bootstrap. Two jobs:
 *
 * 1. Load backend/.env with the exact same minimal loader as src/config.ts so
 *    local runs see the real DATABASE_URL before any test file evaluates its
 *    `describe.skipIf(...)` guards.
 *
 * 2. In environments without a database (CI unit job), src/config.ts would
 *    `process.exit(1)` on import because DATABASE_URL is required. Provide a
 *    placeholder so pure unit tests (e.g. billing/plans) can import
 *    config-dependent modules, and set VITEST_NO_DB so DB-backed suites skip
 *    (they check `!process.env.DATABASE_URL || VITEST_NO_DB`).
 */
import { existsSync, readFileSync } from "fs";
import { join } from "path";

const envPath = join(__dirname, ".env");
if (existsSync(envPath)) {
  for (const line of readFileSync(envPath, "utf8").split("\n")) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (match && process.env[match[1]] === undefined) {
      process.env[match[1]] = match[2].replace(/^["']|["']$/g, "");
    }
  }
}

if (!process.env.DATABASE_URL) {
  process.env.VITEST_NO_DB = "1";
  process.env.DATABASE_URL = "postgresql://vitest:vitest@localhost:5432/vitest_placeholder";
}
