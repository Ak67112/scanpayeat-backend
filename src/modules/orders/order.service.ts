import { prisma } from '../../config/database';
import {
  razorpayClient,
  getRazorpayClient,
  getActiveGatewayCredentials,
  getRazorpayClientForShop,
} from '../../config/razorpay';
import { env } from '../../config/env';
import { AppError } from '../../middleware/error.middleware';
import { CheckoutDto, UpdateOrderStatusDto, CreateOrderReviewDto, ManualPosOrderDto } from './order.dto';
import { emitNewOrder, emitOrderStatusUpdate } from '../../socket/socket.server';
import { OrderStatus, PaymentStatus, Prisma, UserRole } from '@prisma/client';
import { walletService } from '../wallets/wallet.service';
import { generateDailyToken } from '../../utils/tokenGenerator';
import { resolveShopBranch } from '../../utils/branchHelper';
import { offerService } from '../enhancements/offer.service';
import {
  calculateOrderBill,
  calculateDiscountAmount,
  round2,
  sanitizeNote,
  validateAndPriceCustomizations,
} from '../../utils/pricing';

/**
 * Helper to check whether a coupon is applicable for a specific shop
 * Supports Global, State-wide, District-wide, Single-Store, and Multi-Store selections.
 */
export function isCouponValidForShop(
  coupon: any,
  shop: { id: number; state?: string | null; district?: string | null }
): { valid: boolean; reason?: string } {
  if (!coupon.isActive) {
    return { valid: false, reason: 'Coupon is no longer active' };
  }
  if (coupon.expiresAt && new Date(coupon.expiresAt) < new Date()) {
    return { valid: false, reason: 'Coupon has expired' };
  }

  // 1. If explicit selective multi-shop array is set
  if (Array.isArray(coupon.applicableShopIds) && coupon.applicableShopIds.length > 0) {
    if (coupon.applicableShopIds.includes(shop.id)) {
      return { valid: true };
    }
    return {
      valid: false,
      reason: `Coupon '${coupon.code}' is only valid at selected partner restaurants`,
    };
  }

  // 2. If single shopId is set
  if (coupon.shopId) {
    if (coupon.shopId === shop.id) {
      return { valid: true };
    }
    return {
      valid: false,
      reason: `Coupon '${coupon.code}' is exclusive to another restaurant and cannot be applied here`,
    };
  }

  // 3. If targetDistrict is set
  if (coupon.targetDistrict && coupon.targetDistrict.trim()) {
    if (
      shop.district &&
      shop.district.trim().toLowerCase() === coupon.targetDistrict.trim().toLowerCase()
    ) {
      return { valid: true };
    }
    return {
      valid: false,
      reason: `Coupon '${coupon.code}' is valid only for restaurants in ${coupon.targetDistrict}`,
    };
  }

  // 4. If targetState is set
  if (coupon.targetState && coupon.targetState.trim()) {
    if (
      shop.state &&
      shop.state.trim().toLowerCase() === coupon.targetState.trim().toLowerCase()
    ) {
      return { valid: true };
    }
    return {
      valid: false,
      reason: `Coupon '${coupon.code}' is valid only for restaurants in ${coupon.targetState}`,
    };
  }

  // 5. Global platform coupon
  return { valid: true };
}

export class OrderService {
  /**
   * Checkout Flow:
   * 1. Re-read all products from DB (never trust frontend prices)
   * 1.5. Validate Shopkeeper Wallet balance and QR ordering status
   * 2. Verify all products belong to the specified shop and are available
   * 3. Calculate subtotal & total
   * 4. Create pending order & order_item snapshots
   * 5. Create Razorpay order & pending Payment record
   */
  async checkout(dto: CheckoutDto, customer?: { id: number; email: string; name?: string }) {
    // 1. Resolve Shop
    const shop = await prisma.shop.findFirst({
      where: {
        ...(dto.shopId ? { id: dto.shopId } : {}),
        ...(dto.shopSlug
          ? {
              OR: [
                { slug: dto.shopSlug.toLowerCase() },
                { subdomain: dto.shopSlug.toLowerCase() },
              ],
            }
          : {}),
      },
    });

    if (!shop || !shop.isActive) {
      throw new AppError('The requested shop is not available for orders.', 404);
    }

    if (!shop.isOrderingEnabled) {
      throw new AppError(
        'Online ordering is currently turned off by the kitchen. Please check back shortly.',
        400
      );
    }

    const branch = await resolveShopBranch(shop.id, dto.branchId, false);
    if (!branch.isOrderingEnabled) {
      throw new AppError(
        'Online ordering is currently turned off for this branch. Please check back shortly.',
        400
      );
    }

    const orderType = dto.orderType === 'TAKEAWAY' ? 'TAKEAWAY' : 'DINE_IN';
    if (!branch.hasDining && !branch.hasTakeaway) {
      throw new AppError('Ordering is currently disabled by this branch.', 400);
    }
    if (orderType === 'TAKEAWAY' && !branch.hasTakeaway) {
      throw new AppError('Takeaway ordering is currently disabled by this branch.', 400);
    }
    if (orderType === 'DINE_IN' && !branch.hasDining) {
      throw new AppError('Dine-in ordering is currently disabled by this branch.', 400);
    }

    const normalizedTableNumber =
      orderType === 'DINE_IN' && branch.hasDining && dto.tableNumber && String(dto.tableNumber).trim()
        ? String(dto.tableNumber).trim()
        : null;

    // 1.5 Strict Wallet & QR Payment check (fails if QR disabled or balance < minWalletLimit)
    await walletService.checkQrPaymentAllowed(shop.id);

    // 2. Fetch and Validate Products strictly from DB (including customization groups)
    const uniqueProductIds = Array.from(new Set(dto.items.map((i) => i.productId)));
    const dbProducts = await prisma.product.findMany({
      where: {
        id: { in: uniqueProductIds },
        shopId: shop.id,
      },
      include: {
        customizationGroups: {
          orderBy: { sortOrder: 'asc' },
          include: {
            group: {
              include: {
                options: { orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] },
              },
            },
          },
        },
      },
    });

    if (dbProducts.length !== uniqueProductIds.length) {
      throw new AppError(
        'One or more selected products are invalid or do not belong to this shop.',
        400
      );
    }

    // Reject mixing items from different branches
    const wrongBranchProducts = dbProducts.filter(
      (p) => p.branchId !== null && p.branchId !== branch.id
    );
    if (wrongBranchProducts.length > 0) {
      throw new AppError(
        'Items from different branches cannot be combined in a single order.',
        400
      );
    }

    // Check availability
    const unavailableProducts = dbProducts.filter((p) => !p.isAvailable);
    if (unavailableProducts.length > 0) {
      const names = unavailableProducts.map((p) => p.name).join(', ');
      throw new AppError(
        `The following items are currently sold out: ${names}. Please update your order.`,
        400
      );
    }

    // 3. Validate customizations & calculate item snapshots
    const productMap = new Map(dbProducts.map((p) => [p.id, p]));
    const billItems: Array<{
      productId: number;
      quantity: number;
      basePrice: number;
      optionsTotal: number;
      itemPackingCharge: number | null;
    }> = [];

    const snapshotItems = dto.items.map((item) => {
      const prod = productMap.get(item.productId)!;
      const activeGroups = prod.customizationGroups
        .filter((pcg) => pcg.group?.isActive)
        .map((pcg) => ({
          id: pcg.group.id,
          name: pcg.group.name,
          type: pcg.group.type as 'SINGLE' | 'MULTIPLE',
          isMandatory: pcg.group.isMandatory,
          minSelect: pcg.group.minSelect,
          maxSelect: pcg.group.maxSelect,
          options: pcg.group.options.map((opt) => ({
            id: opt.id,
            name: opt.name,
            extraPrice: Number(opt.extraPrice),
            isAvailable: opt.isAvailable,
          })),
        }));

      const custValidation = validateAndPriceCustomizations(
        activeGroups,
        item.selectedOptionIds || []
      );
      if (!custValidation.valid) {
        throw new AppError(custValidation.error || 'Invalid item customization', 400);
      }

      const basePriceNum = Number(prod.price);
      const optionsTotalNum = custValidation.optionsTotal;
      const unitPriceNum = round2(basePriceNum + optionsTotalNum);
      const lineTotalNum = round2(unitPriceNum * item.quantity);

      billItems.push({
        productId: prod.id,
        quantity: item.quantity,
        basePrice: basePriceNum,
        optionsTotal: optionsTotalNum,
        itemPackingCharge: prod.packingCharge !== null ? Number(prod.packingCharge) : null,
      });

      return {
        productId: prod.id,
        productName: prod.name,
        basePrice: new Prisma.Decimal(basePriceNum),
        optionsTotal: new Prisma.Decimal(optionsTotalNum),
        unitPrice: new Prisma.Decimal(unitPriceNum),
        quantity: item.quantity,
        lineTotal: new Prisma.Decimal(lineTotalNum),
        ...(custValidation.selectedOptions.length > 0 && {
          customizations: custValidation.selectedOptions as unknown as Prisma.InputJsonValue,
        }),
        notes: sanitizeNote(item.notes, 200),
      };
    });

