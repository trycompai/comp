-- CreateTable
CREATE TABLE "PlatformAuditLog" (
    "id" TEXT NOT NULL DEFAULT generate_prefixed_cuid('paud'::text),
    "timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "userId" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "description" TEXT,
    "entityId" TEXT,
    "entityType" "AuditLogEntityType",

    CONSTRAINT "PlatformAuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PlatformAuditLog_userId_idx" ON "PlatformAuditLog"("userId");

-- CreateIndex
CREATE INDEX "PlatformAuditLog_timestamp_idx" ON "PlatformAuditLog"("timestamp");
