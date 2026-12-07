ALTER TYPE "AdminRole" ADD VALUE 'CATALOGUE_COLLECTOR';
ALTER TABLE "ProductCapture" ALTER COLUMN "shopId" DROP NOT NULL,
 ADD COLUMN "teamMemberId" TEXT,
 ADD COLUMN "barcodeImageKey" TEXT,
 ADD COLUMN "barcodeImageHash" TEXT,
 ADD COLUMN "submittedAt" TIMESTAMP(3),
 ADD COLUMN "reviewNote" TEXT;
CREATE INDEX "ProductCapture_teamMemberId_createdAt_idx" ON "ProductCapture"("teamMemberId", "createdAt");
ALTER TABLE "ProductCapture" ADD CONSTRAINT "ProductCapture_owner_scope_check"
 CHECK (("shopId" IS NOT NULL AND "teamMemberId" IS NULL) OR
        ("shopId" IS NULL AND "teamMemberId" IS NOT NULL AND "shared" = true));
CREATE UNIQUE INDEX "ProductCapture_pending_gtin_key" ON "ProductCapture"("gtin")
 WHERE "submittedAt" IS NOT NULL AND "approvedAt" IS NULL;