    const numSubtotal = round2(
      snapshotItems.reduce((sum, i) => sum + Number(i.lineTotal), 0)
    );
    const subtotal = new Prisma.Decimal(numSubtotal);

    // 3.5 Evaluate Best Active Offer & Coupon (Subtotal -> Offer -> Coupon -> Packing -> Tax -> Total)
    const offerEval = await offerService.evaluateBestOfferForOrder(
      shop.id,
      branch.id,
      numSubtotal
    );

    let appliedOfferId: number | null = offerEval.appliedOffer?.id ?? null;
    let appliedOfferTitle: string | null = offerEval.appliedOffer?.title ?? null;

    let validatedCoupon: any = null;
    let appliedCouponCode: string | null = null;
    const discountReasons: string[] = [];

    if (offerEval.appliedOffer) {
      discountReasons.push(
        `Offer: ${offerEval.appliedOffer.title} (-₹${offerEval.appliedOffer.discountAmount})`
      );
    }

    if (dto.couponCode && dto.couponCode.trim()) {
      const cleanCode = dto.couponCode.trim().toUpperCase();
      const coupon = await prisma.coupon.findUnique({ where: { code: cleanCode } });

      if (!coupon) {
        throw new AppError('Invalid coupon code', 400);
      }
      if (!coupon.isActive) {
        throw new AppError('Invalid coupon code', 400);
      }
      const now = new Date();
      if (coupon.expiresAt && new Date(coupon.expiresAt) < now) {
        throw new AppError('This coupon has expired', 400);
      }
      if (coupon.startsAt && new Date(coupon.startsAt) > now) {
        throw new AppError('This coupon is not active yet', 400);
      }
      if (coupon.branchId && coupon.branchId !== branch.id) {
        throw new AppError('Coupon not valid at this branch', 400);
      }

      const match = isCouponValidForShop(coupon, shop);
      if (!match.valid) {
        throw new AppError('Coupon not valid at this branch', 400);
      }

      if (coupon.totalUsageLimit && coupon.usageCount >= coupon.totalUsageLimit) {
        throw new AppError('Coupon usage limit reached', 400);
      }

      if (coupon.perCustomerLimit && (customer?.id || dto.customerPhone)) {
        const phone = dto.customerPhone?.replace(/\D/g, '').slice(-10);
        const userUsageCount = await prisma.couponUsage.count({
          where: {
            couponId: coupon.id,
            status: 'APPLIED',
            OR: [
              ...(customer?.id ? [{ customerId: customer.id }] : []),
              ...(phone ? [{ customerPhone: phone }] : []),
            ],
          },
        });
        if (userUsageCount >= coupon.perCustomerLimit) {
          throw new AppError('You have already used this coupon', 400);
        }
      }

      if (numSubtotal < Number(coupon.minOrderAmount)) {
        const diff = round2(Number(coupon.minOrderAmount) - numSubtotal);
        throw new AppError(`Add ₹${diff} more to use this coupon`, 400);
      }

      validatedCoupon = coupon;
      appliedCouponCode = cleanCode;
    }

    const bill = calculateOrderBill({
      items: billItems,
      orderType,
      packingConfig: {
        enabled: branch.packingChargeEnabled,
        mode: branch.packingChargeMode as 'FIXED' | 'ITEM_WISE',
        amount: Number(branch.packingChargeAmount || 0),
        qtyRule: branch.packingChargeQtyRule as 'PER_ORDER' | 'PER_UNIT' | 'PER_LINE',
      },
      offerRule: offerEval.appliedOffer
        ? {
            discountType: offerEval.appliedOffer.discountType as 'PERCENT' | 'FIXED',
            discountValue: offerEval.appliedOffer.discountValue,
            minOrderAmount: 0,
            maxDiscount: null,
          }
        : null,
      couponRule: validatedCoupon
        ? {
            discountType: validatedCoupon.discountType as 'PERCENT' | 'FIXED',
            discountValue: Number(validatedCoupon.discountValue),
            minOrderAmount: Number(validatedCoupon.minOrderAmount),
            maxDiscount: validatedCoupon.maxDiscount !== null ? Number(validatedCoupon.maxDiscount) : null,
          }
        : null,
      gstEnabled: shop.gstEnabled,
      cgstRate: Number(shop.cgstRate ?? 2.5),
      sgstRate: Number(shop.sgstRate ?? 2.5),
    });

    if (validatedCoupon && bill.couponDiscount > 0) {
      discountReasons.push(`Coupon: ${appliedCouponCode} (-₹${bill.couponDiscount})`);
    }

    const offerDiscount = new Prisma.Decimal(bill.offerDiscount);
    const discountAmount = new Prisma.Decimal(bill.couponDiscount);
    const packingCharge = new Prisma.Decimal(bill.packingCharge);
    const discountReason = discountReasons.length > 0 ? discountReasons.join(' + ') : null;
    const totalAmount = new Prisma.Decimal(bill.totalAmount);
    const tax = new Prisma.Decimal(bill.tax);
    const taxableAmount = new Prisma.Decimal(bill.taxableAmount);
    const cgstRateVal = shop.gstEnabled ? Number(shop.cgstRate ?? 2.5) : 0;
    const sgstRateVal = shop.gstEnabled ? Number(shop.sgstRate ?? 2.5) : 0;
    const cgstRate = new Prisma.Decimal(cgstRateVal);
    const sgstRate = new Prisma.Decimal(sgstRateVal);
    const cgstAmount = new Prisma.Decimal(bill.cgstAmount);
    const sgstAmount = new Prisma.Decimal(bill.sgstAmount);

    // 4. Generate unique orderCode
    const orderCode = `ORD${Date.now()}${Math.floor(100 + Math.random() * 900)}`;

    // 5. Branch on Pay ON / OFF & Dine-In Pay-After-Meal
    const requirePay =
      dto.paymentMethod === 'COUNTER' && (orderType === 'DINE_IN' || branch.requireOnlinePayment === false)
        ? false
        : dto.paymentMethod === 'ONLINE'
        ? true
        : branch.requireOnlinePayment !== false;

    const defaultPrepMinutes = branch.defaultPrepMinutes || shop.defaultPrepMinutes || 15;
    const estimatedReadyAt = new Date(Date.now() + defaultPrepMinutes * 60 * 1000);
    const sanitizedOrderNotes = sanitizeNote(dto.notes, 200);

