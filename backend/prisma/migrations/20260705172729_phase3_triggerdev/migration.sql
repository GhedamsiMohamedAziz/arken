-- CreateEnum
CREATE TYPE "TriggerRunStatus" AS ENUM ('PENDING', 'RUNNING', 'SUCCESS', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "TriggerType" AS ENUM ('WEBHOOK', 'CRON', 'GMAIL', 'SLACK', 'GITHUB', 'CALENDAR', 'NOTION', 'INTERNAL');

-- AlterTable
ALTER TABLE "Run" ADD COLUMN     "triggerRunId" TEXT;

-- CreateTable
CREATE TABLE "TriggerRun" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "agentId" TEXT,
    "triggerType" "TriggerType" NOT NULL,
    "source" TEXT NOT NULL,
    "status" "TriggerRunStatus" NOT NULL DEFAULT 'PENDING',
    "extRunId" TEXT,
    "dispatchKey" TEXT NOT NULL,
    "retryCount" INTEGER NOT NULL DEFAULT 0,
    "payloadSummary" JSONB NOT NULL,
    "errorMessage" TEXT,
    "hookId" TEXT,
    "scheduleId" TEXT,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TriggerRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TriggerHook" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "source" "TriggerType" NOT NULL,
    "token" TEXT NOT NULL,
    "inputTemplate" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TriggerHook_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TriggerSchedule" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "cron" TEXT NOT NULL,
    "input" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "extScheduleId" TEXT,
    "lastFiredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TriggerSchedule_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TriggerRun_extRunId_key" ON "TriggerRun"("extRunId");

-- CreateIndex
CREATE UNIQUE INDEX "TriggerRun_dispatchKey_key" ON "TriggerRun"("dispatchKey");

-- CreateIndex
CREATE INDEX "TriggerRun_tenantId_createdAt_idx" ON "TriggerRun"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "TriggerRun_status_createdAt_idx" ON "TriggerRun"("status", "createdAt");

-- CreateIndex
CREATE INDEX "TriggerRun_triggerType_createdAt_idx" ON "TriggerRun"("triggerType", "createdAt");

-- CreateIndex
CREATE INDEX "TriggerRun_workspaceId_createdAt_idx" ON "TriggerRun"("workspaceId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "TriggerHook_token_key" ON "TriggerHook"("token");

-- CreateIndex
CREATE INDEX "TriggerHook_tenantId_idx" ON "TriggerHook"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "TriggerHook_tenantId_workspaceId_name_key" ON "TriggerHook"("tenantId", "workspaceId", "name");

-- CreateIndex
CREATE INDEX "TriggerSchedule_tenantId_idx" ON "TriggerSchedule"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "TriggerSchedule_tenantId_workspaceId_name_key" ON "TriggerSchedule"("tenantId", "workspaceId", "name");

-- CreateIndex
CREATE INDEX "Run_triggerRunId_idx" ON "Run"("triggerRunId");

-- AddForeignKey
ALTER TABLE "Run" ADD CONSTRAINT "Run_triggerRunId_fkey" FOREIGN KEY ("triggerRunId") REFERENCES "TriggerRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TriggerRun" ADD CONSTRAINT "TriggerRun_hookId_fkey" FOREIGN KEY ("hookId") REFERENCES "TriggerHook"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TriggerRun" ADD CONSTRAINT "TriggerRun_scheduleId_fkey" FOREIGN KEY ("scheduleId") REFERENCES "TriggerSchedule"("id") ON DELETE SET NULL ON UPDATE CASCADE;
