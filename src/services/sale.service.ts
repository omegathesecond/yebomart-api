import { DeviceConflict } from "./device-mutation.service";
import { lockSale } from "./return-entitlement";
import { prisma } from "@config/prisma";
import { Prisma, PaymentMethod, SaleStatus, type RestaurantTicket } from "@prisma/client";
import { paginate, paginationMeta } from "@utils/pagination";
import { computeTax } from "@utils/tax";
import { ShopService } from "./shop.service";
import { CashSessionService } from "./cashSession.service";
import {
  applyCustomerCredit,
  lockCustomerCredit,
  creditBalanceChange,
} from "./customerCredit.service";

/**
 * Is `err` a Prisma unique-constraint violation (P2002) on a constraint that
 * involves `field`? Sale now has TWO unique constraints that can both raise
 * P2002 from create() — @@unique([shopId, localId]) and
 * @@unique([shopId, receiptNumber]) — so we must distinguish them by the
 * offending column. `meta.target` is either the field-name array (Prisma's
 * default) or the constraint name string (e.g. "Sale_shopId_receiptNumber_key"),
 * both of which contain the field name, so a substring check is robust to either.
 */
function isUniqueViolationOn(err: unknown, field: string): boolean {
  if (
    !(err instanceof Prisma.PrismaClientKnownRequestError) ||
    err.code !== "P2002"
  ) {
    return false;
  }
  const target = (err.meta as { target?: unknown } | undefined)?.target;
  if (Array.isArray(target))
    return target.some((t) => String(t).includes(field));
  return String(target ?? "").includes(field);
}

export class CreditTenderError extends Error {}
export class SaleDiscountError extends Error {}
export class SaleDiscountPermissionError extends Error {}

/** Validate against authoritative values without rounding away an excess. */
function validateDiscount(
  discount: number,
  maximum: Prisma.Decimal,
  label: string,
): void {
  if (!Number.isFinite(discount) || discount < 0) {
    throw new SaleDiscountError(
      `${label} must be a finite, non-negative amount`,
    );
  }
  if (maximum.lessThan(discount)) {
    throw new SaleDiscountError(`${label} cannot exceed ${maximum.toString()}`);
  }
}

interface SaleItemInput {
  productId: string;
  quantity: number;
  discount?: number;
}

interface CreateSaleInput {
  quote?: {
    prices: Record<string, number>;
    taxRate: number;
    taxInclusive: boolean;
  };
  shopId: string;
  userId?: string;
  customerId?: string | null;
  items: SaleItemInput[];
  paymentMethod: PaymentMethod;
  amountPaid: number;
  discount?: number;
  localId?: string;
  offlineAt?: Date;
}

interface ListSalesParams {
  shopId: string;
  page?: number;
  limit?: number;
  status?: SaleStatus;
  paymentMethod?: PaymentMethod;
  startDate?: Date;
  endDate?: Date;
  userId?: string;
}