    // CASE A: Pay OFF / Dine-In Pay Later (Counter / Instant Token without Online Razorpay Payment)
    if (!requirePay) {
      const result = await prisma.$transaction(async (tx) => {
        // Atomic offer usage increment for limited-customer offers (T13)
        if (appliedOfferId) {
          const offerRow = await tx.offer.findUnique({ where: { id: appliedOfferId } });
          if (offerRow?.maxUsageCount !== null && offerRow?.maxUsageCount !== undefined) {
            const updatedOffer = await tx.offer.updateMany({
              where: { id: appliedOfferId, usageCount: { lt: offerRow.maxUsageCount } },
              data: { usageCount: { increment: 1 } },
            });
            if (updatedOffer.count === 0) {
              throw new AppError('Offer customer limit reached. Please refresh your cart.', 409);
            }
          } else {
            await tx.offer.update({
              where: { id: appliedOfferId },
              data: { usageCount: { increment: 1 } },
            });
          }
        }

        // Generate token immediately!
        const tokenNumber = await generateDailyToken(tx, shop.id, shop.name);

        const createdOrder = await tx.order.create({
          data: {
            orderCode,
            shopId: shop.id,
            branchId: branch.id,
            customerId: customer?.id ?? null,
            customerName: dto.customerName ?? customer?.name ?? 'Guest Customer',
            customerPhone: dto.customerPhone ?? null,
            tableNumber: normalizedTableNumber,
            orderType,
            paymentMethod: 'COUNTER',
            estimatedPrepMinutes: defaultPrepMinutes,
            estimatedReadyAt,
            tokenNumber,
            orderStatus: OrderStatus.CONFIRMED,
            paymentStatus: PaymentStatus.PENDING,
            subtotal,
            offerId: appliedOfferId,
            offerTitle: appliedOfferTitle,
            offerDiscount,
            discountAmount,
            couponCode: appliedCouponCode,
            discountReason,
            packingCharge,
            taxableAmount,
            cgstRate,
            sgstRate,
            cgstAmount,
            sgstAmount,
            tax,
            totalAmount,
            notes: sanitizedOrderNotes,
            items: {
              create: snapshotItems,
            },
          },
          include: {
            items: true,
          },
        });

        if (validatedCoupon) {
          await tx.coupon.update({
            where: { id: validatedCoupon.id },
            data: { usageCount: { increment: 1 } },
          });
          await tx.couponUsage.create({
            data: {
              couponId: validatedCoupon.id,
              orderId: createdOrder.id,
              customerId: customer?.id ?? null,
              customerPhone: dto.customerPhone?.replace(/\D/g, '').slice(-10) || null,
              status: 'APPLIED',
            },
          });
        }

        await tx.payment.create({
          data: {
            orderId: createdOrder.id,
            shopId: shop.id,
            customerId: customer?.id ?? null,
            amount: totalAmount,
            currency: 'INR',
            provider: 'COUNTER',
            status: PaymentStatus.PENDING,
          },
        });

        await tx.orderStatusHistory.create({
          data: {
            orderId: createdOrder.id,
            status: OrderStatus.CONFIRMED,
            notes: `Instant token issued (${orderType === 'TAKEAWAY' ? 'Takeaway' : normalizedTableNumber ? `Table #${normalizedTableNumber}` : 'Counter'}) — Pay at counter`,
          },
        });

        return { order: createdOrder, tokenNumber };
      }, { timeout: 15000, maxWait: 10000 });

      emitNewOrder(shop.id, {
        orderId: result.order.id,
        orderCode: result.order.orderCode,
        tokenNumber: result.tokenNumber,
        tableNumber: result.order.tableNumber,
        orderType: result.order.orderType,
        paymentMethod: 'COUNTER',
        paymentStatus: 'PENDING',
        subtotal: Number(result.order.subtotal),
        discountAmount: Number(result.order.discountAmount || 0),
        couponCode: result.order.couponCode,
        discountReason: result.order.discountReason,
        totalAmount: Number(result.order.totalAmount),
        items: result.order.items,
        createdAt: result.order.createdAt,
      });

      return {
        payRequired: false,
        orderId: result.order.id,
        orderCode: result.order.orderCode,
        tokenNumber: result.tokenNumber,
        orderType: result.order.orderType,
        tableNumber: result.order.tableNumber,
        paymentMethod: 'COUNTER',
        estimatedPrepMinutes: defaultPrepMinutes,
        estimatedReadyAt,
        order: {
          id: result.order.id,
          orderCode: result.order.orderCode,
          tokenNumber: result.tokenNumber,
          orderType: result.order.orderType,
          tableNumber: result.order.tableNumber,
          paymentMethod: 'COUNTER',
          estimatedPrepMinutes: defaultPrepMinutes,
          estimatedReadyAt,
          orderStatus: result.order.orderStatus,
          paymentStatus: result.order.paymentStatus,
          total: Number(result.order.totalAmount),
          subtotal: Number(result.order.subtotal),
          discountAmount: Number(result.order.discountAmount),
          couponCode: result.order.couponCode,
          discountReason: result.order.discountReason,
          taxableAmount: bill.taxableAmount,
          cgstRate: cgstRateVal,
          sgstRate: sgstRateVal,
          cgstAmount: bill.cgstAmount,
          sgstAmount: bill.sgstAmount,
          tax: bill.tax,
          packingCharge: bill.packingCharge,
          offerDiscount: bill.offerDiscount,
          gstEnabled: shop.gstEnabled,
          items: result.order.items,
          shop: {
            id: shop.id,
            name: shop.name,
            slug: shop.slug,
            address: shop.address,
            logoUrl: shop.logoUrl,
          },
        },
        totalAmount: Number(result.order.totalAmount),
        subtotal: Number(result.order.subtotal),
        discountAmount: Number(result.order.discountAmount),
        offerDiscount: Number(result.order.offerDiscount),
        packingCharge: Number(result.order.packingCharge),
        taxableAmount: bill.taxableAmount,
        cgstRate: cgstRateVal,
        sgstRate: sgstRateVal,
        cgstAmount: bill.cgstAmount,
        sgstAmount: bill.sgstAmount,
        tax: bill.tax,
        gstEnabled: shop.gstEnabled,
        couponCode: result.order.couponCode,
        discountReason: result.order.discountReason,
        items: result.order.items,
        shop: {
          id: shop.id,
          name: shop.name,
          slug: shop.slug,
          address: shop.address,
          logoUrl: shop.logoUrl,
        },
      };
    }

    // CASE B: Pay ON (Online Razorpay Checkout — Token created strictly AFTER payment!)
    let razorpayOrderId = `rzp_mock_${Date.now()}`;
    const amountInPaise = Math.round(bill.totalAmount * 100);

    const { client: dynamicRzpClient, keyId: activeKeyId, isShopCustom } =
      await getRazorpayClientForShop(shop.id);

    try {
      const rzpOrder = await dynamicRzpClient.orders.create({
        amount: amountInPaise,
        currency: 'INR',
        receipt: orderCode,
        notes: {
          shopId: String(shop.id),
          shopName: shop.name,
          orderCode,
          orderType,
          discountAmount: String(discountAmount),
          couponCode: appliedCouponCode || 'none',
          isShopCustomGateway: String(isShopCustom),
        },
      });
      if (rzpOrder && rzpOrder.id) {
        razorpayOrderId = rzpOrder.id;
      }
    } catch (rzpErr: any) {
      console.warn('⚠️ Razorpay order creation warning:', rzpErr.message || rzpErr);
      if (env.NODE_ENV === 'production') {
        throw new AppError('Payment gateway communication failed. Please try again.', 502);
      }
    }

    // 6. Atomically persist Order, OrderItems, and initial Payment record (tokenNumber stays null until paid)
    const { order, payment } = await prisma.$transaction(async (tx) => {
      const createdOrder = await tx.order.create({
        data: {
          orderCode,
          shopId: shop.id,
          customerId: customer?.id ?? null,
          customerName: dto.customerName ?? customer?.name ?? 'Guest Customer',
          customerPhone: dto.customerPhone ?? null,
          tableNumber: normalizedTableNumber,
          orderType,
          paymentMethod: 'ONLINE',
          estimatedPrepMinutes: defaultPrepMinutes,
          estimatedReadyAt,
          orderStatus: OrderStatus.PENDING,
          paymentStatus: PaymentStatus.PENDING,
          subtotal,
          offerId: appliedOfferId,
          offerTitle: appliedOfferTitle,
          offerDiscount,
          discountAmount,
          couponCode: appliedCouponCode,
          discountReason,
          packingCharge,
          taxableAmount,
          cgstRate,
          sgstRate,
          cgstAmount,
          sgstAmount,
          tax,
          totalAmount,
          notes: sanitizedOrderNotes,
          items: {
            create: snapshotItems,
          },
        },
        include: {
          items: true,
        },
      });

      const createdPayment = await tx.payment.create({
        data: {
          orderId: createdOrder.id,
          shopId: shop.id,
          customerId: customer?.id ?? null,
          amount: totalAmount,
          currency: 'INR',
          provider: 'RAZORPAY',
          razorpayOrderId,
          status: PaymentStatus.PENDING,
        },
      });

      return { order: createdOrder, payment: createdPayment };
    }, { timeout: 15000, maxWait: 10000 });

