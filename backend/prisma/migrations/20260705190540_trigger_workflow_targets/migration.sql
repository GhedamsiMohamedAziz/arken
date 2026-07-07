-- AlterTable
ALTER TABLE "TriggerHook" ADD COLUMN     "workflowId" TEXT,
ALTER COLUMN "agentId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "TriggerSchedule" ADD COLUMN     "workflowId" TEXT,
ALTER COLUMN "agentId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "WorkflowExecution" ADD COLUMN     "triggerRunId" TEXT;

-- CreateIndex
CREATE INDEX "WorkflowExecution_triggerRunId_idx" ON "WorkflowExecution"("triggerRunId");

-- AddForeignKey
ALTER TABLE "WorkflowExecution" ADD CONSTRAINT "WorkflowExecution_triggerRunId_fkey" FOREIGN KEY ("triggerRunId") REFERENCES "TriggerRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;
