/**
 * One-shot importer for the Activepieces catalog.
 *
 *   ACTIVEPIECES_API_KEY=<key> npm run import:ap          # cloud/community API
 *   ACTIVEPIECES_URL=http://localhost:8091 npm run import:ap   # self-hosted
 *
 * Fetches AP flow templates, normalizes them into Arken's native flow
 * definitions (import.ts), and upserts them into MarketplaceTemplate. Runtime
 * execution never calls Activepieces afterward — the catalog is Arken's.
 */
import { PrismaClient } from "@prisma/client";
import { importActivepieces, seedStarterCatalog } from "../src/marketplace/import";

const prisma = new PrismaClient();

async function main(): Promise<void> {
  const apiKey = process.env.ACTIVEPIECES_API_KEY;
  const baseUrl = process.env.ACTIVEPIECES_URL; // e.g. http://localhost:8091

  if (!apiKey && !baseUrl) {
    console.error(
      "Provide a source:\n" +
        "  ACTIVEPIECES_API_KEY=<key>          (cloud/community API)\n" +
        "  ACTIVEPIECES_URL=http://localhost:8091   (self-hosted instance)",
    );
    process.exit(1);
  }

  // Keep the bundled starter templates alongside the imported ones.
  await seedStarterCatalog();

  console.log(`Importing Activepieces catalog from ${baseUrl ?? "the cloud API"}…`);
  const count = await importActivepieces({ apiKey, baseUrl });
  const total = await prisma.marketplaceTemplate.count();
  console.log(`Imported ${count} templates. Catalog now holds ${total}.`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