    return {
      payRequired: true,
      orderId: order.id,
      orderCode: order.orderCode,
      orderType: order.orderType,
      tableNumber: order.tableNumber,
      paymentMethod: 'ONLINE',
      order: {
        id: order.id,
        orderCode: order.orderCode,
        orderType: order.orderType,
        tableNumber: order.tableNumber,
        paymentMethod: 'ONLINE',
        total: Number(order.totalAmount),
        subtotal: Number(order.subtotal),
        discountAmount: Number(order.discountAmount),
        couponCode: order.couponCode,
        discountReason: order.discountReason,
        taxableAmount: bill.taxableAmount,
        cgstRate: cgstRateVal,
        sgstRate: sgstRateVal,
        cgstAmount: bill.cgstAmount,
        sgstAmount: bill.sgstAmount,
        tax: bill.tax,
        packingCharge: bill.packingCharge,
        offerDiscount: bill.offerDiscount,
        gstEnabled: shop.gstEnabled,
        items: order.items,
      },
      razorpayOrder: {
        id: razorpayOrderId,
        amount: amountInPaise,
        currency: 'INR',
      },
      totalAmount: Number(order.totalAmount),
      subtotal: Number(order.subtotal),
      discountAmount: Number(order.discountAmount),
      offerDiscount: Number(order.offerDiscount),
      packingCharge: Number(order.packingCharge),
      taxableAmount: bill.taxableAmount,
      cgstRate: cgstRateVal,
      sgstRate: sgstRateVal,
      cgstAmount: bill.cgstAmount,
      sgstAmount: bill.sgstAmount,
      tax: bill.tax,
      gstEnabled: shop.gstEnabled,
      couponCode: order.couponCode,
      discountReason: order.discountReason,
      items: order.items,
      razorpayOrderId,
      amountInPaise,
      currency: 'INR',
      keyId: activeKeyId,
      razorpayKeyId: activeKeyId,
      isShopCustomGateway: isShopCustom,
      shop: {
        id: shop.id,
        name: shop.name,
        slug: shop.slug,
      },
    };
  }

  /**
   * Shopkeeper: List shop-scoped orders
   */
  async getShopOrders(
    shopId: number,
    params: {
      status?: OrderStatus;
      paymentStatus?: PaymentStatus;
      page?: number;
      limit?: number;
    }
  ) {
    const page = Math.max(1, params.page || 1);
    const limit = Math.min(100, Math.max(1, params.limit || 20));
    const skip = (page - 1) * limit;

    const where: any = { shopId };
    if (params.status) where.orderStatus = params.status;
    if (params.paymentStatus) where.paymentStatus = params.paymentStatus;

    const [total, orders] = await Promise.all([
      prisma.order.count({ where }),
      prisma.order.findMany({
        where,
        skip,
        take: limit,
        include: {
          items: true,
          payments: {
            select: {
              id: true,
              status: true,
              razorpayPaymentId: true,
              amount: true,
            },
          },
          statusHistory: {
            orderBy: { createdAt: 'asc' },
          },
        },
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    return { total, page, limit, totalPages: Math.ceil(total / limit), orders };
  }

  /**
   * Shopkeeper: Get single shop-scoped order details
   */
  async getShopOrderById(shopId: number, id: number) {
    const order = await prisma.order.findFirst({
      where: { id, shopId },
      include: {
        items: true,
        payments: true,
        statusHistory: {
          orderBy: { createdAt: 'asc' },
        },
      },
    });

    if (!order) {
      throw new AppError('Order not found or does not belong to your shop.', 404);
    }

    return order;
  }

  /**
   * Shopkeeper: Update order status (CONFIRMED -> PREPARING -> READY -> COMPLETED)
   */
  async updateOrderStatus(
    shopId: number,
    id: number,
    dto: UpdateOrderStatusDto,
    changedBy: { id: number; role: UserRole }
  ) {
    const existing = await prisma.order.findFirst({
      where: { id, shopId },
    });

    if (!existing) {
      throw new AppError('Order not found or does not belong to your shop.', 404);
    }

    const prepMinutes = dto.estimatedPrepMinutes ?? existing.estimatedPrepMinutes ?? 15;
    const shouldRecalculateEta =
      dto.estimatedPrepMinutes !== undefined ||
      dto.status === OrderStatus.CONFIRMED ||
      dto.status === OrderStatus.PREPARING;
    const nextReadyAt = shouldRecalculateEta
      ? new Date(Date.now() + prepMinutes * 60 * 1000)
      : existing.estimatedReadyAt;

    const updated = await prisma.$transaction(async (tx) => {
      const order = await tx.order.update({
        where: { id },
        data: {
          orderStatus: dto.status,
          estimatedPrepMinutes: prepMinutes,
          estimatedReadyAt: nextReadyAt,
        },
        include: {
          items: true,
          statusHistory: true,
        },
      });

      await tx.orderStatusHistory.create({
        data: {
          orderId: id,
          status: dto.status,
          notes: dto.notes ?? null,
          changedById: changedBy.id,
          changedByRole: changedBy.role,
        },
      });

      // Restore coupon usage if order is cancelled
      if (dto.status === OrderStatus.CANCELLED && existing.orderStatus !== OrderStatus.CANCELLED) {
        const usage = await tx.couponUsage.findUnique({ where: { orderId: id } });
        if (usage && usage.status === 'APPLIED') {
          await tx.couponUsage.update({
            where: { id: usage.id },
            data: { status: 'RESTORED' },
          });
          await tx.coupon.update({
            where: { id: usage.couponId },
            data: { usageCount: { decrement: 1 } },
          });
        }
      }

      return order;
    }, { timeout: 15000, maxWait: 10000 });

    // Real-time broadcast to shopkeeper dashboard and customer order screen
    emitOrderStatusUpdate(shopId, updated.id, {
      orderId: updated.id,
      orderCode: updated.orderCode,
      status: updated.orderStatus,
      tokenNumber: updated.tokenNumber,
      estimatedPrepMinutes: updated.estimatedPrepMinutes,
      estimatedReadyAt: updated.estimatedReadyAt,
      updatedAt: updated.updatedAt,
    });

    return updated;
  }

  /**
   * Shopkeeper: Mark a Pay-at-Counter / Pay-Later order as PAID
   */
  async markOrderPaid(
    shopId: number,
    id: number,
    changedBy: { id: number; role: UserRole }
  ) {
    const existing = await prisma.order.findFirst({
      where: { id, shopId },
    });

    if (!existing) {
      throw new AppError('Order not found or does not belong to your shop.', 404);
    }

    const updated = await prisma.$transaction(async (tx) => {
      const order = await tx.order.update({
        where: { id },
        data: {
          paymentStatus: PaymentStatus.PAID,
        },
        include: {
          items: true,
          statusHistory: true,
        },
      });

      await tx.payment.updateMany({
        where: { orderId: id },
        data: { status: PaymentStatus.PAID },
      });

      await tx.orderStatusHistory.create({
        data: {
          orderId: id,
          status: order.orderStatus,
          notes: 'Counter / Pay-later payment marked PAID by shopkeeper',
          changedById: changedBy.id,
          changedByRole: changedBy.role,
        },
      });

      return order;
    });

    return updated;
  }

  /**
   * Customer: Order history across all shops
   */
  async getCustomerOrders(
    customerId: number,
    params: { page?: number; limit?: number }
  ) {
    const page = Math.max(1, params.page || 1);
    const limit = Math.min(100, Math.max(1, params.limit || 20));
    const skip = (page - 1) * limit;

    const where = { customerId };

    const [total, orders] = await Promise.all([
      prisma.order.count({ where }),
      prisma.order.findMany({
        where,
        skip,
        take: limit,
        include: {
          shop: {
            select: { id: true, name: true, slug: true, phone: true },
          },
          items: true,
        },
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    return { total, page, limit, totalPages: Math.ceil(total / limit), orders };
  }

  /**
   * Customer: Single order details by orderCode
   */
  async getCustomerOrderByCode(customerId: number, orderCode: string) {
    const order = await prisma.order.findFirst({
      where: { orderCode, customerId },
      include: {
        shop: {
          select: { id: true, name: true, slug: true, phone: true },
        },
        items: true,
        statusHistory: {
          orderBy: { createdAt: 'asc' },
        },
      },
    });

    if (!order) {
      throw new AppError('Order not found.', 404);
    }

    return order;
  }

  /**
   * Public / Customer: Get single order details by numeric ID or orderCode for live tracking
   */
  async getOrderByIdOrCode(idOrCode: string | number) {
    const isNumeric = !isNaN(Number(idOrCode));
    const order = await prisma.order.findFirst({
      where: isNumeric
        ? { id: parseInt(String(idOrCode), 10) }
        : { orderCode: String(idOrCode) },
      include: {
        shop: {
          select: {
            id: true,
            name: true,
            slug: true,
            phone: true,
            logoUrl: true,
            address: true,
          },
        },
        items: true,
        payments: true,
        review: true,
        statusHistory: {
          orderBy: { createdAt: 'asc' },
        },
      },
    });

    if (!order) {
      throw new AppError('Order not found.', 404);
    }

    return order;
  }

  /**
   * Customer: Initiate online Razorpay payment for a pending Dine-In / Counter order (Pay at End)
   */
  async initiatePayBill(idOrCode: string | number) {
    const isNumeric = !isNaN(Number(idOrCode));
    const order = await prisma.order.findFirst({
      where: isNumeric
        ? { id: parseInt(String(idOrCode), 10) }
        : { orderCode: String(idOrCode) },
      include: { shop: true },
    });

    if (!order) {
      throw new AppError('Order not found.', 404);
    }
    if (order.paymentStatus === PaymentStatus.PAID) {
      throw new AppError('This order has already been paid.', 400);
    }

    const amountInPaise = Math.round(Number(order.totalAmount) * 100);
    const { client: dynamicRzpClient, keyId: activeKeyId } = await getRazorpayClientForShop(order.shopId);

    let razorpayOrderId = `rzp_mock_bill_${Date.now()}`;
    try {
      const rzpOrder = await dynamicRzpClient.orders.create({
        amount: amountInPaise,
        currency: 'INR',
        receipt: `${order.orderCode}_BILL`,
        notes: {
          shopId: String(order.shopId),
          orderCode: order.orderCode,
          payAtEnd: 'true',
        },
      });
      if (rzpOrder?.id) {
        razorpayOrderId = rzpOrder.id;
      }
    } catch (err: any) {
      console.warn('⚠️ Razorpay pay-bill creation warning:', err.message || err);
      if (env.NODE_ENV === 'production') {
        throw new AppError('Payment gateway communication failed. Please try again.', 502);
      }
    }

    await prisma.payment.create({
      data: {
        orderId: order.id,
        shopId: order.shopId,
        customerId: order.customerId,
        amount: order.totalAmount,
        currency: 'INR',
        provider: 'RAZORPAY',
        razorpayOrderId,
        status: PaymentStatus.PENDING,
      },
    });

    return {
      orderId: order.id,
      orderCode: order.orderCode,
      totalAmount: Number(order.totalAmount),
      razorpayOrderId,
      razorpayKeyId: activeKeyId,
      currency: 'INR',
    };
  }

  /**
   * Customer: Submit a Swiggy-style 1-5 star rating & review for an order
   */
  async submitOrderReview(
    idOrCode: string | number,
    dto: CreateOrderReviewDto,
    customerId?: number
  ) {
    const isNumeric = !isNaN(Number(idOrCode));
    const order = await prisma.order.findFirst({
      where: isNumeric
        ? { id: parseInt(String(idOrCode), 10) }
        : { orderCode: String(idOrCode) },
      include: { review: true },
    });

    if (!order) {
      throw new AppError('Order not found.', 404);
    }
    if (order.review) {
      throw new AppError('You have already rated this order.', 409);
    }

    const review = await prisma.orderReview.create({
      data: {
        orderId: order.id,
        shopId: order.shopId,
        customerId: customerId ?? order.customerId ?? null,
        customerName: order.customerName || 'Guest Customer',
        rating: dto.rating,
        tags: dto.tags || [],
        comment: dto.comment?.trim() || null,
      },
    });

    return review;
  }

  /**
   * Public / Customer: Get personalized Instagram-style Food Story data for a completed order
   */
  async getOrderStoryData(idOrCode: string | number, requestingCustomerId?: number) {
    const isNumeric = !isNaN(Number(idOrCode));
    const order = await prisma.order.findFirst({
      where: isNumeric
        ? { id: parseInt(String(idOrCode), 10) }
        : { orderCode: String(idOrCode) },
      include: {
        shop: {
          select: {
            id: true,
            name: true,
            slug: true,
            phone: true,
            logoUrl: true,
            address: true,
          },
        },
        customer: {
          select: {
            id: true,
            name: true,
            avatarUrl: true,
          },
        },
        items: {
          include: {
            product: {
              select: {
                id: true,
                name: true,
                imageUrl: true,
              },
            },
          },
        },
      },
    });

    if (!order) {
      throw new AppError('Order not found.', 404);
    }

    // Verify customer ownership if authenticated customer
    if (requestingCustomerId && order.customerId && order.customerId !== requestingCustomerId) {
      throw new AppError('Unauthorized access to this food story.', 403);
    }

    // Security: verify payment or confirmed order
    if (order.paymentStatus !== 'PAID' && order.orderStatus === 'PENDING') {
      throw new AppError('Food story can only be generated for paid or confirmed orders.', 400);
    }

    return {
      customer: {
        name: order.customer?.name || order.customerName || 'Food Lover',
        profileImage: order.customer?.avatarUrl || null,
      },
      restaurant: {
        name: order.shop.name,
        logo: order.shop.logoUrl || null,
        location: order.shop.address || 'Gourmet Dine-In',
      },
      order: {
        id: order.id,
        orderNumber: order.orderCode || String(order.id),
        tokenNumber: order.tokenNumber || `ORD-${order.id}`,
        totalAmount: Number(order.totalAmount),
        createdAt: order.createdAt.toISOString(),
        items: order.items.map((item) => ({
          name: item.productName,
          image: item.product?.imageUrl || null,
          quantity: item.quantity,
          unitPrice: Number(item.unitPrice),
        })),
      },
    };
  }

  /**
   * Shopkeeper: Real-time sales statistics (Today, Week, Month, All-Time)
   */
  async getShopStats(shopId: number) {
    const now = new Date();
    // Restaurant POS Business Day: Shifts running past midnight roll over at 4:00 AM
    const isEarlyMorning = now.getHours() < 4;
    const startOfToday = new Date(
      now.getFullYear(),
      now.getMonth(),
      isEarlyMorning ? now.getDate() - 1 : now.getDate(),
      4,
      0,
      0,
      0
    );
    const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

    const todayStr = startOfToday.toISOString().slice(0, 10);

    const [statsResult, tokenRecord] = await Promise.all([
      prisma.$queryRaw<any[]>`
        SELECT
          COUNT(*) FILTER (WHERE "createdAt" >= ${startOfToday} AND "paymentStatus" = 'PAID' AND "orderStatus" != 'CANCELLED')::int as today_orders,
          COALESCE(SUM("totalAmount") FILTER (WHERE "createdAt" >= ${startOfToday} AND "paymentStatus" = 'PAID' AND "orderStatus" != 'CANCELLED'), 0)::float as today_revenue,
          COALESCE(SUM("discountAmount") FILTER (WHERE "createdAt" >= ${startOfToday} AND "paymentStatus" = 'PAID' AND "orderStatus" != 'CANCELLED'), 0)::float as today_discounts,
          COALESCE(SUM("subtotal") FILTER (WHERE "createdAt" >= ${startOfToday} AND "paymentStatus" = 'PAID' AND "orderStatus" != 'CANCELLED'), 0)::float as today_gross_sales,
          COUNT(*) FILTER (WHERE "createdAt" >= ${sevenDaysAgo} AND "paymentStatus" = 'PAID' AND "orderStatus" != 'CANCELLED')::int as week_orders,
          COALESCE(SUM("totalAmount") FILTER (WHERE "createdAt" >= ${sevenDaysAgo} AND "paymentStatus" = 'PAID' AND "orderStatus" != 'CANCELLED'), 0)::float as week_revenue,
          COUNT(*) FILTER (WHERE "createdAt" >= ${startOfMonth} AND "paymentStatus" = 'PAID' AND "orderStatus" != 'CANCELLED')::int as month_orders,
          COALESCE(SUM("totalAmount") FILTER (WHERE "createdAt" >= ${startOfMonth} AND "paymentStatus" = 'PAID' AND "orderStatus" != 'CANCELLED'), 0)::float as month_revenue,
          COUNT(*) FILTER (WHERE "orderStatus" != 'CANCELLED')::int as total_orders,
          COUNT(*) FILTER (WHERE "paymentStatus" = 'PAID' AND "orderStatus" != 'CANCELLED')::int as paid_orders,
          COALESCE(SUM("totalAmount") FILTER (WHERE "paymentStatus" = 'PAID' AND "orderStatus" != 'CANCELLED'), 0)::float as total_revenue,
          COALESCE(SUM("discountAmount") FILTER (WHERE "paymentStatus" = 'PAID' AND "orderStatus" != 'CANCELLED'), 0)::float as total_discounts,
          COUNT(*) FILTER (WHERE "orderStatus" IN ('PENDING', 'CONFIRMED', 'PREPARING', 'READY'))::int as active_orders,
          COUNT(*) FILTER (WHERE "paymentMethod" = 'COUNTER' AND "paymentStatus" != 'PAID' AND "orderStatus" != 'CANCELLED')::int as pending_collection_count,
          COALESCE(SUM("totalAmount") FILTER (WHERE "paymentMethod" = 'COUNTER' AND "paymentStatus" != 'PAID' AND "orderStatus" != 'CANCELLED'), 0)::float as pending_collection_amount
        FROM "orders"
        WHERE "shopId" = ${shopId};
      `,
      prisma.tokenCounter.findFirst({
        where: { shopId, date: todayStr },
      }),
    ]);

    const row = statsResult?.[0] || {};
    const todayRevenue = Number(row.today_revenue || 0);
    const todayDiscounts = Number(row.today_discounts || 0);
    const todayGrossSales = Number(row.today_gross_sales || todayRevenue + todayDiscounts);
    const weekRevenue = Number(row.week_revenue || 0);
    const monthRevenue = Number(row.month_revenue || 0);
    const totalRevenue = Number(row.total_revenue || 0);
    const totalDiscounts = Number(row.total_discounts || 0);

    return {
      todayOrders: Number(row.today_orders || 0),
      todayRevenue,
      todaySales: todayRevenue,
      todayDiscounts,
      todayGrossSales,
      weekOrders: Number(row.week_orders || 0),
      weekRevenue,
      weekSales: weekRevenue,
      monthOrders: Number(row.month_orders || 0),
      monthRevenue,
      monthSales: monthRevenue,
      totalOrders: Number(row.total_orders || 0),
      totalRevenue,
      totalSales: totalRevenue,
      totalDiscounts,
      activeOrders: Number(row.active_orders || 0),
      pendingCollectionCount: Number(row.pending_collection_count || 0),
      pendingCollectionAmount: Number(row.pending_collection_amount || 0),
      currentToken: tokenRecord ? tokenRecord.lastSequence : 0,
    };
  }

  /**
   * Public: Check coupon code validity and milestone discount eligibility
   */
  async checkDiscounts(params: {
    shopId?: number;
    shopSlug?: string;
    branchId?: number;
    orderType?: 'DINE_IN' | 'TAKEAWAY';
    subtotal: number;
    couponCode?: string;
    customerId?: number;
    customerPhone?: string;
  }) {
    let resolvedShopId = params.shopId;
    if (!resolvedShopId && params.shopSlug) {
      const s = await prisma.shop.findFirst({
        where: {
          OR: [
            { slug: params.shopSlug.toLowerCase() },
            { subdomain: params.shopSlug.toLowerCase() },
          ],
        },
        select: { id: true },
      });
      if (s) resolvedShopId = s.id;
    }

    const subtotal = Math.max(0, Number(params.subtotal || 0));
    let offerDiscount = 0;
    let couponDiscount = 0;
    let appliedOffer: any = null;
    let appliedCoupon: any = null;
    let couponError: string | null = null;
    let couponSuccessMessage: string | null = null;
    let offerIneligibleNotices: Array<{ offerId: number; title: string; reason: string }> = [];
    const reasons: string[] = [];

    const branch = resolvedShopId
      ? await resolveShopBranch(resolvedShopId, params.branchId, false).catch(() => null)
      : null;

    // 1. Evaluate active Offer first (Subtotal -> Offer -> Coupon -> Packing -> Tax -> Total)
    if (resolvedShopId) {
      const offerEval = await offerService.evaluateBestOfferForOrder(
        resolvedShopId,
        branch?.id,
        subtotal
      );
      appliedOffer = offerEval.appliedOffer;
      offerIneligibleNotices = offerEval.ineligibleNotices;
      if (appliedOffer) {
        offerDiscount = appliedOffer.discountAmount;
        reasons.push(`Offer: ${appliedOffer.title} (-₹${offerDiscount})`);
      }
    }

    const afterOfferSubtotal = round2(Math.max(0, subtotal - offerDiscount));

    // 2. Check Coupon with exact validation messages
    if (params.couponCode && params.couponCode.trim()) {
      const cleanCode = params.couponCode.trim().toUpperCase();
      const coupon = await prisma.coupon.findUnique({
        where: { code: cleanCode },
      });

      if (!coupon || !coupon.isActive) {
        couponError = 'Invalid coupon code';
      } else {
        const now = new Date();
        const targetShop = resolvedShopId
          ? await prisma.shop.findUnique({
              where: { id: resolvedShopId },
              select: { id: true, state: true, district: true },
            })
          : null;

        const shopMatch = targetShop
          ? isCouponValidForShop(coupon, targetShop)
          : {
              valid:
                coupon.shopId === null &&
                (!coupon.applicableShopIds || coupon.applicableShopIds.length === 0) &&
                !coupon.targetState &&
                !coupon.targetDistrict,
            };

        if (coupon.expiresAt && new Date(coupon.expiresAt) < now) {
          couponError = 'This coupon has expired';
        } else if (coupon.startsAt && new Date(coupon.startsAt) > now) {
          couponError = 'This coupon is not active yet';
        } else if (!shopMatch.valid || (coupon.branchId && branch && coupon.branchId !== branch.id)) {
          couponError = 'Coupon not valid at this branch';
        } else if (coupon.totalUsageLimit && coupon.usageCount >= coupon.totalUsageLimit) {
          couponError = 'Coupon usage limit reached';
        } else {
          let alreadyUsed = false;
          if (coupon.perCustomerLimit && (params.customerId || params.customerPhone)) {
            const phone = params.customerPhone?.replace(/\D/g, '').slice(-10);
            const count = await prisma.couponUsage.count({
              where: {
                couponId: coupon.id,
                status: 'APPLIED',
                OR: [
                  ...(params.customerId ? [{ customerId: params.customerId }] : []),
                  ...(phone ? [{ customerPhone: phone }] : []),
                ],
              },
            });
            if (count >= coupon.perCustomerLimit) {
              alreadyUsed = true;
            }
          }

          if (alreadyUsed) {
            couponError = 'You have already used this coupon';
          } else if (subtotal < Number(coupon.minOrderAmount)) {
            const diff = round2(Number(coupon.minOrderAmount) - subtotal);
            couponError = `Add ₹${diff} more to use this coupon`;
          } else {
            couponDiscount = calculateDiscountAmount(afterOfferSubtotal, {
              discountType: coupon.discountType as 'PERCENT' | 'FIXED',
              discountValue: Number(coupon.discountValue),
              minOrderAmount: 0,
              maxDiscount: coupon.maxDiscount !== null ? Number(coupon.maxDiscount) : null,
            });
            appliedCoupon = {
              code: cleanCode,
              discountAmount: couponDiscount,
              type: coupon.discountType,
              value: Number(coupon.discountValue),
            };
            couponSuccessMessage = `${cleanCode} applied – you saved ₹${couponDiscount.toFixed(2)}`;
            reasons.push(`Coupon: ${cleanCode} (-₹${couponDiscount})`);
          }
        }
      }
    }

    const discountAmount = round2(Math.min(subtotal, offerDiscount + couponDiscount));
    const finalAmount = round2(Math.max(0, subtotal - discountAmount));

    return {
      subtotal,
      offerDiscount,
      couponDiscount,
      discountAmount,
      finalAmount,
      appliedOffer,
      offerIneligibleNotices,
      appliedCoupon,
      couponError,
      couponSuccessMessage,
      reason: reasons.length > 0 ? reasons.join(' + ') : null,
    };
  }

  /**
   * Shopkeeper: Get or initialize Milestone Reward Rule
   */
  async getShopRewardRule(shopId: number) {
    let rule = await prisma.shopRewardRule.findUnique({
      where: { shopId },
    });
    if (!rule) {
      rule = await prisma.shopRewardRule.create({
        data: {
          shopId,
          milestoneCount: 10,
          discountAmount: 50,
          minOrderAmount: 100,
          isActive: true,
          title: "Today's 10th Customer Celebration Reward",
        },
      });
    }
    return rule;
  }

  /**
   * Shopkeeper: Update Milestone Reward Rule
   */
  async updateShopRewardRule(
    shopId: number,
    data: {
      milestoneCount?: number;
      discountAmount?: number;
      minOrderAmount?: number;
      isActive?: boolean;
      title?: string;
    }
  ) {
    return prisma.shopRewardRule.upsert({
      where: { shopId },
      update: {
        ...(data.milestoneCount !== undefined ? { milestoneCount: data.milestoneCount } : {}),
        ...(data.discountAmount !== undefined ? { discountAmount: data.discountAmount } : {}),
        ...(data.minOrderAmount !== undefined ? { minOrderAmount: data.minOrderAmount } : {}),
        ...(data.isActive !== undefined ? { isActive: data.isActive } : {}),
        ...(data.title ? { title: data.title } : {}),
      },
      create: {
        shopId,
        milestoneCount: data.milestoneCount ?? 10,
        discountAmount: data.discountAmount ?? 50,
        minOrderAmount: data.minOrderAmount ?? 100,
        isActive: data.isActive ?? true,
        title: data.title ?? "Today's 10th Customer Celebration Reward",
      },
    });
  }

  /**
   * Shopkeeper: Get Coupons (Store exclusive + Global platform offers)
   */
  async getShopCoupons(shopId: number) {
    const coupons = await prisma.coupon.findMany({
      where: {
        OR: [{ shopId }, { shopId: null }],
      },
      orderBy: { createdAt: 'desc' },
    });

    return coupons.map((c) => ({
      ...c,
      isGlobal: c.shopId === null,
      canDelete: c.shopId === shopId,
    }));
  }

  /**
   * Shopkeeper: Create Store-Exclusive Coupon
   */
  async createShopCoupon(
    shopId: number,
    data: {
      code: string;
      branchId?: number | null;
      discountType?: string;
      discountValue: number;
      minOrderAmount?: number;
      maxDiscount?: number;
      startsAt?: string | null;
      expiresAt?: string | null;
      totalUsageLimit?: number | null;
      perCustomerLimit?: number | null;
      isActive?: boolean;
    }
  ) {
    const code = data.code.trim().toUpperCase();
    const existing = await prisma.coupon.findUnique({ where: { code } });
    if (existing) {
      throw new AppError(`Coupon code ${code} already exists`, 400);
    }
    const coupon = await prisma.coupon.create({
      data: {
        shopId,
        branchId: data.branchId ?? null,
        code,
        discountType: data.discountType || 'FIXED',
        discountValue: data.discountValue,
        minOrderAmount: data.minOrderAmount ?? 0,
        maxDiscount: data.maxDiscount ?? null,
        startsAt: data.startsAt ? new Date(data.startsAt) : null,
        expiresAt: data.expiresAt ? new Date(data.expiresAt) : null,
        totalUsageLimit: data.totalUsageLimit ?? null,
        perCustomerLimit: data.perCustomerLimit ?? 1,
        isActive: data.isActive ?? true,
      },
    });

    return {
      ...coupon,
      isGlobal: false,
      canDelete: true,
    };
  }

  async updateShopCoupon(
    shopId: number,
    id: number,
    data: Partial<{
      isActive: boolean;
      discountType: string;
      discountValue: number;
      minOrderAmount: number;
      maxDiscount: number | null;
      expiresAt: string | null;
      totalUsageLimit: number | null;
      perCustomerLimit: number | null;
    }>
  ) {
    const existing = await prisma.coupon.findFirst({ where: { id, shopId } });
    if (!existing) {
      throw new AppError('Coupon not found or not editable by this shop', 404);
    }
    const updated = await prisma.coupon.update({
      where: { id },
      data: {
        ...(data.isActive !== undefined && { isActive: Boolean(data.isActive) }),
        ...(data.discountType !== undefined && { discountType: data.discountType }),
        ...(data.discountValue !== undefined && { discountValue: data.discountValue }),
        ...(data.minOrderAmount !== undefined && { minOrderAmount: data.minOrderAmount }),
        ...(data.maxDiscount !== undefined && { maxDiscount: data.maxDiscount }),
        ...(data.expiresAt !== undefined && { expiresAt: data.expiresAt ? new Date(data.expiresAt) : null }),
        ...(data.totalUsageLimit !== undefined && { totalUsageLimit: data.totalUsageLimit }),
        ...(data.perCustomerLimit !== undefined && { perCustomerLimit: data.perCustomerLimit }),
      },
    });
    return { ...updated, isGlobal: false, canDelete: true };
  }

  /**
   * Shopkeeper: Delete Store-Exclusive Coupon (Cannot delete global coupons)
   */
  async deleteShopCoupon(shopId: number, id: number) {
    const coupon = await prisma.coupon.findFirst({
      where: { id, shopId },
    });
    if (!coupon) {
      throw new AppError(
        'Store can only delete its own store coupons. Global platform coupons cannot be deleted by storekeepers.',
        403
      );
    }
    await prisma.coupon.delete({ where: { id } });
    return { success: true };
  }

  /**
   * Public: Get available active coupons for a restaurant menu
   */
  async getPublicShopCoupons(slug: string) {
    const shop = await prisma.shop.findUnique({
      where: { slug },
      select: { id: true, name: true, state: true, district: true },
    });
    if (!shop) {
      throw new AppError('Shop not found', 404);
    }
    const allCoupons = await prisma.coupon.findMany({
      where: {
        isActive: true,
      },
      select: {
        id: true,
        code: true,
        discountType: true,
        discountValue: true,
        minOrderAmount: true,
        maxDiscount: true,
        shopId: true,
        targetState: true,
        targetDistrict: true,
        applicableShopIds: true,
      },
      orderBy: { discountValue: 'desc' },
    });

    const validCoupons = allCoupons.filter((c) => isCouponValidForShop(c, shop).valid);

    return validCoupons.map((c) => ({
      ...c,
      isGlobal:
        c.shopId === null &&
        (!c.applicableShopIds || c.applicableShopIds.length === 0) &&
        !c.targetState &&
        !c.targetDistrict,
    }));
  }

  /**
   * Shopkeeper: Create Manual POS / Walk-In Billing Order & Generate Token
   */
  async createManualPosOrder(
    shopId: number,
    dto: ManualPosOrderDto,
    staff: { id: number; role: UserRole }
  ) {
    const shop = await prisma.shop.findUnique({ where: { id: shopId } });
    if (!shop) {
      throw new AppError('Shop not found', 404);
    }

    const branch = await resolveShopBranch(shop.id, dto.branchId, false);
    const uniqueProductIds = Array.from(new Set(dto.items.map((i) => i.productId)));
    const dbProducts = await prisma.product.findMany({
      where: { id: { in: uniqueProductIds }, shopId: shop.id },
      include: {
        customizationGroups: {
          orderBy: { sortOrder: 'asc' },
          include: {
            group: {
              include: {
                options: { orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] },
              },
            },
          },
        },
      },
    });

    if (dbProducts.length !== uniqueProductIds.length) {
      throw new AppError('One or more selected menu items are invalid for this shop.', 400);
    }

    const productMap = new Map(dbProducts.map((p) => [p.id, p]));
    const billItems: Array<{
      productId: number;
      quantity: number;
      basePrice: number;
      optionsTotal: number;
      itemPackingCharge: number | null;
    }> = [];

    const snapshotItems = dto.items.map((item) => {
      const prod = productMap.get(item.productId)!;
      const activeGroups = prod.customizationGroups
        .filter((pcg) => pcg.group?.isActive)
        .map((pcg) => ({
          id: pcg.group.id,
          name: pcg.group.name,
          type: pcg.group.type as 'SINGLE' | 'MULTIPLE',
          isMandatory: pcg.group.isMandatory,
          minSelect: pcg.group.minSelect,
          maxSelect: pcg.group.maxSelect,
          options: pcg.group.options.map((opt) => ({
            id: opt.id,
            name: opt.name,
            extraPrice: Number(opt.extraPrice),
            isAvailable: opt.isAvailable,
          })),
        }));

      const custValidation = validateAndPriceCustomizations(
        activeGroups,
        item.selectedOptionIds || []
      );
      if (!custValidation.valid) {
        throw new AppError(custValidation.error || 'Invalid item customization', 400);
      }

      const basePriceNum = Number(prod.price);
      const optionsTotalNum = custValidation.optionsTotal;
      const unitPriceNum = round2(basePriceNum + optionsTotalNum);
      const lineTotalNum = round2(unitPriceNum * item.quantity);

      billItems.push({
        productId: prod.id,
        quantity: item.quantity,
        basePrice: basePriceNum,
        optionsTotal: optionsTotalNum,
        itemPackingCharge: prod.packingCharge !== null ? Number(prod.packingCharge) : null,
      });

      return {
        productId: prod.id,
        productName: prod.name,
        basePrice: new Prisma.Decimal(basePriceNum),
        optionsTotal: new Prisma.Decimal(optionsTotalNum),
        unitPrice: new Prisma.Decimal(unitPriceNum),
        quantity: item.quantity,
        lineTotal: new Prisma.Decimal(lineTotalNum),
        ...(custValidation.selectedOptions.length > 0 && {
          customizations: custValidation.selectedOptions as unknown as Prisma.InputJsonValue,
        }),
        notes: sanitizeNote(item.notes, 200),
      };
    });

    const manualDiscountVal = Number(dto.discountValue || 0);
    const hasManualDiscount = manualDiscountVal > 0 && dto.discountType;

    const bill = calculateOrderBill({
      items: billItems,
      orderType: dto.orderType,
      packingConfig: {
        enabled: dto.applyPackingCharge !== false && branch.packingChargeEnabled,
        mode: branch.packingChargeMode as 'FIXED' | 'ITEM_WISE',
        amount: Number(branch.packingChargeAmount || 0),
        qtyRule: branch.packingChargeQtyRule as 'PER_ORDER' | 'PER_UNIT' | 'PER_LINE',
      },
      offerRule: hasManualDiscount
        ? {
            discountType: dto.discountType!,
            discountValue: manualDiscountVal,
          }
        : null,
      couponRule: null,
      gstEnabled: shop.gstEnabled,
      cgstRate: Number(shop.cgstRate ?? 2.5),
      sgstRate: Number(shop.sgstRate ?? 2.5),
    });

    const orderCode = `POS${Date.now()}${Math.floor(100 + Math.random() * 900)}`;
    const prepMinutes = branch.defaultPrepMinutes || shop.defaultPrepMinutes || 15;
    const estimatedReadyAt = new Date(Date.now() + prepMinutes * 60 * 1000);
    const nextOrderStatus = dto.markCompleted ? OrderStatus.COMPLETED : OrderStatus.CONFIRMED;
    const nextPaymentStatus =
      dto.paymentMethod === 'COUNTER' || dto.paymentStatus === 'PENDING'
        ? PaymentStatus.PENDING
        : PaymentStatus.PAID;

    const normalizedTable =
      dto.orderType === 'DINE_IN' && dto.tableNumber?.trim() ? dto.tableNumber.trim() : null;

    const result = await prisma.$transaction(async (tx) => {
      const tokenNumber = await generateDailyToken(tx, shop.id, shop.name);

      const createdOrder = await tx.order.create({
        data: {
          orderCode,
          shopId: shop.id,
          branchId: branch.id,
          customerName: dto.customerName?.trim() || 'Walk-in Customer',
          customerPhone: dto.customerPhone?.trim() || null,
          tableNumber: normalizedTable,
          orderType: dto.orderType,
          paymentMethod: dto.paymentMethod,
          estimatedPrepMinutes: prepMinutes,
          estimatedReadyAt,
          tokenNumber,
          orderStatus: nextOrderStatus,
          paymentStatus: nextPaymentStatus,
          subtotal: new Prisma.Decimal(bill.subtotal),
          offerDiscount: new Prisma.Decimal(0),
          discountAmount: new Prisma.Decimal(bill.offerDiscount),
          discountReason:
            bill.offerDiscount > 0 ? `POS Manual Discount (-₹${bill.offerDiscount})` : null,
          packingCharge: new Prisma.Decimal(bill.packingCharge),
          taxableAmount: new Prisma.Decimal(bill.taxableAmount),
          cgstRate: new Prisma.Decimal(shop.gstEnabled ? Number(shop.cgstRate ?? 2.5) : 0),
          sgstRate: new Prisma.Decimal(shop.gstEnabled ? Number(shop.sgstRate ?? 2.5) : 0),
          cgstAmount: new Prisma.Decimal(bill.cgstAmount),
          sgstAmount: new Prisma.Decimal(bill.sgstAmount),
          tax: new Prisma.Decimal(bill.tax),
          totalAmount: new Prisma.Decimal(bill.totalAmount),
          notes: sanitizeNote(dto.notes, 200),
          items: { create: snapshotItems },
        },
        include: { items: true },
      });

      await tx.payment.create({
        data: {
          orderId: createdOrder.id,
          shopId: shop.id,
          amount: new Prisma.Decimal(bill.totalAmount),
          currency: 'INR',
          provider: dto.paymentMethod,
          status: nextPaymentStatus,
        },
      });

      await tx.orderStatusHistory.create({
        data: {
          orderId: createdOrder.id,
          status: nextOrderStatus,
          notes: `POS Manual Bill (${dto.paymentMethod})`,
          changedById: staff.id,
          changedByRole: staff.role,
        },
      });

      return createdOrder;
    }, { timeout: 15000, maxWait: 10000 });

    emitNewOrder(shop.id, {
      orderId: result.id,
      orderCode: result.orderCode,
      tokenNumber: result.tokenNumber,
      tableNumber: result.tableNumber,
      orderType: result.orderType,
      paymentMethod: result.paymentMethod,
      paymentStatus: result.paymentStatus,
      subtotal: Number(result.subtotal),
      discountAmount: Number(result.discountAmount || 0),
      discountReason: result.discountReason,
      totalAmount: Number(result.totalAmount),
      items: result.items,
      createdAt: result.createdAt,
    });

    return {
      order: {
        ...result,
        subtotal: Number(result.subtotal),
        discountAmount: Number(result.discountAmount),
        packingCharge: Number(result.packingCharge),
        taxableAmount: Number(result.taxableAmount || 0),
        cgstRate: Number(result.cgstRate),
        sgstRate: Number(result.sgstRate),
        cgstAmount: Number(result.cgstAmount),
        sgstAmount: Number(result.sgstAmount),
        tax: Number(result.tax),
        totalAmount: Number(result.totalAmount),
        total: Number(result.totalAmount),
        items: result.items.map((it) => ({
          ...it,
          basePrice: Number(it.basePrice),
          optionsTotal: Number(it.optionsTotal),
          unitPrice: Number(it.unitPrice),
          lineTotal: Number(it.lineTotal),
        })),
      },
    };
  }
}

export const orderService = new OrderService();

