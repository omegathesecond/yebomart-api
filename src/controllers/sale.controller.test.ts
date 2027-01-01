import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SaleController, smsReceiptSchema, createSaleSchema } from './sale.controller';
import { resetDb, seedShop, seedSale, seedProduct, seedCustomer, seedUser, table } from '../test/prismaFake';

// emailReceipt dynamically imports @services/yebopay.client — vi.mock still
// hoists and intercepts that resolution regardless of the static/dynamic
// import site.
vi.mock('../services/yebopay.client', () => ({
  YeboPayClient: {
    createInvoice: vi.fn(async (input: any) => ({
      id: 'inv_1',
      number: 'INV-0001',
      status: 'PAID',
      amount_due: '0',
      amount_paid: String(input.amountPaid),
      currency: input.currency,
      pdf_url: null,
      sent_at: null,
      paid_at: input.paidAt ?? null,
      to_email: input.toEmail,
      charge_id: null,
    })),
    sendInvoice: vi.fn(async () => ({ pdf_url: 'https://example.com/inv_1.pdf' })),
  },
}));
import { YeboPayClient } from '../services/yebopay.client';

// Minimal Express req/res doubles. The controller only touches the fields set
// here; res records the status + JSON body for assertions.
function mockRes() {
  const res: any = { statusCode: 200, body: undefined };
  res.status = (code: number) => {
    res.statusCode = code;
    return res;
  };
  res.json = (body: any) => {
    res.body = body;
    return res;
  };
  res.send = () => res;
  return res;
}

function reqFor(body: Record<string, any>, shopId = 'shop_1'): any {
  return {
    user: { id: 'user_1', shopId, role: 'CASHIER', type: 'user' },
    body,
  };
}

// Stand in for the YeboLink HTTP gateway: the real YeboLinkClient.sendSMS calls
// global.fetch, so we stub that to control success/failure and capture the
// outgoing payload (proving the SMS body + recipient are correct end-to-end).
function stubFetchOk(): { calls: any[] } {
  const calls: any[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: any) => {
      calls.push({ url, body: JSON.parse(init.body) });
      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: { message_id: 'msg_123', status: 'sent' } }),
      } as any;
    }),
  );
  return { calls };
}

function stubFetchFail() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: false,
      status: 502,
      json: async () => ({ success: false, error: 'gateway down' }),
    }) as any),
  );
}

