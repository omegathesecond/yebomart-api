import {syncShopCatalogue} from '@services/shop-catalogue-sync.service';
import { Response, NextFunction } from 'express';
import { AuthRequest } from '@middleware/auth.middleware';
import { BarcodeCatalogueService, CatalogueConflict } from '@services/barcode-catalogue.service';
import { ApiResponse } from '@utils/ApiResponse';
import { storeProductImage, validateProductPhoto } from '@services/image-storage.service';
import { readProductPhoto } from '@services/product-photo.service';
import { settlePendingCharge } from '@middleware/billing.middleware';

export const catalogueHandler = (fn: (req: AuthRequest, res: Response) => Promise<unknown>) => async (req: AuthRequest, res: Response, _next: NextFunction) => {
  try { await fn(req, res); }
  catch (error: any) {
    if (error instanceof CatalogueConflict) { ApiResponse.conflict(res, error.message); return; }
    if (error.code === 'P2025') { ApiResponse.notFound(res, 'Catalogue entry not found.'); return; }
    console.error('Product entry failed:', error instanceof Error ? error.message : 'Unknown error');
    ApiResponse.serverError(res, 'Product entry could not be completed. Please try again.');
  }
};
export const catalogueLookup = catalogueHandler(async (req, res) => {
  if (!req.params.barcode?.trim() || req.params.barcode.length > 128) return ApiResponse.badRequest(res, 'Enter a barcode shorter than 129 characters.');
  return ApiResponse.success(res, await BarcodeCatalogueService.lookup(req.params.barcode.trim()));
});
export const catalogueList = catalogueHandler(async (req, res) => ApiResponse.success(res, await BarcodeCatalogueService.list(req.query as any)));
export const catalogueCreate = catalogueHandler(async (req, res) => {
  const [product] = await BarcodeCatalogueService.createMany([req.body], req.user!.id);
  return ApiResponse.created(res, product);
});
export const catalogueImport = catalogueHandler(async (req, res) => ApiResponse.created(res, { products: await BarcodeCatalogueService.createMany(req.body.products, req.user!.id) }));
export const catalogueUpdate = catalogueHandler(async (req, res) => ApiResponse.success(res, await BarcodeCatalogueService.update(req.params.gtin, req.body, req.user!.id)));
export const catalogueUpload = catalogueHandler(async (req, res) => ApiResponse.success(res, await storeProductImage(req.file!, 'catalogue')));
export const productPhotoDraft = catalogueHandler(async (req, res) => {
  try { validateProductPhoto(req.file!); } catch { return ApiResponse.badRequest(res, 'Choose a valid JPG, PNG or WebP product photo.'); }
  const draft = await readProductPhoto(req.file!);
  if (req.user?.type !== 'admin') await settlePendingCharge(req);
  return ApiResponse.success(res, draft);
});

export const catalogueSync = catalogueHandler(async (req,res)=>ApiResponse.success(res,await syncShopCatalogue(req.user!.shopId)));
