/**
 * Integration tests for the governance/security services shipped this cycle:
 * org (rename + counts), SSO config (upsert/lookup/authorize gating), and the
 * audit log (record, cursor pagination, CSV export). Requires Postgres
 * (DATABASE_URL) — skipped automatically without a DB — and runs against a
 * throwaway tenant that is fully cleaned up afterward.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "@prisma/client";
import { prisma } from "../prisma";
import { getOrg, updateOrg } from "./org.service";
import { buildSsoAuthorization, getSso, lookupSsoByEmail, upsertSso } from "./sso.service";
import { exportAuditCsv, listAudit, recordAudit } from "./audit.service";

const noDb = !process.env.DATABASE_URL || process.env.VITEST_NO_DB === "1";

describe.skipIf(noDb)("services/governance (org, sso, audit) — DB", () => {
  let tenantId: string;
  let userId: string;
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  beforeAll(async () => {
    const tenant = await prisma.tenant.create({
      data: { name: "vitest gov (throwaway)", slug: `vitest-gov-${suffix}` },
    });
    tenantId = tenant.id;
    const user = await prisma.user.create({
      data: {
        tenantId,
        email: `gov-${suffix}@example.com`,
        passwordHash: "x",
        role: Role.OWNER,
        name: "Vitest Owner",
      },
    });
    userId = user.id;
    await prisma.workspace.create({
      data: { tenantId, userId, name: `ws-${suffix}`, volumeName: `vol-${suffix}` },
    });
  });

  afterAll(async () => {
    if (!tenantId) return;
    await prisma.auditLog.deleteMany({ where: { tenantId } });
    await prisma.ssoConnection.deleteMany({ where: { tenantId } });
    await prisma.workspace.deleteMany({ where: { tenantId } });
    await prisma.user.deleteMany({ where: { tenantId } });
    await prisma.tenant.delete({ where: { id: tenantId } });
    await prisma.$disconnect();
  });

  describe("org", () => {
    it("getOrg returns tenant info + member/workspace counts", async () => {
      const org = await getOrg(tenantId);
      expect(org.name).toBe("vitest gov (throwaway)");
      expect(org.plan).toBe("FREE");
      expect(org.memberCount).toBe(1);
      expect(org.workspaceCount).toBe(1);
    });

    it("updateOrg renames the tenant", async () => {
      const org = await updateOrg(tenantId, { name: "Renamed Org" });
      expect(org.name).toBe("Renamed Org");
      expect((await getOrg(tenantId)).name).toBe("Renamed Org");
    });
  });

  describe("sso", () => {
    it("defaults to disabled with no connection", async () => {
      const sso = await getSso(tenantId);
      expect(sso.enabled).toBe(false);
      expect(sso.domain).toBeNull();
    });

    it("upsert normalizes the domain; lookup finds only enabled domains", async () => {
      await upsertSso(tenantId, { domain: "ACME.com", connectionId: "conn_1", enabled: true });
      const sso = await getSso(tenantId);
      expect(sso.domain).toBe("acme.com"); // lower-cased
      expect(sso.connectionId).toBe("conn_1");
      expect(sso.enabled).toBe(true);
      expect(await lookupSsoByEmail("jo@acme.com")).toEqual({ sso: true, domain: "acme.com" });
      expect(await lookupSsoByEmail("jo@other.com")).toEqual({ sso: false, domain: "other.com" });
    });

    it("authorize is gated: no WorkOS creds → not configured; unknown domain → not enabled", async () => {
      const configured = await buildSsoAuthorization("acme.com");
      expect(configured.ok).toBe(false);
      expect(configured.reason).toContain("not configured"); // WORKOS_* absent in tests

      const unknown = await buildSsoAuthorization("nope.com");
      expect(unknown.ok).toBe(false);
      expect(unknown.reason).toContain("not enabled");
    });
  });

  describe("audit", () => {
    it("records entries with a denormalized actor email and paginates", async () => {
      await recordAudit({ tenantId, actorUserId: userId, action: "org.renamed", targetLabel: "X", metadata: { to: "X" } });
      await recordAudit({ tenantId, actorUserId: userId, action: "workspace.created", targetLabel: "ws" });

      const all = await listAudit(tenantId, { limit: 10 });
      expect(all.entries.map((e) => e.action).sort()).toEqual(["org.renamed", "workspace.created"]);
      expect(all.entries[0].actorEmail).toContain("gov-");

      const page1 = await listAudit(tenantId, { limit: 1 });
      expect(page1.entries).toHaveLength(1);
      expect(page1.nextCursor).not.toBeNull();
      const page2 = await listAudit(tenantId, { cursor: page1.nextCursor!, limit: 1 });
      expect(page2.entries).toHaveLength(1);
      expect(page2.entries[0].id).not.toBe(page1.entries[0].id);
    });

    it("exports CSV with a header row and RFC-4180-escaped metadata", async () => {
      const csv = await exportAuditCsv(tenantId);
      const lines = csv.split("\r\n");
      expect(lines[0]).toBe("timestamp,actor,action,targetType,targetLabel,metadata");
      expect(csv).toContain('"{""to"":""X""}"'); // metadata JSON quoted + inner quotes doubled
    });
  });
});
