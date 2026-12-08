import Joi from 'joi';
import {canonicalProductCategory} from './product-category.service';
import { prisma } from '@config/prisma';

export const SADC_MARKETS = ['AO','BW','KM','CD','SZ','LS','MG','MW','MU','MZ','NA','SC','ZA','TZ','ZM','ZW'];

/** A global product identity, never a scale label, internal SKU or guessed code. */
export function normalizeGtin(barcode: string): string | null {
  if(typeof barcode!=='string'||barcode.length>32)return null;
  barcode=barcode.trim().replace(/[\s-]/g,'').toUpperCase();
  if(/^\d{9}[\dX]$/.test(barcode)){
    const checksum=[...barcode].reduce((sum,c,i)=>sum+(c==='X'?10:Number(c))*(10-i),0);
    if(checksum%11!==0)return null;
    const prefix='978'+barcode.slice(0,9);
    const sum=[...prefix].reduce((n,c,i)=>n+Number(c)*(i%2?3:1),0);
    barcode=prefix+((10-sum%10)%10);
  }
  if (!/^(?:\d{8}|\d{12}|\d{13}|\d{14})$/.test(barcode)) return null;
  const digits = [...barcode].map(Number);
  const sum = digits.slice(0, -1).reverse().reduce((n, digit, i) => n + digit * (i % 2 ? 1 : 3), 0);
  if ((10 - sum % 10) % 10 !== digits[digits.length - 1]) return null;
  const gtin = barcode.padStart(14, '0');
  if (/^0+$/.test(gtin) || gtin.startsWith('02')) return null;
  return gtin;
}

const text = (max: number) => Joi.string().trim().max(max).allow('').default('');
const httpsUrl = () => text(1500).custom((value, helpers) => {
  if (!value) return value;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? value : helpers.error('any.invalid');
  } catch { return helpers.error('any.invalid'); }
});
export const barcodeProductSchema = Joi.object({
  barcode: Joi.string().trim().max(32).required().custom((value, helpers) => normalizeGtin(value) ? value : helpers.message({ custom: 'Use a valid EAN/UPC/GTIN barcode or ISBN. Internal and variable-weight codes belong in the shop inventory.' })),
  name: Joi.string().trim().min(1).max(200).required(),
  brand: text(120), packLabel: text(120), category: text(100).custom(canonicalProductCategory), imageUrl: httpsUrl(),
  markets: Joi.array().items(Joi.string().valid(...SADC_MARKETS)).unique().max(16).default([]),
  source: Joi.string().trim().min(1).max(200).required(), sourceUrl: httpsUrl(),
}).unknown(false);
export const catalogueImportSchema = Joi.object({
  products: Joi.array().items(barcodeProductSchema).min(1).max(500).required(),
}).unknown(false);
export const catalogueQuerySchema = Joi.object({
  search: text(200), market: Joi.string().valid(...SADC_MARKETS),
  page: Joi.number().integer().min(1).default(1), limit: Joi.number().integer().min(1).max(100).default(30),
});
export interface BarcodeProductInput {
  barcode: string; name: string; brand: string; packLabel: string; category: string;
  imageUrl: string; markets: string[]; source: string; sourceUrl: string;
}
const publicFields = {
  gtin: true, barcode: true, name: true, brand: true, packLabel: true, category: true,
  imageUrl: true, markets: true, source: true, sourceUrl: true, updatedAt: true,
} as const;
export class CatalogueConflict extends Error {}
export class BarcodeCatalogueService {
  static async lookup(barcode: string) {
    const gtin = normalizeGtin(barcode);
    const product = gtin ? await prisma.barcodeProduct.findUnique({ where: { gtin }, select: publicFields }) : null;
    return { product, message: product ? 'Check the label and pack size before using these details.' : 'No shared catalogue match. Enter the name or read a clear product photo.' };
  }
  static async knownProducts(barcodes:string[]){
    const gtins=[...new Set(barcodes.map(normalizeGtin).filter((g):g is string=>!!g))];
    return gtins.length?prisma.barcodeProduct.findMany({where:{gtin:{in:gtins}},select:publicFields}):[];
  }
  static async list(query: { search: string; market?: string; page: number; limit: number }) {
    const where = {
      ...(query.market ? { markets: { has: query.market } } : {}),
      ...(query.search ? { OR: ['barcode','gtin','name','brand'].map(field => ({ [field]: { contains: query.search, mode: 'insensitive' as const } })) } : {}),
    };
    const [products, total] = await prisma.$transaction([
      prisma.barcodeProduct.findMany({ where, select: publicFields, orderBy: { updatedAt: 'desc' }, skip: (query.page - 1) * query.limit, take: query.limit }),
      prisma.barcodeProduct.count({ where }),
    ]);
    return { products, total, page: query.page, limit: query.limit };
  }
  static async createMany(products: BarcodeProductInput[], adminId: string) {
    const gtins = products.map(p => normalizeGtin(p.barcode));
    if (gtins.some(g => !g) || new Set(gtins).size !== gtins.length) throw new CatalogueConflict('The import contains invalid or duplicate barcodes. Nothing was saved.');
    try {
      // No skipDuplicates or upsert: an import cannot silently overwrite a reviewed identity.
      return await prisma.$transaction(products.map((p, i) => prisma.barcodeProduct.create({ data: { ...p, category:canonicalProductCategory(p.category), gtin: gtins[i]!, updatedBy: adminId }, select: publicFields })));
    } catch (error: any) {
      if (error.code === 'P2002') throw new CatalogueConflict('A barcode is already in the catalogue. Edit that entry instead. Nothing was imported.');
      throw error;
    }
  }
  static async update(gtin: string, product: BarcodeProductInput, adminId: string) {
    if (normalizeGtin(product.barcode) !== gtin) throw new CatalogueConflict('An existing entry’s barcode cannot be changed. Add a separate product for a different barcode.');
    return prisma.barcodeProduct.update({ where: { gtin }, data: { ...product, category:canonicalProductCategory(product.category), updatedBy: adminId }, select: publicFields });
  }
}
