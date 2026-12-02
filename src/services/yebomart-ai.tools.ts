import Joi from 'joi';
import { POStatus } from '@prisma/client';
import type { Response } from 'express';
import type { AuthRequest } from '@middleware/auth.middleware';
import { prisma } from '@config/prisma';
import { ReportService } from './report.service';
import { ProductService } from './product.service';
import { StockService } from './stock.service';
import { CashSessionService } from './cashSession.service';
import { SaleService } from './sale.service';
import { UserService } from './user.service';
import { CustomerController } from '../controllers/customer.controller';
import { SupplierController } from '../controllers/supplier.controller';
import { PurchaseOrderController } from '../controllers/purchaseOrder.controller';
import { ExpenseController } from '../controllers/expense.controller';
import { ReturnController } from '../controllers/return.controller';
import { restaurantReport } from '../restaurant/reports';
import { parts } from '../restaurant/domain';
import { recommendedModules } from '../restaurant/capabilities';

/** Local midnight resolved with the existing business-time helper, including DST. */
export function businessRange(period: string, timezone: string, now = new Date()) {
  const p = parts(now, timezone);
  const target = new Date(p.date + 'T00:00:00Z');
  target.setUTCDate(target.getUTCDate() - (period === 'week' ? 6 : period === 'month' ? 29 : 0));
  let instant = target.getTime();
  for (let n = 0; n < 4; n++) {
    const local = parts(new Date(instant), timezone);
    const represented = Date.parse(local.date + 'T00:00:00Z') + local.minute * 60000;
    const delta = target.getTime() - represented;
    instant += delta;
    if (!delta) break;
  }
  return { startDate: new Date(instant), endDate: now, exact: true };
}
interface Scope { shopId: string; timezone: string; }
interface Field { json: Record<string, unknown>; schema: Joi.Schema; }
const text = (description: string, required = false): Field => ({ json: { type: 'string', description, maxLength: 120 }, schema: required ? Joi.string().max(120).required() : Joi.string().max(120).allow('') });
const choice = (values: string[], description: string, fallback?: string): Field => ({ json: { type: 'string', enum: values, description }, schema: fallback ? Joi.string().valid(...values).default(fallback) : Joi.string().valid(...values) });
const number = (description: string, min: number, max: number, fallback: number): Field => ({ json: { type: 'integer', minimum: min, maximum: max, description }, schema: Joi.number().integer().min(min).max(max).default(fallback) });
const period = choice(['today', 'week', 'month'], 'Today, last 7 calendar days, or last 30 calendar days in the business timezone.', 'today');
const query = text('Optional search text; leave empty to list.');
const id = text('Exact record ID from a previous tool result.', true);
const page = number('Page number, beginning with 1.', 1, 1000, 1);
const range = (s: Scope, a: any) => businessRange(a.period, s.timezone);
const report = (s: Scope, a: any) => ReportService.getProductReport(s.shopId, range(s, a));

/** Reuse existing GET handlers without HTTP, duplicated queries, or writable routes. */
async function read(s: Scope, handler: (req: AuthRequest, res: Response) => Promise<void>, query: Record<string, unknown> = {}, params: Record<string, string> = {}) {
  let status = 200, body: any;
  const res = { status(code: number) { status = code; return this; }, json(value: unknown) { body = value; return this; } } as Response;
  // These registered handlers use shopId only. No PIN, token, owner role or
  // authority is fabricated; role/module access is checked before invocation.
  await handler({ user: { shopId: s.shopId }, query, params } as unknown as AuthRequest, res);
  if (status >= 400 || !body?.success) throw new Error(status === 404 ? 'That record was not found in this business.' : 'The business records could not be read. Please try again.');
  return { data: body.data, pagination: body.metadata };
}
const tools: { name: string; description: string; module: string; fields: Record<string, Field>; run: (s: Scope, a: any) => Promise<unknown> }[] = [];
function tool(name: string, description: string, module: string, fields: Record<string, Field>, run: (s: Scope, a: any) => Promise<unknown>) {
  tools.push({ name: 'yebomart.' + name, description, module, fields, run });
}

