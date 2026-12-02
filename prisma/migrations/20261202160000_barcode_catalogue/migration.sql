CREATE TABLE "BarcodeProduct" (
  "gtin" TEXT NOT NULL,
  "barcode" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "brand" TEXT NOT NULL DEFAULT '',
  "packLabel" TEXT NOT NULL DEFAULT '',
  "category" TEXT NOT NULL DEFAULT '',
  "imageUrl" TEXT NOT NULL DEFAULT '',
  "markets" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "source" TEXT NOT NULL,
  "sourceUrl" TEXT NOT NULL DEFAULT '',
  "updatedBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "BarcodeProduct_pkey" PRIMARY KEY ("gtin")
);
CREATE INDEX "BarcodeProduct_name_idx" ON "BarcodeProduct"("name");
