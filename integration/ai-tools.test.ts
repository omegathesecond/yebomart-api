import { randomUUID } from 'crypto';
import { beforeAll, afterAll, it, expect } from 'vitest';
import { prisma } from '../src/config/prisma';
import { executeYeboMartTool, availableYeboMartTools, YEBOMART_AI_TOOLS } from '../src/services/yebomart-ai.tools';
import { SaleService } from '../src/services/sale.service';
import { CashSessionService } from '../src/services/cashSession.service';
let shopId: string, otherShopId: string;
let product: any, supplier: any, customer: any, po: any, returned: any, till: any, sale: any;
beforeAll(async () => {
  const createShop = (name: string) => prisma.shop.create({ data: { name, businessType: 'restaurant', ownerName: 'Local QA', ownerPhone: randomUUID(), ownerYeboidSub: randomUUID(), timezone: 'Africa/Mbabane' } });
  shopId = (await createShop('YeboMart local tool QA')).id;
  otherShopId = (await createShop('Other isolated business')).id;
  product = await prisma.product.create({ data: { shopId, name: 'Milk', barcode: '0012345', quantity: 12, costPrice: 5, sellPrice: 15, reorderAt: 15, createdAt: new Date(Date.now() - 40 * 86400000) } });
  await prisma.product.create({ data: { shopId, name: 'Old flour', quantity: 20, costPrice: 10, sellPrice: 16, createdAt: new Date(Date.now() - 40 * 86400000) } });
  const user = await prisma.user.create({ data: { shopId, name: 'QA manager', phone: randomUUID(), pin: 'not-a-real-pin', role: 'MANAGER' } });
  till = await CashSessionService.open({ shopId, userId: user.id, openingFloat: 100 });
  sale = await SaleService.create({ shopId, userId: user.id, paymentMethod: 'CASH', amountPaid: 30, items: [{ productId: product.id, quantity: 2 }] });
  customer = await prisma.customer.create({ data: { shopId, name: 'Local QA customer', balance: 10 } });
  supplier = await prisma.supplier.create({ data: { shopId, name: 'Local QA supplier', balance: 0 } });
  await prisma.supplierProduct.create({ data: { productId: product.id, supplierId: supplier.id, costPrice: 5 } });
  po = await prisma.purchaseOrder.create({ data: { shopId, supplierId: supplier.id, subtotal: 50, totalAmount: 50, items: { create: { productId: product.id, productName: 'Milk', quantity: 10, unitCost: 5, totalCost: 50 } } } });
  returned = await prisma.return.create({ data: { shopId, saleId: sale.id, reason: 'Local QA pending return', type: 'REFUND', items: { create: { productId: product.id, productName: 'Milk', quantity: 1, unitPrice: 15 } } } });
  await prisma.restaurantProfile.create({ data: { shopId, slug: 'local-tools-' + randomUUID(), description: 'Local QA', publicPhone: '+26878422613', hours: [], tables: [], menuProductIds: [product.id], unavailableProductIds: [] } });
});
afterAll(async () => {
  for (const id of [shopId, otherShopId]) {
    if (!id) continue;
    await prisma.saleItem.deleteMany({ where: { sale: { shopId: id } } });
    await prisma.stockLog.deleteMany({ where: { shopId: id } });
    await prisma.sale.deleteMany({ where: { shopId: id } });
    await prisma.shop.delete({ where: { id } });
  }
  await prisma.$disconnect();
});
function argsFor(name: string) {
  const kind = name.split('.')[1];
  if (kind === 'product_by_barcode') return { barcode: '0012345' };
  if (kind === 'draft_stock_receipt') return { productId: product.id, quantity: 5, costPrice: 6 };
  if (kind === 'draft_stock_adjustment') return { productId: product.id, delta: -1, reason: 'Counted one damaged unit' };
  if (['product_details', 'product_suppliers'].includes(kind)) return { id: product.id };
  if (['supplier_details', 'supplier_ledger'].includes(kind)) return { id: supplier.id };
  if (kind === 'purchase_order_details') return { id: po.id };
  if (kind === 'customer_account') return { id: customer.id };
  if (kind === 'cashup_report') return { id: till.id };
  if (kind === 'return_details') return { id: returned.id };
  if (kind === 'receipt_details') return { id: sale.id };
  return {};
}
for (const tool of YEBOMART_AI_TOOLS) it('reads real database records: ' + tool.name, async () => {
  const result = await executeYeboMartTool(shopId, 'Africa/Mbabane', tool.name, argsFor(tool.name));
  expect(result).not.toBeUndefined();
  expect(JSON.stringify(result)).not.toContain('not-a-real-pin');
});
it('preserves leading-zero exact barcode lookup and prevents foreign item lookups', async () => {
  expect(await executeYeboMartTool(shopId, 'Africa/Mbabane', 'yebomart.product_by_barcode', { barcode: '0012345' })).toMatchObject({ id: product.id });
  for (const name of ['product_details', 'supplier_details', 'customer_account', 'receipt_details', 'purchase_order_details', 'cashup_report', 'return_details']) {
    await expect(executeYeboMartTool(otherShopId, 'Africa/Mbabane', 'yebomart.' + name, argsFor('yebomart.' + name))).rejects.toThrow();
  }
});
it('rejects model-injected shop scopes, unknown tools and invalid quantities', async () => {
  await expect(executeYeboMartTool(shopId, 'Africa/Mbabane', 'yebomart.stock_levels', { shopId: otherShopId })).rejects.toThrow(/invalid/);
  await expect(executeYeboMartTool(shopId, 'Africa/Mbabane', 'yebomart.execute_sql', {})).rejects.toThrow(/not available/);
  await expect(executeYeboMartTool(shopId, 'Africa/Mbabane', 'yebomart.draft_stock_adjustment', { productId: product.id, delta: -1000, reason: 'count' })).rejects.toThrow(/below zero/);
});
it('prepares stock changes without changing stock, cash or movement history', async () => {
  const before = await prisma.product.findUniqueOrThrow({ where: { id: product.id } });
  const count = await prisma.stockLog.count({ where: { productId: product.id } });
  const draft = await executeYeboMartTool(shopId, 'Africa/Mbabane', 'yebomart.draft_stock_receipt', { productId: product.id, quantity: 5 });
  expect(draft).toMatchObject({ notApplied: true, currentQuantity: 10, draftQuantityAfter: 15 });
  expect(await prisma.product.findUniqueOrThrow({ where: { id: product.id } })).toEqual(before);
  expect(await prisma.stockLog.count({ where: { productId: product.id } })).toBe(count);
});
it('reports actual sold quantities and zero-sale old inventory', async () => {
  const slow = await executeYeboMartTool(shopId, 'Africa/Mbabane', 'yebomart.slow_stock', {});
  expect(slow.items).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'Old flour', netUnitsSold: 0, recordedStockCost: 200 })]));
  const r = await executeYeboMartTool(shopId, 'Africa/Mbabane', 'yebomart.sales_report', {});
  expect(r.summary.grossSales).toBe(30); expect(r.summary.totalTransactions).toBe(1);
});
it('enforces disabled workspace modules again at tool execution', async () => {
  await prisma.businessWorkspace.create({ data: { shopId: otherShopId, modules: ['catalogue'] } });
  expect((await availableYeboMartTools(otherShopId)).some(t => t.name === 'yebomart.sales_report')).toBe(false);
  await expect(executeYeboMartTool(otherShopId, 'Africa/Mbabane', 'yebomart.low_stock', {})).rejects.toThrow(/not available/);
});

it('keeps browser Today reports inside the exact business-local boundaries', async () => {
  const { ReportController } = await import('../src/controllers/report.controller');
  const { businessRange } = await import('../src/utils/businessTime');
  const bounds = businessRange('today', 'Africa/Mbabane');
  const older = await prisma.sale.create({ data: { shopId, receiptNumber: 'QA-OLDER-' + randomUUID(), subtotal: 100, totalAmount: 100, paymentMethod: 'CASH', amountPaid: 100, status: 'COMPLETED', createdAt: new Date(bounds.startDate.getTime() - 3600000) } });
  let body: any;
  const res: any = { status() { return this; }, json(v: any) { body = v; return this; } };
  await ReportController.getSalesReport({ user: { shopId }, query: { startDate: bounds.startDate.toISOString(), endDate: bounds.endDate.toISOString() } } as any, res);
  expect(body.success).toBe(true);
  expect(body.data.summary.grossSales).toBe(30);
  expect(body.data.summary.totalTransactions).toBe(1);
  await prisma.sale.delete({ where: { id: older.id } });
});
