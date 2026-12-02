-- AlterTable
ALTER TABLE "Product" ADD COLUMN     "captureId" TEXT;

-- CreateTable
CREATE TABLE "DeviceMutation" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "localId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "result" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DeviceMutation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductCapture" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "shared" BOOLEAN NOT NULL DEFAULT false,
    "barcode" TEXT,
    "gtin" TEXT,
    "imageKey" TEXT NOT NULL,
    "imageHash" TEXT NOT NULL,
    "processedKey" TEXT,
    "status" TEXT NOT NULL DEFAULT 'UPLOADING',
    "draft" JSONB,
    "error" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "leaseUntil" TIMESTAMP(3),
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvedAt" TIMESTAMP(3),
    "approvedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProductCapture_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DeviceMutation_shopId_createdAt_idx" ON "DeviceMutation"("shopId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "DeviceMutation_shopId_localId_key" ON "DeviceMutation"("shopId", "localId");

-- CreateIndex
CREATE INDEX "ProductCapture_shopId_createdAt_idx" ON "ProductCapture"("shopId", "createdAt");

-- CreateIndex
CREATE INDEX "ProductCapture_status_nextAttemptAt_idx" ON "ProductCapture"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "ProductCapture_shared_approvedAt_idx" ON "ProductCapture"("shared", "approvedAt");

