import { Router, RequestHandler } from 'express';
import Joi from 'joi';
import { ApiResponse } from '@utils/ApiResponse';
import { authMiddleware, managerAuth, authenticateAdmin, requireAdminRole, requireAdminWrite } from '@middleware/auth.middleware';
import { validateQuery } from '@middleware/validation.middleware';
import { parseProductPhoto } from '@middleware/product-photo.middleware';
import { aiLimiter } from '@middleware/rateLimit.middleware';
import { requireEntitlement } from '@middleware/billing.middleware';
import { CREDIT_COSTS } from '@config/creditPacks';
import { barcodeProductSchema, catalogueImportSchema, catalogueQuerySchema } from '@services/barcode-catalogue.service';
import { catalogueLookup, catalogueList, catalogueCreate, catalogueImport, catalogueUpdate, catalogueUpload, productPhotoDraft } from '@controllers/barcode-catalogue.controller';

// Catalogue imports must reject unknown/private fields rather than drop them.
const validateCatalogue = (schema: Joi.Schema): RequestHandler => (req, res, next) => {
  const { value, error } = schema.validate(req.body, { abortEarly: false, stripUnknown: false });
  if (error) { ApiResponse.badRequest(res, error.details.slice(0, 3).map(d => d.message).join('; ')); return; }
  req.body = value; next();
};

export const catalogueRoutes = Router();
catalogueRoutes.get('/barcode/:barcode', authMiddleware, catalogueLookup);
catalogueRoutes.post('/photo-draft', managerAuth, aiLimiter, parseProductPhoto,
  requireEntitlement('AI_QUESTION', CREDIT_COSTS.AI_QUESTION, 'Product photo reading'), productPhotoDraft);

export const adminCatalogueRoutes = Router();
adminCatalogueRoutes.use(authenticateAdmin, requireAdminRole('SUPER_ADMIN','ADMIN','SUPPORT'));
adminCatalogueRoutes.get('/', validateQuery(catalogueQuerySchema), catalogueList);
adminCatalogueRoutes.get('/barcode/:barcode', catalogueLookup);
adminCatalogueRoutes.post('/', requireAdminWrite, validateCatalogue(barcodeProductSchema), catalogueCreate);
adminCatalogueRoutes.post('/import', requireAdminWrite, validateCatalogue(catalogueImportSchema), catalogueImport);
adminCatalogueRoutes.patch('/:gtin', requireAdminWrite, validateCatalogue(barcodeProductSchema), catalogueUpdate);
adminCatalogueRoutes.post('/photo', requireAdminWrite, parseProductPhoto, catalogueUpload);
adminCatalogueRoutes.post('/photo-draft', requireAdminWrite, aiLimiter, parseProductPhoto, productPhotoDraft);
