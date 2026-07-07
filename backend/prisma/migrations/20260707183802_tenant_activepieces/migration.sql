-- CreateEnum
CREATE TYPE "ApInstanceStatus" AS ENUM ('PENDING', 'RUNNING', 'ERROR', 'STOPPED');

-- CreateTable
CREATE TABLE "TenantActivepieces" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "containerId" TEXT,
    "volumeName" TEXT,
    "hostPort" INTEGER NOT NULL,
    "status" "ApInstanceStatus" NOT NULL DEFAULT 'PENDING',
    "serviceEmail" TEXT,
    "servicePasswordEnc" TEXT,
    "projectId" TEXT,
    "mcpTokenEnc" TEXT,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TenantActivepieces_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TenantActivepieces_tenantId_key" ON "TenantActivepieces"("tenantId");
