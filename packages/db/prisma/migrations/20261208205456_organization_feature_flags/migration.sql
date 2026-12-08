-- CreateTable
CREATE TABLE "organization_feature_flag" (
    "id" TEXT NOT NULL DEFAULT generate_prefixed_cuid('off'::text),
    "organization_id" TEXT NOT NULL,
    "flag_key" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "organization_feature_flag_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "organization_feature_flag_organization_id_flag_key_key" ON "organization_feature_flag"("organization_id", "flag_key");

-- AddForeignKey
ALTER TABLE "organization_feature_flag" ADD CONSTRAINT "organization_feature_flag_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