export class SaleService {
  /**
   * Create a new sale
   */
  static async create(input: CreateSaleInput, paidTicket?: RestaurantTicket) {
    // A pay-later sale books the full price as debt. Never discard a payment,
    // including when a device retries a previously committed localId.
    const isCredit = input.paymentMethod === "CREDIT";
    const validateTender = () => {
      if (isCredit && input.amountPaid !== 0) {
        throw new CreditTenderError(
          "Pay-later requires zero paid at checkout. Check any payment received before retrying.",
        );
      }
    };

    // Both a retry and the loser of a concurrent insert must match the same
    // receipt. Compare submitted sale terms, never today's prices or stock.
    const replay = async () => {
      const existing = await prisma.sale.findFirst({
        where: { shopId: input.shopId, localId: input.localId },
        include: { items: true },
      });
      if (!existing) return null;
      validateTender();
      // A signed-in cashier may have posted an online order just before
      // the payment reconciler. Only the restaurant service supplies a
      // database ticket outside the POS payload. Never reassign the sale.
      const confirmingOnline = paidTicket !== undefined &&
        input.userId === undefined && input.paymentMethod === "CARD" &&
        input.localId === "restaurant:" + paidTicket.id &&
        paidTicket.shopId === input.shopId && paidTicket.status !== "CANCELLED" &&
        paidTicket.paymentMethod === "ONLINE" && paidTicket.paymentStatus === "PAID" &&
        !!paidTicket.checkoutId && !!paidTicket.chargeId &&
        (paidTicket.saleId === null || paidTicket.saleId === existing.id) &&
        existing.status === "COMPLETED" && existing.totalAmount === paidTicket.totalMinor / 100 &&
        existing.totalAmount === input.amountPaid && !!input.quote &&
        existing.items.every(line => line.unitPrice === input.quote!.prices[line.productId]);
      const lines = new Map(existing.items.map(item => [item.productId, item]));
      const sameBasket = input.items.length === existing.items.length &&
        input.items.every(item => {
          const line = lines.get(item.productId);
          return line && lines.delete(item.productId) &&
            line.quantity === item.quantity && line.discount === (item.discount ?? 0);
        });
      if (!sameBasket ||
          (paidTicket ? !confirmingOnline : (existing.userId ?? null) !== (input.userId ?? null)) ||
          (existing.customerId ?? null) !== (input.customerId ?? null) ||
          existing.paymentMethod !== input.paymentMethod ||
          existing.amountPaid !== input.amountPaid ||
          existing.discount !== (input.discount ?? 0)) {
        throw new DeviceConflict(
          "This sale ID was already used with different details. Check the original receipt before retrying.",
        );
      }
      return existing;
    };
    if (input.localId) {
      const existing = await replay();
      if (existing) return existing;
    }

    // A missing userId denotes the authenticated shop owner (the controller
    // derives it from auth, never from the request body). Staff permissions and
    // roles must be current: a login token can outlive a permission change.
    if (
      (input.discount ?? 0) !== 0 ||
      input.items.some((item) => (item.discount ?? 0) !== 0)
    ) {
      if (input.userId) {
        const staff = await prisma.user.findFirst({
          where: { id: input.userId, shopId: input.shopId, isActive: true },
          select: { role: true, canDiscount: true },
        });
        if (
          !staff ||
          !(
            staff.role === "OWNER" ||
            staff.role === "MANAGER" ||
            staff.canDiscount
          )
        ) {
          throw new SaleDiscountPermissionError(
            "You do not have permission to apply discounts",
          );
        }
      }
    }

    // Get all products
    const productIds = input.items.map((item) => item.productId);
    const products = await prisma.product.findMany({
      where: {
        id: { in: productIds },
        shopId: input.shopId,
        isActive: true,
      },
    });

    if (products.length !== productIds.length) {
      throw new Error("One or more products not found");
    }

    for (const product of products) {
      if ((product.attributes as any)?.catalogueGtin && product.sellPrice <= 0)
        throw new Error(`Set a selling price for ${product.name} in Products before selling it.`);
    }
    const productMap = new Map(products.map((p) => [p.id, p]));

    if (input.quote) {
      if (
        !Number.isFinite(input.quote.taxRate) ||
        input.quote.taxRate < 0 ||
        input.quote.taxRate > 100 ||
        productIds.some(
          (id) =>
            !Number.isFinite(input.quote!.prices[id]) ||
            input.quote!.prices[id] < 0,
        )
      )
        throw new Error("Invalid stored restaurant quote");
    }
    // Calculate totals
    let subtotalValue = new Prisma.Decimal(0);
    const saleItems: Prisma.SaleItemCreateWithoutSaleInput[] = [];

    for (const item of input.items) {
      const product = productMap.get(item.productId)!;

      // NOTE: stock availability is NOT checked here. This read is outside the
      // transaction and therefore stale — checking it here would be a
      // check-then-act race (two concurrent sales both pass, both decrement).
      // The authoritative, race-proof check is the atomic guarded decrement
      // inside the $transaction below.

      const itemDiscount = item.discount ?? 0;
      const extendedPrice = new Prisma.Decimal(
        input.quote ? input.quote.prices[product.id] : product.sellPrice,
      ).times(item.quantity);
      validateDiscount(
        itemDiscount,
        extendedPrice,
        `Line discount for ${product.name}`,
      );
      const itemTotal = extendedPrice.minus(itemDiscount);

      subtotalValue = subtotalValue.plus(itemTotal);

      saleItems.push({
        product: { connect: { id: item.productId } },
        productName: product.name,
        quantity: item.quantity,
        unitPrice: input.quote
          ? input.quote.prices[product.id]
          : product.sellPrice,
        costPrice: product.costPrice,
        costKnown:
          (product.attributes as Record<string, unknown> | null)?.costStatus !==
          "unknown",
        discount: itemDiscount,
        totalPrice: itemTotal.toNumber(),
      });
    }

    const discount = input.discount ?? 0;
    validateDiscount(discount, subtotalValue, "Cart discount");
    const subtotal = subtotalValue.toNumber();

    // VAT. The shop's tax config is authoritative — the client computes the
    // same figure for display, but we recompute here so the persisted Sale.tax
    // and totalAmount can't be spoofed by the request body. Existing shops
    // default to taxRate 0 → tax 0, total = subtotal - discount (unchanged).
    const shop = await prisma.shop.findUnique({
      where: { id: input.shopId },
      // currencySymbol is only needed to format the credit-limit rejection
      // message, but it's free to fetch alongside the tax config.
      select: { taxRate: true, taxInclusive: true, currencySymbol: true },
    });
    if (!shop) {
      throw new Error("Shop not found");
    }
    const { tax, total: totalAmount } = computeTax(subtotal, discount, {
      taxRate: input.quote?.taxRate ?? shop.taxRate,
      taxInclusive: input.quote?.taxInclusive ?? shop.taxInclusive,
    });
    // A pay-later sale has to land on someone's book. Reject up front (the Joi
    // schema also enforces this) rather than silently posting an unattributable
    // credit sale.
    if (isCredit && !input.customerId) {
      throw new Error("A customer is required for credit (pay-later) sales");
    }

    const { amountPaid } = input;
    const change = isCredit ? 0 : amountPaid - totalAmount;

    if (change < 0) {
      throw new Error(
        `Insufficient payment. Required: ${totalAmount}, Received: ${input.amountPaid}`,
      );
    }

    // Create sale and decrement stock in a transaction.
    //
    // The whole transaction is wrapped in a retry loop for ONE reason: receipt
    // numbers are minted from a per-shop daily count, and two concurrent sales
    // can compute the same number. The @@unique([shopId, receiptNumber])
    // constraint turns that collision into a P2002 on insert; we catch it,
    // re-run the transaction (which recomputes the count — now including the
    // winner — and so advances to the next number), and try again. A failed
    // statement aborts the whole Postgres transaction, so the retry MUST be at
    // the transaction boundary, not inside it.
    const MAX_RECEIPT_RETRIES = 5;
    let sale;
    for (let attempt = 0; ; attempt++) {
      try {
        sale = await prisma.$transaction(async (tx) => {
          // Take the till lock before product writes, matching cash refunds.
          // No open till (including a close that won the lock) means an
          // explicitly unassigned sale; opening a till is not mandatory.
          const cashSessionId =
            input.paymentMethod === "CASH"
              ? await CashSessionService.lockOpenSessionId(tx, input.shopId)
              : null;
          // Lock before stock/sale writes: customer foreign-key KEY SHARE locks
          // must not be upgraded concurrently to FOR UPDATE later in the sale.
          if (isCredit) {
            await lockCustomerCredit(tx, {
              customerId: input.customerId!,
              shopId: input.shopId,
            });
          }
          // Generate receipt number (e.g., RCP-240212-0001)
          const today = new Date();
          const dateStr = today.toISOString().slice(2, 10).replace(/-/g, ""); // YYMMDD

          // Get count of sales today for this shop
          const startOfDay = new Date(today);
          startOfDay.setHours(0, 0, 0, 0);
          const endOfDay = new Date(today);
          endOfDay.setHours(23, 59, 59, 999);

          const todaySalesCount = await tx.sale.count({
            where: {
              shopId: input.shopId,
              createdAt: {
                gte: startOfDay,
                lte: endOfDay,
              },
            },
          });

          const receiptNumber = `RCP-${dateStr}-${String(
            todaySalesCount + 1,
          ).padStart(4, "0")}`;

          // Validate customer ownership for every payment method before any write.
          if (input.customerId != null) {
            const customer = await tx.customer.findFirst({
              where: { id: input.customerId, shopId: input.shopId },
              select: { id: true },
            });
            if (!customer) throw new Error("Customer not found");
          }

          validateTender();

          // Decrement stock FIRST with an atomic, guarded write so an oversell
          // can never even create the sale. Doing this before tx.sale.create
          // means a stock shortfall throws before any Sale/SaleItem rows exist,
          // and the transaction rolls back cleanly.
          const stockLogData: Prisma.StockLogCreateManyInput[] = [];
          for (const item of input.items) {
            const product = productMap.get(item.productId)!;
            if (!product.trackStock) continue;

            // Atomic conditional decrement: updateMany lets us put the
            // `quantity >= qty` guard in the WHERE (update() only accepts unique
            // fields) and tells us how many rows it touched. count === 0 means
            // another concurrent sale already took the stock — fail loudly, NO
            // silent partial sale. There is no stale read here: the guard is
            // evaluated against the row's CURRENT committed value.
            const res = await tx.product.updateMany({
              where: {
                id: item.productId,
                shopId: input.shopId,
                trackStock: true,
                quantity: { gte: item.quantity },
              },
              data: { quantity: { decrement: item.quantity } },
            });

            if (res.count === 0) {
              // Re-read the live quantity purely for an accurate error message.
              const live = await tx.product.findUnique({
                where: { id: item.productId },
                select: { quantity: true },
              });
              throw new Error(
                `Insufficient stock for ${product.name}. Available: ${
                  live?.quantity ?? 0
                }`,
              );
            }

            // Re-read the post-decrement quantity for the stock-log snapshot.
            const updated = await tx.product.findUnique({
              where: { id: item.productId },
              select: { quantity: true },
            });
            const newQty = updated!.quantity;

            stockLogData.push({
              shopId: input.shopId,
              productId: item.productId,
              userId: input.userId,
              type: "SALE",
              quantity: -item.quantity,
              previousQty: newQty + item.quantity,
              newQty,
              // reference (sale.id) is filled in after the sale is created.
              reference: "",
            });
          }

          // Create sale (stock already reserved atomically above).
          const sale = await tx.sale.create({
            data: {
              shopId: input.shopId,
              userId: input.userId,
              customerId: input.customerId || undefined,
              cashSessionId: cashSessionId || undefined,
              receiptNumber,
              subtotal,
              discount,
              tax,
              totalAmount,
              paymentMethod: input.paymentMethod,
              amountPaid,
              change,
              status: "COMPLETED",
              localId: input.localId,
              offlineAt: input.offlineAt,
              syncedAt: new Date(),
              items: {
                create: saleItems,
              },
            },
            include: {
              items: true,
            },
          });

          // Now that we have the sale id, write the stock logs.
          for (const log of stockLogData) {
            await tx.stockLog.create({ data: { ...log, reference: sale.id } });
          }

          // Credit sale: book it to the customer's ledger. Same effect as
          // CustomerController.addCredit, but committed atomically with the sale
          // so stock, the sale row, the ledger entry and the balance can never
          // drift apart. Stock was still decremented above — a credit sale draws
          // down inventory exactly like a paid one.
          let customerBalance: number | undefined;
          if (isCredit) {
            const credit = await applyCustomerCredit(
              tx,
              {
                shopId: input.shopId,
                customerId: input.customerId!,
                type: "PURCHASE",
                amount: totalAmount,
                saleId: sale.id,
                userId: input.userId,
                note: `Credit sale ${sale.receiptNumber}`,
              },
              { currencySymbol: shop.currencySymbol },
            );
            customerBalance = credit.newBalance;
          }

          // customerBalance rides along on the sale so the POS receipt can print
          // the customer's new outstanding balance. undefined for non-credit.
          return { ...sale, customerBalance };
        });
        break; // committed successfully
      } catch (err) {
        // Race-proof idempotency backstop: two in-flight replays of the same
        // localId — the loser hits the @@unique([shopId, localId]) constraint.
        // Return the winner's committed sale instead of surfacing a 500.
        if (input.localId && isUniqueViolationOn(err, "localId")) {
          const existing = await replay();
          if (existing) return existing;
        }

        // Receipt-number collision under concurrency: the @@unique([shopId,
        // receiptNumber]) constraint fired. Retry the whole transaction — the
        // recomputed count now includes the winner, so we advance to the next
        // number. Bounded so a genuine, persistent fault can't spin forever.
        if (
          isUniqueViolationOn(err, "receiptNumber") &&
          attempt < MAX_RECEIPT_RETRIES
        ) {
          continue;
        }

        throw err;
      }
    }

    // Increment usage counter
    await ShopService.incrementUsage(input.shopId, "transaction");

    return sale;
  }

