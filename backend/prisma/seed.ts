import { PrismaClient, Role } from "@prisma/client";
import bcrypt from "bcryptjs";
import { AGENT_TEMPLATES } from "../src/agents/templates";

const prisma = new PrismaClient();

const DEMO_EMAIL = "demo@acme.dev";
const DEMO_PASSWORD = "demo-password-123";

async function main() {
  // The 3 agent templates are code-defined (src/agents/templates.ts) and are
  // instantiated into every new workspace at creation time. Validate them here
  // so a broken template fails the seed, not the first workspace creation.
  for (const t of AGENT_TEMPLATES) {
    if (!t.name || !t.model || t.systemPrompt.split("\n").length < 10) {
      throw new Error(`Agent template ${t.type} is incomplete`);
    }
  }
  console.log(`Validated ${AGENT_TEMPLATES.length} agent templates:`);
  for (const t of AGENT_TEMPLATES) {
    console.log(`  - ${t.name} (${t.type}, ${t.model})`);
  }

  const existing = await prisma.tenant.findUnique({ where: { slug: "demo" } });
  if (existing) {
    console.log("Demo tenant already exists — skipping.");
    return;
  }

  const tenant = await prisma.tenant.create({
    data: { name: "Demo Org", slug: "demo" },
  });

  const user = await prisma.user.create({
    data: {
      tenantId: tenant.id,
      email: DEMO_EMAIL,
      passwordHash: await bcrypt.hash(DEMO_PASSWORD, 10),
      role: Role.OWNER,
      name: "Demo Owner",
      notifications: {
        create: [
          {
            tenantId: tenant.id,
            title: "Welcome to Arken 🎉",
            body: "Your demo account is ready. Create a workspace to run your first agent.",
          },
        ],
      },
    },
  });

  console.log(`Seeded demo tenant "${tenant.slug}" (${tenant.id})`);
  console.log(`  login: ${DEMO_EMAIL} / ${DEMO_PASSWORD} (user ${user.id})`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