beforeEach(() => {
  resetDb();
  process.env.YEBOLINK_API_KEY = 'ybk_test';
  // shop_1 is the shop every seed* helper attaches rows to.
  seedShop({ id: 'shop_1', name: 'Corner Store', currencySymbol: 'E' });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('SaleController.smsReceipt — happy path', () => {
  it('texts a concise receipt via YeboLink SMS and returns 200 with the message id', async () => {
    const sale = seedSale({
      receiptNumber: 'RCP-260626-0007',
      totalAmount: 250,
      paymentMethod: 'CASH',
      items: [
        { productName: 'Bread', quantity: 2, unitPrice: 50, costPrice: 30, totalPrice: 100 },
        { productName: 'Milk', quantity: 3, unitPrice: 50, costPrice: 30, totalPrice: 150 },
      ],
    });
    const { calls } = stubFetchOk();
    const res = mockRes();

    await SaleController.smsReceipt(reqFor({ saleId: sale.id, phone: '+26878422613' }), res);

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toMatchObject({ success: true, messageId: 'msg_123', status: 'sent' });

    // Exactly one SMS went out, to the supplied number, on the sms channel.
    expect(calls).toHaveLength(1);
    expect(calls[0].body).toMatchObject({ to: '+26878422613', channel: 'sms' });

    // The body is built server-side from the persisted sale (currency-correct).
    const text: string = calls[0].body.content.text;
    expect(text).toContain('Corner Store');
    expect(text).toContain('Receipt RCP-260626-0007');
    expect(text).toContain('2x Bread E100.00');
    expect(text).toContain('Total: E250.00');
    expect(text).toContain('Paid: Cash');
  });

  it('looks the sale up by receiptNumber when no saleId is given', async () => {
    seedSale({ receiptNumber: 'RCP-260626-0009', totalAmount: 40, items: [] });
    const { calls } = stubFetchOk();
    const res = mockRes();

    await SaleController.smsReceipt(reqFor({ receiptNumber: 'RCP-260626-0009', phone: '+26878422613' }), res);

    expect(res.statusCode).toBe(200);
    expect(calls[0].body.content.text).toContain('Receipt RCP-260626-0009');
  });
});

describe('SaleController.smsReceipt — failures surface loudly (no silent fallback)', () => {
  it('returns 404 when the sale is not in the caller shop', async () => {
    const res = mockRes();
    await SaleController.smsReceipt(reqFor({ saleId: 'does_not_exist', phone: '+26878422613' }), res);
    expect(res.statusCode).toBe(404);
    expect(res.body.success).toBe(false);
  });

  it('does NOT leak another shop\'s sale', async () => {
    seedShop({ id: 'shop_2', name: 'Other Shop', currencySymbol: 'E' });
    const sale = seedSale({ shopId: 'shop_2', receiptNumber: 'RCP-OTHER', items: [] });
    const res = mockRes();
    await SaleController.smsReceipt(reqFor({ saleId: sale.id, phone: '+26878422613' }), res);
    expect(res.statusCode).toBe(404);
  });

  it('returns 5xx (not a fake success) when YeboLink fails to deliver', async () => {
    const sale = seedSale({ items: [] });
    stubFetchFail();
    const res = mockRes();

    await SaleController.smsReceipt(reqFor({ saleId: sale.id, phone: '+26878422613' }), res);

    expect(res.statusCode).toBeGreaterThanOrEqual(500);
    expect(res.body.success).toBe(false);
    expect(res.body.message).toMatch(/Failed to send SMS receipt/i);
  });
});

describe('SaleController.emailReceipt — YeboPay invoice reconciles with the sale total', () => {
  it('exclusive VAT: adds a VAT line so lineItems sum to amountPaid (= totalAmount)', async () => {
    // South Africa: directBillable, fxRate 1 — keeps assertions currency-neutral.
    seedShop({ id: 'shop_vat1', name: 'Corner Store', countryCode: 'ZA', ownerYeboidSub: 'yeboid_owner_vat1' });
    const sale = seedSale({
      shopId: 'shop_vat1',
      subtotal: 100,
      discount: 0,
      tax: 15,
      totalAmount: 115,
      amountPaid: 115,
      items: [{ productName: 'Bread', quantity: 1, unitPrice: 100, costPrice: 60, totalPrice: 100 }],
    });
    const res = mockRes();

    await SaleController.emailReceipt(reqFor({ email: 'buyer@example.com', saleId: sale.id }, 'shop_vat1'), res);

    expect(res.statusCode).toBe(200);
    const input = (YeboPayClient.createInvoice as any).mock.calls[0][0];
    expect(input.amountPaid).toBe(115);
    expect(input.lineItems).toEqual([
      { description: 'Bread', quantity: 1, unitPrice: 100 },
      { description: 'VAT', quantity: 1, unitPrice: 15 },
    ]);
    const sum = input.lineItems.reduce((s: number, li: any) => s + li.quantity * li.unitPrice, 0);
    expect(sum).toBe(input.amountPaid);
  });

  it('exclusive VAT + cart discount: adds both a Discount and a VAT line', async () => {
    seedShop({ id: 'shop_vat2', name: 'Corner Store', countryCode: 'ZA', ownerYeboidSub: 'yeboid_owner_vat2' });
    // base = 100 - 20 = 80; tax = 80 * 15/100 = 12; total = 92.
    const sale = seedSale({
      shopId: 'shop_vat2',
      subtotal: 100,
      discount: 20,
      tax: 12,
      totalAmount: 92,
      amountPaid: 92,
      items: [{ productName: 'Bread', quantity: 1, unitPrice: 100, costPrice: 60, totalPrice: 100 }],
    });
    const res = mockRes();

    await SaleController.emailReceipt(reqFor({ email: 'buyer@example.com', saleId: sale.id }, 'shop_vat2'), res);

    const input = (YeboPayClient.createInvoice as any).mock.calls[0][0];
    expect(input.lineItems).toEqual([
      { description: 'Bread', quantity: 1, unitPrice: 100 },
      { description: 'Discount', quantity: 1, unitPrice: -20 },
      { description: 'VAT', quantity: 1, unitPrice: 12 },
    ]);
    const sum = input.lineItems.reduce((s: number, li: any) => s + li.quantity * li.unitPrice, 0);
    expect(sum).toBe(92);
    expect(input.amountPaid).toBe(92);
  });

  it('inclusive VAT: tax is already inside the item price — no separate VAT line, still reconciles', async () => {
    seedShop({
      id: 'shop_vat3',
      name: 'Corner Store',
      countryCode: 'ZA',
      ownerYeboidSub: 'yeboid_owner_vat3',
      taxInclusive: true,
    });
    // 100 inclusive @ 15% -> tax 13.04 backed out, total unchanged at 100.
    const sale = seedSale({
      shopId: 'shop_vat3',
      subtotal: 100,
      discount: 0,
      tax: 13.04,
      totalAmount: 100,
      amountPaid: 100,
      items: [{ productName: 'Bread', quantity: 1, unitPrice: 100, costPrice: 60, totalPrice: 100 }],
    });
    const res = mockRes();

    await SaleController.emailReceipt(reqFor({ email: 'buyer@example.com', saleId: sale.id }, 'shop_vat3'), res);

    const input = (YeboPayClient.createInvoice as any).mock.calls[0][0];
    expect(input.lineItems).toEqual([{ description: 'Bread', quantity: 1, unitPrice: 100 }]);
    expect(input.amountPaid).toBe(100);
  });

  it('no VAT (default 0% shop): behaves exactly as before', async () => {
    seedShop({ id: 'shop_vat4', name: 'Corner Store', countryCode: 'ZA', ownerYeboidSub: 'yeboid_owner_vat4' });
    const sale = seedSale({
      shopId: 'shop_vat4',
      subtotal: 42,
      discount: 0,
      tax: 0,
      totalAmount: 42,
      amountPaid: 42,
      items: [{ productName: 'Bread', quantity: 2, unitPrice: 21, costPrice: 12, totalPrice: 42 }],
    });
    const res = mockRes();

    await SaleController.emailReceipt(reqFor({ email: 'buyer@example.com', saleId: sale.id }, 'shop_vat4'), res);

    const input = (YeboPayClient.createInvoice as any).mock.calls[0][0];
    expect(input.lineItems).toEqual([{ description: 'Bread', quantity: 2, unitPrice: 21 }]);
    expect(input.amountPaid).toBe(42);
  });
});

describe('SaleController.smsReceipt — shows a VAT line when the sale has tax', () => {
  it('prints the shop VAT number alongside the tax amount', async () => {
    seedShop({ id: 'shop_smsvat', name: 'Corner Store', currencySymbol: 'E', taxNumber: 'VAT-12345' });
    const sale = seedSale({
      shopId: 'shop_smsvat',
      totalAmount: 115,
      tax: 15,
      items: [{ productName: 'Bread', quantity: 1, unitPrice: 100, costPrice: 60, totalPrice: 100 }],
    });
    const { calls } = stubFetchOk();
    const res = mockRes();

    await SaleController.smsReceipt(reqFor({ saleId: sale.id, phone: '+26878422613' }, 'shop_smsvat'), res);

    const text: string = calls[0].body.content.text;
    expect(text).toContain('VAT (VAT-12345): E15.00');
    expect(text).toContain('Total: E115.00');
  });
});

describe('smsReceiptSchema — phone validation + normalization', () => {
  it('requires at least one of saleId / receiptNumber', () => {
    const { error } = smsReceiptSchema.validate({ phone: '+26878422613' });
    expect(error).toBeTruthy();
  });

  it('rejects a missing phone', () => {
    const { error } = smsReceiptSchema.validate({ saleId: 's1' });
    expect(error).toBeTruthy();
  });

  it('rejects a non-numeric phone', () => {
    const { error } = smsReceiptSchema.validate({ saleId: 's1', phone: 'not-a-phone' });
    expect(error).toBeTruthy();
    expect(error?.message).toMatch(/valid phone/i);
  });

  it('normalizes spaces / dashes / parens out of the accepted phone', () => {
    const { error, value } = smsReceiptSchema.validate({ saleId: 's1', phone: '+268 7842-2613' });
    expect(error).toBeUndefined();
    expect(value.phone).toBe('+26878422613');
  });
});

describe('createSaleSchema — a credit sale must name a customer', () => {
  const base = {
    items: [{ productId: 'prod_1', quantity: 1 }],
    amountPaid: 0,
  };

  it('rejects CREDIT with no customerId', () => {
    const { error } = createSaleSchema.validate({ ...base, paymentMethod: 'CREDIT' });
    expect(error?.message).toMatch(/customer is required for credit/i);
  });

  it('rejects CREDIT with an empty customerId', () => {
    const { error } = createSaleSchema.validate({
      ...base,
      paymentMethod: 'CREDIT',
      customerId: '',
    });
    expect(error?.message).toMatch(/customer is required for credit/i);
  });

  it('accepts CREDIT with a customerId', () => {
    const { error } = createSaleSchema.validate({
      ...base,
      paymentMethod: 'CREDIT',
      customerId: 'cust_1',
    });
    expect(error).toBeUndefined();
  });

  it('still allows CASH with no customerId (attaching a buyer stays optional)', () => {
    const { error } = createSaleSchema.validate({
      ...base,
      paymentMethod: 'CASH',
      amountPaid: 50,
    });
    expect(error).toBeUndefined();
  });
});

describe('SaleController.create — credit ("on the book") sales', () => {
  it('keeps the original customer receipt private when a credit ID is reused', async () => {
    seedShop({ id: 'shop_1' });
    const product = seedProduct({ shopId: 'shop_1', sellPrice: 10, quantity: 3 });
    const customer = seedCustomer({ shopId: 'shop_1', balance: 0, creditLimit: 0 });
    const input = { localId: 'one-offline-sale', customerId: customer.id, amountPaid: 0,
      paymentMethod: 'CREDIT', items: [{productId: product.id, quantity: 1}] };
    const saved = mockRes();
    await SaleController.create(reqFor(input), saved);
    expect(saved.statusCode).toBe(201);
    const other = mockRes();
    await SaleController.create(reqFor({...input, customerId: 'different'}), other);
    expect(other.statusCode).toBe(409);
    expect(other.body.success).toBe(false);
    expect(other.body.data).toBeUndefined();
  });

  it.each([0.01, 5, 10])('rejects a pay-later checkout with %s already paid', async amountPaid => {
    seedShop({ id: 'shop_1' });
    const product = seedProduct({ shopId: 'shop_1', sellPrice: 10, quantity: 3 });
    const customer = seedCustomer({ shopId: 'shop_1', balance: 20, creditLimit: 0 });
    const res = mockRes();

    await SaleController.create(reqFor({
      items: [{ productId: product.id, quantity: 1 }],
      paymentMethod: 'CREDIT', amountPaid, customerId: customer.id,
    }), res);

    expect(res.statusCode).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.code).toBe('CREDIT_TENDER_NOT_ALLOWED');
    expect(res.body.message).toMatch(/pay.later/i);
  });

  it('books the sale to the customer ledger and returns the new balance for the receipt', async () => {
    seedShop({ id: 'shop_1' });
    const product = seedProduct({ shopId: 'shop_1', sellPrice: 10, quantity: 100 });
    const customer = seedCustomer({ shopId: 'shop_1', balance: 20, creditLimit: 0 });
    const res = mockRes();

    await SaleController.create(
      reqFor({
        items: [{ productId: product.id, quantity: 3 }],
        paymentMethod: 'CREDIT',
        amountPaid: 0,
        customerId: customer.id,
      }),
      res,
    );

    expect(res.statusCode).toBe(201);
    expect(res.body.data.amountPaid).toBe(0);
    expect(res.body.data.customerBalance).toBe(50);
  });

  it('returns 422 CREDIT_LIMIT_EXCEEDED with the numbers, not a silent success', async () => {
    seedShop({ id: 'shop_1', currencySymbol: 'E' });
    const product = seedProduct({ shopId: 'shop_1', sellPrice: 10, quantity: 100 });
    const customer = seedCustomer({ shopId: 'shop_1', balance: 80, creditLimit: 100 });
    const res = mockRes();

    await SaleController.create(
      reqFor({
        items: [{ productId: product.id, quantity: 3 }], // 30 → would be 110 > 100
        paymentMethod: 'CREDIT',
        amountPaid: 0,
        customerId: customer.id,
      }),
      res,
    );

    expect(res.statusCode).toBe(422);
    expect(res.body.success).toBe(false);
    expect(res.body.code).toBe('CREDIT_LIMIT_EXCEEDED');
    expect(res.body.message).toMatch(/Credit limit exceeded/);
    expect(res.body.meta).toMatchObject({
      requiresOverride: false,
      creditLimit: 100,
      currentBalance: 80,
      attemptedBalance: 110,
    });

    // Nothing committed: no sale, no ledger entry, stock untouched.
    expect(table('sale')).toHaveLength(0);
    expect(table('customerCredit')).toHaveLength(0);
    expect(table('product').find((p) => p.id === product.id)!.quantity).toBe(100);
  });

  it('returns 400 (not 500) when a credit sale reaches the service with no customer', async () => {
    seedShop({ id: 'shop_1' });
    const product = seedProduct({ shopId: 'shop_1', sellPrice: 10, quantity: 100 });
    const res = mockRes();

    await SaleController.create(
      reqFor({
        items: [{ productId: product.id, quantity: 1 }],
        paymentMethod: 'CREDIT',
        amountPaid: 0,
      }),
      res,
    );

    expect(res.statusCode).toBe(400);
    expect(res.body.message).toMatch(/customer is required for credit/i);
    expect(table('sale')).toHaveLength(0);
  });
});

describe('SaleController.create — customer ownership', () => {
  const paidMethods = ['CASH', 'CARD', 'MOMO', 'EMALI', 'MIXED'];
  const methods = [...paidMethods, 'CREDIT'];
  const snapshot = () => structuredClone({
    sales: table('sale'), items: table('saleItem'), products: table('product'),
    logs: table('stockLog'), customers: table('customer'), ledger: table('customerCredit'),
    shops: table('shop'), sessions: table('cashSession'),
  });

  it.each(methods.flatMap(method => ['foreign', 'missing'].map(kind => [method, kind]))) (
    'rejects %s with a %s customer without changing any sale state', async (paymentMethod, kind) => {
      const product = seedProduct({ shopId: 'shop_1', quantity: 10, sellPrice: 20 });
      seedCustomer({ shopId: 'shop_1', balance: 40 });
      const foreignShop = seedShop({ id: 'foreign-shop' });
      const foreign = seedCustomer({ shopId: foreignShop.id, name: 'Private customer', balance: 70 });
      const before = snapshot();
      const res = mockRes();
      await SaleController.create(reqFor({
        paymentMethod, customerId: kind === 'foreign' ? foreign.id : 'nonexistent',
        items: [{ productId: product.id, quantity: 2 }], amountPaid: 40,
      }), res);
      expect(res.statusCode).toBe(404);
      expect(res.body.message).toBe('Customer not found');
      expect(JSON.stringify(res.body)).not.toContain(foreign.name);
      expect(snapshot()).toEqual(before);
    },
  );

  it.each(paidMethods.flatMap(method => [true, false].map(attached => [method, attached] as const)))(
    'accepts %s with same-shop customer attached=%s', async (paymentMethod, attached) => {
      const product = seedProduct({ shopId: 'shop_1', quantity: 10, sellPrice: 20 });
      const customer = seedCustomer({ shopId: 'shop_1', balance: 40 });
      const res = mockRes();
      await SaleController.create(reqFor({
        paymentMethod, ...(attached ? { customerId: customer.id } : {}),
        items: [{ productId: product.id, quantity: 2 }], amountPaid: 40,
      }), res);
      expect(res.statusCode).toBe(201);
      expect(table('sale')).toHaveLength(1);
      expect(table('sale')[0].customerId ?? null).toBe(attached ? customer.id : null);
      expect(table('product')[0].quantity).toBe(8);
      expect(table('stockLog')).toHaveLength(1);
      expect(table('customer')[0].balance).toBe(40);
      expect(table('customerCredit')).toHaveLength(0);
    },
  );

  it('requires a customer for CREDIT without writing anything', async () => {
    const product = seedProduct({ shopId: 'shop_1', quantity: 10, sellPrice: 20 });
    const before = snapshot();
    const res = mockRes();
    await SaleController.create(reqFor({
      paymentMethod: 'CREDIT', items: [{ productId: product.id, quantity: 2 }], amountPaid: 0,
    }), res);
    expect(res.statusCode).toBe(400);
    expect(snapshot()).toEqual(before);
  });
});

describe('SaleController.create — excessive discounts', () => {
  beforeEach(() => { seedUser({ id: 'user_1', canDiscount: true }); });
  it.each([[100, 0], [0, 100], [4, 7]])('returns a clear 400 for line=%s cart=%s', async (line, cart) => {
    const product = seedProduct({ shopId: 'shop_1', sellPrice: 10, quantity: 10 });
    const customer = seedCustomer({ shopId: 'shop_1', balance: 25 });
    const before = structuredClone(['sale', 'saleItem', 'product', 'stockLog', 'customer', 'customerCredit'].map(n => table(n as any)));
    const res = mockRes();
    const { value, error } = createSaleSchema.validate({
      items: [{ productId: product.id, quantity: 1, discount: line }],
      discount: cart, paymentMethod: 'CREDIT', customerId: customer.id, amountPaid: 0,
    });
    expect(error).toBeUndefined();
    await SaleController.create(reqFor(value), res);
    expect(res.statusCode).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.message).toMatch(/discount.*cannot exceed/i);
    expect(['sale', 'saleItem', 'product', 'stockLog', 'customer', 'customerCredit'].map(n => table(n as any))).toEqual(before);
  });
});


describe('SaleController.create — discount permission', () => {
  it.each([true, false])('returns a clear 403 for line/cart discounts (line=%s)', async line => {
    seedUser({ id: 'user_1', canDiscount: false });
    const product = seedProduct({ sellPrice: 10, quantity: 10 });
    const res = mockRes();
    await SaleController.create(reqFor({
      userId: undefined, canDiscount: true, role: 'OWNER',
      items: [{ productId: product.id, quantity: 1, discount: line ? 1 : 0 }],
      discount: line ? 0 : 1, paymentMethod: 'CASH', amountPaid: 10,
    }), res);
    expect(res.statusCode).toBe(403);
    expect(res.body.message).toBe('You do not have permission to apply discounts');
    expect(table('sale')).toHaveLength(0);
    expect(table('product')[0].quantity).toBe(10);
  });
});