  /**
   * List sales with filtering and pagination
   */
  static async list(params: ListSalesParams) {
    const { skip, take, page, limit } = paginate(params);

    const where: Prisma.SaleWhereInput = {
      shopId: params.shopId,
    };

    if (params.status) {
      where.status = params.status;
    }

    if (params.paymentMethod) {
      where.paymentMethod = params.paymentMethod;
    }

    if (params.userId) {
      where.userId = params.userId;
    }

    if (params.startDate || params.endDate) {
      where.createdAt = {};
      if (params.startDate) {
        where.createdAt.gte = params.startDate;
      }
      if (params.endDate) {
        where.createdAt.lte = params.endDate;
      }
    }

    const [sales, total] = await Promise.all([
      prisma.sale.findMany({
        where,
        skip,
        take,
        orderBy: { createdAt: "desc" },
        include: {
          items: {
            select: {
              id: true,
              productName: true,
              quantity: true,
              unitPrice: true,
              totalPrice: true,
            },
          },
          user: {
            select: { id: true, name: true },
          },
        },
      }),
      prisma.sale.count({ where }),
    ]);

    return {
      sales,
      ...paginationMeta(total, page, limit),
    };
  }

  /**
   * Get sale by ID
   */
  static async getById(saleId: string, shopId: string) {
    const sale = await prisma.sale.findFirst({
      where: {
        id: saleId,
        shopId,
      },
      include: {
        items: {
          include: {
            product: {
              select: { id: true, name: true, barcode: true },
            },
          },
        },
        user: {
          select: { id: true, name: true },
        },
      },
    });

    if (!sale) {
      throw new Error("Sale not found");
    }

    return sale;
  }