tool('sales_report', 'Authoritative sales, returns, VAT, expenses and profit. If profitComplete is false, profit is incomplete. Recorded tenders are not provider settlement proof.', 'reports', { period }, async (s, a) => ReportService.getSalesReport(s.shopId, range(s, a)));
tool('best_sellers', 'Best-selling products by revenue, net of completed returns. Includes units and profit evidence.', 'reports', { period }, async (s, a) => { const r = await report(s, a); return { range: r.range, products: r.products.slice(0, 20), adjustments: r.adjustments }; });
tool('product_performance', 'Full product sales analysis including net units, revenue and gross profit. Paginated; only products with recorded movements appear.', 'reports', { period, page }, async (s, a) => { const r = await report(s, a); return { ...r, products: r.products.slice((a.page - 1) * 40, a.page * 40), total: r.products.length, page: a.page }; });
tool('category_performance', 'Category sales totals, net of completed returns, for the requested period.', 'reports', { period }, async (s, a) => { const r = await report(s, a); return { range: r.range, categories: r.categories }; });
tool('staff_performance', 'Staff sales performance using the same accounting evidence as the reports screen. Do not infer staff attendance or misconduct.', 'reports', { period }, (s, a) => ReportService.getStaffReport(s.shopId, range(s, a)));
tool('stock_levels', 'Search active inventory by product name, SKU or barcode. Returns current quantities, prices, thresholds and stock tracking. Paginated, not a whole-business total.', 'catalogue', { query, page }, (s, a) => ProductService.list({ shopId: s.shopId, search: a.query, page: a.page, limit: 40 }));
tool('product_details', 'Read one product, including pack sizes, retail/wholesale price and cost-status evidence.', 'catalogue', { id }, (s, a) => ProductService.getById(a.id, s.shopId));
tool('product_by_barcode', 'Exact barcode lookup. Preserve leading zeros. Unknown code fails visibly.', 'catalogue', { barcode: text('Exact barcode as text, including leading zeros.', true) }, (s, a) => ProductService.getByBarcode(a.barcode, s.shopId));
tool('product_categories', 'List actual product categories in this business.', 'catalogue', {}, s => ProductService.getCategories(s.shopId));
tool('inventory_summary', 'Count active tracked/untracked items and stock units; recorded cost/retail inventory value. Potential markup is not earned profit and excludes VAT/expenses. Unknown costs are counted.', 'stock', {}, async s => {
  const [r, unknownCosts] = await Promise.all([StockService.getStockLevels(s.shopId), prisma.product.count({ where: { shopId: s.shopId, isActive: true, trackStock: true, attributes: { path: ['costStatus'], equals: 'unknown' } } })]);
  const tracked = r.products.filter(p => p.trackStock);
  return { ...r.summary, trackedProducts: tracked.length, untrackedProducts: r.products.length - tracked.length, stockUnits: tracked.reduce((n, p) => n + p.quantity, 0), unknownCosts, costValueComplete: unknownCosts === 0, valuation: 'Recorded item costs; unknown ingredient costs excluded from reliable profit. Retail value is potential stock value, not revenue.' };
});
tool('low_stock', 'Out-of-stock, critical, low and warning inventory, using each tracked product’s own reorder point.', 'stock', {}, s => StockService.getLowStockAlerts(s.shopId));
tool('reorder_suggestions', 'Sales-velocity restock plan with days of cover, suggested quantities and cost. Uses completed gross sale units, not net returns; estimates are not demand guarantees. Never invent a velocity for unsold items.', 'stock', { days: number('Sales observation days.', 7, 90, 30), within: number('Flag stock predicted to run out within this many days.', 1, 30, 7), targetCoverDays: number('Desired days of inventory cover.', 1, 90, 14) }, async (s, a) => ({ ...await StockService.getReorderSuggestions(s.shopId, a), note: 'Based on recorded gross completed sales, excluding return adjustments. Review lead times, actual costs and stock counts before ordering.' }));
tool('stock_movements', 'Stock movement audit history: restocks, sales, adjustments and returns, with signed quantities and staff attribution.', 'stock', { productId: text('Optional product ID.'), period, page }, (s, a) => { const r = range(s, a); return StockService.getMovements({ shopId: s.shopId, productId: a.productId || undefined, page: a.page, limit: 40, startDate: r.startDate, endDate: r.endDate }); });
tool('slow_stock', 'Find tracked products at least 7 days old with low/no net sales in the last 30 days, and recorded cash tied up. Returns can make net units negative. Not a prediction.', 'stock', { page }, async (s, a) => {
  const [products, r] = await Promise.all([prisma.product.findMany({ where: { shopId: s.shopId, isActive: true, trackStock: true }, select: { id: true, name: true, quantity: true, costPrice: true, attributes: true, createdAt: true } }), report(s, { period: 'month' })]);
  const sold = new Map(r.products.map(p => [p.id, p.quantitySold]));
  const items = products.filter(p => p.quantity > 0 && Date.now() - p.createdAt.getTime() >= 7 * 86400000 && (sold.get(p.id) || 0) < 5).map(p => ({ id: p.id, name: p.name, quantity: p.quantity, netUnitsSold: sold.get(p.id) || 0, recordedStockCost: (p.attributes as any)?.costStatus === 'unknown' ? null : p.quantity * p.costPrice })).sort((a, b) => a.netUnitsSold - b.netUnitsSold);
  return { period: r.range, total: items.length, page: a.page, items: items.slice((a.page - 1) * 40, a.page * 40), note: 'New products under 7 days old excluded. Low sales can reflect missing sales history, not lack of demand.' };
});
tool('inventory_abc', 'Rank inventory by share of positive net product revenue: A cumulative first 80%, B next 15%, C remainder. Value-based prioritization, not profit. Items without positive revenue are ungraded.', 'reports', { period, page }, async (s, a) => {
  const r = await report(s, a); const rows = r.products.filter(p => p.revenue > 0).sort((a, b) => b.revenue - a.revenue); const total = rows.reduce((n, p) => n + p.revenue, 0); let cumulative = 0;
  const graded = rows.map(p => { const grade = cumulative < .8 ? 'A' : cumulative < .95 ? 'B' : 'C'; const share = total ? p.revenue / total : 0; cumulative += share; return { id: p.id, name: p.name, revenue: p.revenue, grade, revenueSharePercent: Math.round(share * 10000) / 100 }; });
  return { range: r.range, totalPositiveRevenue: total, totalProducts: rows.length, products: graded.slice((a.page - 1) * 40, a.page * 40), page: a.page, ungraded: r.products.length - rows.length };
});
tool('margin_check', 'Review recorded price and cost margins for active products. Unknown cost is reported, never estimated as real profit. Margins exclude VAT, discounts and expenses.', 'catalogue', { query, page }, async (s, a) => { const r = await ProductService.list({ shopId: s.shopId, search: a.query, page: a.page, limit: 40 }); return { ...r, products: r.products.map(p => ({ id: p.id, name: p.name, sellPrice: p.sellPrice, costPrice: (p.attributes as any)?.costStatus === 'unknown' ? null : p.costPrice, marginPercent: (p.attributes as any)?.costStatus === 'unknown' || p.sellPrice <= 0 ? null : Math.round((p.sellPrice - p.costPrice) / p.sellPrice * 10000) / 100 })) }; });
tool('draft_stock_receipt', 'Prepare a stock receipt for review, with the exact product, quantity and optional new unit cost. Does NOT change stock. The user must open and confirm the existing Receive Stock screen.', 'stock', { productId: id, quantity: { json: { type: 'integer', minimum: 1, maximum: 1000000, description: 'Exact number of single units physically received; ask if unknown.' }, schema: Joi.number().integer().min(1).max(1000000).required() }, costPrice: { json: { type: 'number', minimum: 0, maximum: 10000000, description: 'Optional new unit cost; omit if unknown.' }, schema: Joi.number().min(0).max(10000000) }, note: query }, async (s, a) => {
  const product = await ProductService.getById(a.productId, s.shopId);
  return { currentQuantity: product.quantity, draftQuantityAfter: product.quantity + a.quantity, notApplied: true, reviewAction: { label: `Review receipt: ${product.name}`, to: '/stock', state: { openReceive: true, stockDraft: { productId: product.id, quantity: a.quantity, costPrice: a.costPrice, note: a.note || 'Stock received — reviewed from Yebo AI draft' } } } };
});
tool('draft_stock_adjustment', 'Prepare a signed stock correction for review. Negative delta removes stock; positive adds it. Requires a reason. Does NOT change stock; user must confirm the existing adjustment screen.', 'stock', { productId: id, delta: { json: { type: 'integer', minimum: -1000000, maximum: 1000000, description: 'Signed change in single units; cannot be zero.' }, schema: Joi.number().integer().min(-1000000).max(1000000).invalid(0).required() }, reason: text('Why the count changed, e.g. counted stock, damage or expiry.', true) }, async (s, a) => {
  const product = await ProductService.getById(a.productId, s.shopId);
  if (product.quantity + a.delta < 0) throw new Error('That adjustment would take stock below zero. Check the count first.');
  return { currentQuantity: product.quantity, draftQuantityAfter: product.quantity + a.delta, notApplied: true, reviewAction: { label: `Review adjustment: ${product.name}`, to: '/stock', state: { openAdjust: true, stockDraft: { productId: product.id, quantity: Math.abs(a.delta), direction: a.delta < 0 ? 'remove' : 'add', note: a.reason } } } };
});
tool('product_suppliers', 'Find linked suppliers and supplier prices for one inventory item.', 'suppliers', { id }, (s, a) => read(s, SupplierController.getProductSuppliers, {}, { productId: a.id }));
tool('supplier_search', 'Find suppliers and their recorded balances, with pagination.', 'suppliers', { query, page }, (s, a) => read(s, SupplierController.list, { search: a.query, page: String(a.page), limit: '30', isActive: 'true' }));
tool('supplier_details', 'Read one supplier with linked inventory and recent purchase orders.', 'suppliers', { id }, (s, a) => read(s, SupplierController.getById, {}, { id: a.id }));
tool('supplier_ledger', 'Read supplier bills, payments and adjustments. Read only; never creates a payment.', 'suppliers', { id, page }, (s, a) => read(s, SupplierController.getLedger, { page: String(a.page), limit: '30' }, { id: a.id }));
tool('purchase_orders', 'List purchase orders, filtered by recorded status or supplier, to check incoming stock.', 'suppliers', { page, supplierId: text('Optional supplier ID.'), status: choice(Object.values(POStatus), 'Optional order status.') }, (s, a) => read(s, PurchaseOrderController.list, { page: String(a.page), limit: '30', supplierId: a.supplierId, status: a.status }));
tool('purchase_order_details', 'Read order quantities, received quantities, supplier and balance due. Does not receive stock or pay the supplier.', 'suppliers', { id }, (s, a) => read(s, PurchaseOrderController.getById, {}, { id: a.id }));
tool('customer_search', 'Find customers by name or phone and read recorded credit balances. List can be truncated; totalOwed is for the search result.', 'customers', { query }, (s, a) => read(s, CustomerController.list, { search: a.query }));
tool('customer_account', 'Read one customer’s balance, credit limit, recent ledger and purchases. Never sends a statement or changes debt.', 'customers', { id }, (s, a) => read(s, CustomerController.getById, {}, { id: a.id }));
tool('expenses', 'Read expenses in a business-local period. The existing totals field is all-time by category, not period-filtered; use returned expenses for detail and sales_report for period expense totals.', 'expenses', { period, page }, (s, a) => { const r = range(s, a); return read(s, ExpenseController.list, { page: a.page, limit: 30, startDate: r.startDate.toISOString(), endDate: r.endDate.toISOString() }); });
tool('current_till', 'Read open cash drawer, float, cash sales, cash refunds and expected balance. Never opens/closes the drawer or claims cash was counted.', 'sell', {}, s => CashSessionService.getCurrent(s.shopId));
tool('cashup_history', 'Read saved open/closed cash-up sessions, including recorded variances.', 'sell', { page, status: choice(['OPEN', 'CLOSED'], 'Optional status.') }, (s, a) => CashSessionService.history(s.shopId, { page: a.page, limit: 30, status: a.status }));
tool('cashup_report', 'Read one drawer Z report, expected versus counted amounts and variance.', 'sell', { id }, (s, a) => CashSessionService.zReport(a.id, s.shopId));
tool('returns', 'Read return requests and settlement states for this business. Approval is not proof that a payout happened.', 'sell', { page, status: choice(['PENDING', 'APPROVED', 'COMPLETED', 'REJECTED'], 'Optional status.') }, (s, a) => read(s, ReturnController.list, { page: String(a.page), limit: '30', status: a.status }));
tool('return_details', 'Read original items, return quantities and recorded settlement evidence. Does not approve or pay a refund.', 'sell', { id }, (s, a) => read(s, ReturnController.getById, {}, { id: a.id }));
tool('team', 'Read active staff names, roles and permissions; no passwords or PINs.', 'team', {}, s => UserService.list(s.shopId));
tool('restaurant_report', 'Read QR/website order counts, unpaid orders, preparation time and reconciliation issues. Period is trailing 24 hours/7 days/30 days.', 'restaurant', { period }, (s, a) => restaurantReport(s.shopId, a.period === 'month' ? 30 : a.period === 'week' ? 7 : 1));
tool('restaurant_orders', 'Read the latest 30 restaurant orders, item lines, status, payment status and pickup time. Does not change orders.', 'restaurant', {}, async s => ({ orders: await prisma.restaurantTicket.findMany({ where: { shopId: s.shopId }, orderBy: { createdAt: 'desc' }, take: 30, select: { id: true, status: true, paymentStatus: true, totalMinor: true, currency: true, items: true, createdAt: true, requestedFor: true } }) }));
tool('recent_receipts', 'Read completed sale receipts for the selected business-local period, with recorded tenders and item lines. No provider settlement claims.', 'sell', { period, page }, (s, a) => { const r = range(s, a); return SaleService.list({ shopId: s.shopId, page: a.page, limit: 20, startDate: r.startDate, endDate: r.endDate, status: 'COMPLETED' }); });
tool('receipt_details', 'Read one receipt by its ID from recent_receipts, including items, taxes, discounts and recorded tender.', 'sell', { id }, (s, a) => SaleService.getById(a.id, s.shopId));
tool('setup_check', 'Check data readiness: catalogue count, missing barcodes, unknown costs and open till. Hardware pairing, actual printing and external payments require physical/provider verification.', 'catalogue', {}, async s => {
  const [products, till] = await Promise.all([prisma.product.findMany({ where: { shopId: s.shopId, isActive: true }, select: { barcode: true, attributes: true, trackStock: true, quantity: true } }), CashSessionService.getCurrent(s.shopId)]);
  return { products: products.length, missingBarcodes: products.filter(p => !p.barcode).length, unknownCosts: products.filter(p => (p.attributes as any)?.costStatus === 'unknown').length, trackedOutOfStock: products.filter(p => p.trackStock && p.quantity <= 0).length, tillOpen: !!till, hardware: 'Not verifiable by this tool. Scan into the till test field and physically test a receipt on the actual device.' };
});

