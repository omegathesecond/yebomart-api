import Joi from 'joi';
import { Response, NextFunction } from 'express';
import { AuthRequest } from '@middleware/auth.middleware';
import { BarcodeCatalogueService, CatalogueConflict, normalizeGtin } from '@services/barcode-catalogue.service';
import { ApiResponse } from '@utils/ApiResponse';
import { storeProductImage, validateProductPhoto } from '@services/image-storage.service';
import { yeboAI } from '@services/yeboai.client';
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
const photoDraftSchema = Joi.object({
  name: Joi.string().trim().max(200).allow('').required(),
  brand: Joi.string().trim().max(120).allow('').required(),
  packLabel: Joi.string().trim().max(120).allow('').required(),
  barcode: Joi.string().max(14).allow('').required(),
  category: Joi.string().trim().max(100).allow('').required(),
  evidence: Joi.string().trim().min(1).max(1000).required(),
  warnings: Joi.array().items(Joi.string().max(500)).max(10).required(),
}).unknown(false);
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
  const result = await yeboAI('yebomart/product-photo', { image: req.file!.buffer.toString('base64'), mime_type: req.file!.mimetype });
  const { value: draft, error } = photoDraftSchema.validate(result.draft, { convert: false });
  if (error || !draft) { ApiResponse.error(res, 'Yebo AI could not read this product clearly. Try a closer photo of the label.', 502); return; }
  if (draft.barcode && !normalizeGtin(draft.barcode)) {
    draft.barcode = '';
    draft.warnings.push('The barcode could not be verified. Scan or type the barcode from the package.');
  }
  if (req.user?.type !== 'admin') await settlePendingCharge(req);
  return ApiResponse.success(res, draft);
});