  /**
   * Get sale by receipt number
   */
  static async getByReceiptNumber(receiptNumber: string, shopId: string) {
    // Support partial match (e.g., "0001" matches "RCP-260212-0001")
    const sale = await prisma.sale.findFirst({
      where: {
        shopId,
        receiptNumber: {
          contains: receiptNumber.toUpperCase(),
          mode: "insensitive",
        },
      },
      include: {
        items: {
          include: {
            product: {
              select: { id: true, name: true, barcode: true },
            },
          },
        },
        user: {
          select: { id: true, name: true },
        },
      },
    });

    if (!sale) {
      throw new Error("Sale not found with receipt number: " + receiptNumber);
    }

    return sale;
  }

  /**
   * Void a sale
   */
  static async voidSale(
    saleId: string,
    shopId: string,
    userId: string | undefined,
    reason: string,
  ) {
    const updatedSale = await prisma.$transaction(async (tx) => {
      // Drawer membership/payment method are immutable. Read them before taking
      // locks so all cash writers follow till -> sale -> product ordering.
      const membership = await tx.sale.findFirst({
        where: { id: saleId, shopId },
        select: { paymentMethod: true, cashSessionId: true },
      });
      if (!membership) throw new Error("Sale not found");
      if (membership.paymentMethod === "CASH" && membership.cashSessionId) {
        await CashSessionService.lockOpenSessionId(
          tx,
          shopId,
          membership.cashSessionId,
        );
      }
      await lockSale(tx, saleId);
      // Compare-and-set takes the sale row lock before any financial/stock writes.
      // A concurrent void waits, then fails this predicate after the winner commits.
      const claimed = await tx.sale.updateMany({
        where: { id: saleId, shopId, status: "COMPLETED" },
        data: { status: "VOIDED", voidReason: reason },
      });
      if (claimed.count !== 1)
        throw new Error("Sale not found or already voided");

      const sale = await tx.sale.findFirst({
        where: { id: saleId, shopId },
        include: { items: true },
      });
      if (!sale) throw new Error("Sale not found");

      const returns = await tx.return.findMany({
        where: { saleId, shopId },
        include: { items: true },
      });
      // Status alone is insufficient: a completed return can later be rejected.
      // Retain the processing/restocking evidence when deciding eligibility.
      if (
        returns.some(
          (entry) =>
            entry.status !== "REJECTED" ||
            entry.processedAt != null ||
            entry.items.some((item) => item.restocked),
        )
      ) {
        throw new Error(
          "Cannot void a sale with an active or previously processed return",
        );
      }

      if (sale.paymentMethod === "CREDIT") {
        const entries = await tx.customerCredit.findMany({
          where: { saleId, shopId },
        });
        const purchases = entries.filter((entry) => entry.type === "PURCHASE");
        // Never guess debt from the sale total or erase repayments. Reverse only
        // the actual booked purchase, and reject ambiguous/corrected history.
        if (
          purchases.length !== 1 ||
          entries.some(
            (entry) => entry.type === "REFUND" || entry.type === "ADJUSTMENT",
          )
        ) {
          throw new Error(
            "Cannot void credit sale with missing or incompatible credit history",
          );
        }
        const purchase = purchases[0];
        if (
          purchase.customerId !== sale.customerId ||
          !Number.isFinite(purchase.amount) ||
          purchase.amount <= 0
        ) {
          throw new Error("Cannot void credit sale with invalid booked debt");
        }
        const amount = -creditBalanceChange("PURCHASE", purchase.amount);
        await tx.customerCredit.create({
          data: {
            shopId,
            customerId: purchase.customerId,
            saleId,
            userId,
            type: "ADJUSTMENT",
            amount,
            note: `Void credit sale ${
              sale.receiptNumber || saleId
            }; reversal of ${purchase.id}: ${reason}`,
          },
        });
        await tx.customer.update({
          where: { id: purchase.customerId },
          data: {
            balance: { increment: creditBalanceChange("ADJUSTMENT", amount) },
          },
        });
      }

      for (const item of sale.items) {
        const product = await tx.product.findUnique({
          where: { id: item.productId },
        });
        if (product?.trackStock) {
          const restored = await tx.product.update({
            where: { id: item.productId },
            data: { quantity: { increment: item.quantity } },
          });
          await tx.stockLog.create({
            data: {
              shopId,
              productId: item.productId,
              userId,
              type: "RETURN",
              quantity: item.quantity,
              previousQty: restored.quantity - item.quantity,
              newQty: restored.quantity,
              reference: saleId,
              note: `Voided: ${reason}`,
            },
          });
        }
      }
      return sale;
    });

    return updatedSale;
  }