export const YEBOMART_AI_TOOLS = tools.map(t => ({ name: t.name, description: t.description, parameters: { type: 'object', properties: Object.fromEntries(Object.entries(t.fields).map(([k, f]) => [k, f.json])), required: Object.entries(t.fields).filter(([, f]) => (f.schema.describe().flags as any)?.presence === 'required').map(([k]) => k), additionalProperties: false } }));
export async function availableYeboMartTools(shopId: string) {
  const [shop, workspace] = await Promise.all([prisma.shop.findUnique({ where: { id: shopId }, select: { businessType: true } }), prisma.businessWorkspace.findUnique({ where: { shopId } })]);
  if (!shop) throw new Error('Business was not found. Please sign in again.');
  const modules = workspace?.modules ?? recommendedModules(shop.businessType);
  return YEBOMART_AI_TOOLS.filter(t => modules.includes(tools.find(x => x.name === t.name)!.module));
}
/** A defensive result limit, never silently presented as a complete inventory. */
function bounded(value: any): any {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.length > 50 ? { items: value.slice(0, 50).map(bounded), returnedTotal: value.length, truncated: true } : value.map(bounded);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([k]) => !/pin|password|secret|token|credential/i.test(k)).map(([k, v]) => [k, bounded(v)]));
  return value;
}
export async function executeYeboMartTool(shopId: string, timezone: string, name: string, args: unknown) {
  const entry = tools.find(t => t.name === name);
  if (!entry || !(await availableYeboMartTools(shopId)).some(t => t.name === name)) throw new Error('This YeboMart tool is not available in your workspace.');
  const schema = Joi.object(Object.fromEntries(Object.entries(entry.fields).map(([k, f]) => [k, f.schema]))).unknown(false).required();
  const parsed = schema.validate(args, { convert: false });
  if (parsed.error) throw new Error('Yebo AI requested invalid tool arguments.');
  const result = bounded(await entry.run({ shopId, timezone }, parsed.value));
  if (JSON.stringify(result).length > 65000) throw new Error('Too many records for this analysis. Search for a specific item or a shorter period.');
  return result;
}