  /**
   * Get daily summary
   */
  static async getDailySummary(shopId: string, date?: Date) {
    const targetDate = date || new Date();
    const startOfDay = new Date(
      targetDate.getFullYear(),
      targetDate.getMonth(),
      targetDate.getDate(),
    );
    const endOfDay = new Date(startOfDay);
    endOfDay.setDate(endOfDay.getDate() + 1);

    const [sales, salesByMethod, topProducts] = await Promise.all([
      // Total sales
      prisma.sale.aggregate({
        where: {
          shopId,
          status: "COMPLETED",
          createdAt: { gte: startOfDay, lt: endOfDay },
        },
        _sum: { totalAmount: true, discount: true },
        _count: true,
        _avg: { totalAmount: true },
      }),

      // Sales by payment method
      prisma.sale.groupBy({
        by: ["paymentMethod"],
        where: {
          shopId,
          status: "COMPLETED",
          createdAt: { gte: startOfDay, lt: endOfDay },
        },
        _sum: { totalAmount: true },
        _count: true,
      }),

      // Top products
      prisma.saleItem.groupBy({
        by: ["productId", "productName"],
        where: {
          sale: {
            shopId,
            status: "COMPLETED",
            createdAt: { gte: startOfDay, lt: endOfDay },
          },
        },
        _sum: { quantity: true, totalPrice: true },
        orderBy: { _sum: { quantity: "desc" } },
        take: 10,
      }),
    ]);

    // Calculate profit
    const saleItems = await prisma.saleItem.findMany({
      where: {
        sale: {
          shopId,
          status: "COMPLETED",
          createdAt: { gte: startOfDay, lt: endOfDay },
        },
      },
      select: { quantity: true, costPrice: true, totalPrice: true },
    });

    let totalCost = 0;
    let totalRevenue = 0;
    for (const item of saleItems) {
      totalCost += item.costPrice * item.quantity;
      totalRevenue += item.totalPrice;
    }

    return {
      date: startOfDay,
      totalSales: sales._sum.totalAmount || 0,
      totalTransactions: sales._count,
      averageBasket: sales._avg.totalAmount || 0,
      totalDiscount: sales._sum.discount || 0,
      totalCost,
      grossProfit: totalRevenue - totalCost,
      byPaymentMethod: salesByMethod.map((m) => ({
        method: m.paymentMethod,
        total: m._sum.totalAmount || 0,
        count: m._count,
      })),
      topProducts: topProducts.map((p) => ({
        id: p.productId,
        name: p.productName,
        quantity: p._sum.quantity || 0,
        revenue: p._sum.totalPrice || 0,
      })),
    };
  }
}
