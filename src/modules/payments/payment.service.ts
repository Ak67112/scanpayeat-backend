import { prisma } from '../../config/database';
import {
  verifyRazorpaySignature,
  verifyRazorpaySignatureAsync,
  verifyRazorpaySignatureForShop,
  verifyRazorpayWebhookSignature,
  verifyRazorpayWebhookSignatureAsync,
} from '../../config/razorpay';
import { generateDailyToken } from '../../utils/tokenGenerator';
import { emitNewOrder, emitOrderStatusUpdate } from '../../socket/socket.server';
import { AppError } from '../../middleware/error.middleware';
import { VerifyPaymentDto } from './payment.dto';
import { OrderStatus, PaymentStatus } from '@prisma/client';

export class PaymentService {
  /**
   * Verify Razorpay Payment Signature and execute atomic success transaction
   */
  async verifyPayment(dto: VerifyPaymentDto) {
    // 1. Fetch payment and order
    const payment = await prisma.payment.findUnique({
      where: { razorpayOrderId: dto.razorpay_order_id },
      include: {
        order: {
          include: { items: true },
        },
        shop: true,
      },
    });

    if (!payment) {
      throw new AppError('Associated payment record not found.', 404);
    }

    // 2. Verify cryptographic signature using shop-specific credentials or global fallback
    const isValid = await verifyRazorpaySignatureForShop(
      payment.shopId,
      dto.razorpay_order_id,
      dto.razorpay_payment_id,
      dto.razorpay_signature
    );

    if (!isValid) {
      throw new AppError('Payment signature verification failed.', 400);
    }

    // If already processed, return idempotent response
    if (payment.status === PaymentStatus.PAID) {
      return {
        success: true,
        orderId: payment.order.id,
        orderCode: payment.order.orderCode,
        tokenNumber: payment.order.tokenNumber,
        status: payment.order.orderStatus,
      };
    }

    // 3. ATOMIC TRANSACTION: Payment PAID -> Order PAID/CONFIRMED -> Token Generated -> Status History
    const result = await prisma.$transaction(async (tx) => {
      // Mark payment = PAID
      await tx.payment.update({
        where: { id: payment.id },
        data: {
          status: PaymentStatus.PAID,
          razorpayPaymentId: dto.razorpay_payment_id,
          razorpaySignature: dto.razorpay_signature,
        },
      });

      const existingOrder = payment.order;
      const isEndOfMealSettlement = Boolean(existingOrder.tokenNumber);

      // Preserve existing token on end-of-meal payBill; otherwise generate fresh daily token
      const tokenNumber =
        existingOrder.tokenNumber ||
        (await generateDailyToken(tx, payment.shopId, payment.shop.name));

      const nextOrderStatus =
        existingOrder.orderStatus === OrderStatus.PENDING
          ? OrderStatus.CONFIRMED
          : existingOrder.orderStatus;

      // Mark order PAID (preserving non-PENDING orderStatus & original token)
      const updatedOrder = await tx.order.update({
        where: { id: payment.orderId },
        data: {
          paymentStatus: PaymentStatus.PAID,
          orderStatus: nextOrderStatus,
          tokenNumber,
        },
        include: {
          items: true,
        },
      });

      // Increment Offer & Coupon usage on confirmed online payment
      if (!isEndOfMealSettlement && existingOrder.offerId) {
        const offerRow = await tx.offer.findUnique({ where: { id: existingOrder.offerId } });
        if (offerRow) {
          if (offerRow.maxUsageCount !== null && offerRow.maxUsageCount !== undefined) {
            await tx.offer.updateMany({
              where: { id: offerRow.id, usageCount: { lt: offerRow.maxUsageCount } },
              data: { usageCount: { increment: 1 } },
            });
          } else {
            await tx.offer.update({
              where: { id: offerRow.id },
              data: { usageCount: { increment: 1 } },
            });
          }
        }
      }

      if (!isEndOfMealSettlement && existingOrder.couponCode) {
        const couponRow = await tx.coupon.findUnique({ where: { code: existingOrder.couponCode } });
        if (couponRow) {
          const existingUsage = await tx.couponUsage.findUnique({ where: { orderId: existingOrder.id } });
          if (!existingUsage) {
            await tx.coupon.update({
              where: { id: couponRow.id },
              data: { usageCount: { increment: 1 } },
            });
            await tx.couponUsage.create({
              data: {
                couponId: couponRow.id,
                orderId: existingOrder.id,
                customerId: existingOrder.customerId,
                customerPhone: existingOrder.customerPhone?.replace(/\D/g, '').slice(-10) || null,
                status: 'APPLIED',
              },
            });
          }
        }
      }

      // Insert status history
      await tx.orderStatusHistory.create({
        data: {
          orderId: payment.orderId,
          status: nextOrderStatus,
          notes: isEndOfMealSettlement
            ? 'End-of-meal bill settled via Razorpay'
            : 'Payment verified successfully via Razorpay',
        },
      });

      return { order: updatedOrder, tokenNumber, isEndOfMealSettlement };
    }, { timeout: 15000, maxWait: 10000 });

    // 4. Realtime Notification to Shopkeeper Dashboard (new order vs bill settlement update)
    if (result.isEndOfMealSettlement) {
      emitOrderStatusUpdate(payment.shopId, result.order.id, {
        orderId: result.order.id,
        orderCode: result.order.orderCode,
        status: result.order.orderStatus,
        paymentStatus: result.order.paymentStatus,
        tokenNumber: result.tokenNumber,
        updatedAt: result.order.updatedAt,
      });
    } else {
      emitNewOrder(payment.shopId, {
        orderId: result.order.id,
        orderCode: result.order.orderCode,
        tokenNumber: result.tokenNumber,
        tableNumber: result.order.tableNumber,
        orderType: result.order.orderType,
        paymentMethod: result.order.paymentMethod,
        paymentStatus: result.order.paymentStatus,
        subtotal: Number(result.order.subtotal),
        discountAmount: Number(result.order.discountAmount || 0),
        couponCode: result.order.couponCode,
        discountReason: result.order.discountReason,
        totalAmount: Number(result.order.totalAmount),
        items: result.order.items,
        createdAt: result.order.createdAt,
      });
    }

    return {
      success: true,
      orderId: result.order.id,
      orderCode: result.order.orderCode,
      tokenNumber: result.tokenNumber,
      tableNumber: result.order.tableNumber,
      orderType: result.order.orderType,
      status: result.order.orderStatus,
    };
  }

  /**
   * Handle Razorpay Webhooks with Signature Verification and Idempotency
   */
  async handleWebhook(rawBody: string | Buffer, signature: string, payload: any) {
    // 1. Verify Webhook Signature using dynamic DB secrets
    const isValid = await verifyRazorpayWebhookSignatureAsync(rawBody, signature);
    if (!isValid) {
      throw new AppError('Invalid webhook signature.', 400);
    }

    const eventId = payload.id;
    const eventType = payload.event;

    // 2. Check Idempotency (prevent duplicate webhook processing)
    const existingEvent = await prisma.paymentWebhookEvent.findUnique({
      where: { eventId },
    });
    if (existingEvent) {
      return { status: 'already_processed' };
    }

    // 3. Process Event
    if (eventType === 'payment.captured') {
      const paymentEntity = payload.payload?.payment?.entity;
      const razorpayOrderId = paymentEntity?.order_id;
      const razorpayPaymentId = paymentEntity?.id;

      if (razorpayOrderId) {
        const payment = await prisma.payment.findUnique({
          where: { razorpayOrderId },
          include: { order: true, shop: true },
        });

        if (payment && payment.status !== PaymentStatus.PAID) {
          await prisma.$transaction(async (tx) => {
            await tx.payment.update({
              where: { id: payment.id },
              data: {
                status: PaymentStatus.PAID,
                razorpayPaymentId,
              },
            });

            const isEndOfMealSettlement = Boolean(payment.order.tokenNumber);
            const tokenNumber =
              payment.order.tokenNumber ||
              (await generateDailyToken(tx, payment.shopId, payment.shop.name));

            const nextOrderStatus =
              payment.order.orderStatus === OrderStatus.PENDING
                ? OrderStatus.CONFIRMED
                : payment.order.orderStatus;

            const updatedOrder = await tx.order.update({
              where: { id: payment.orderId },
              data: {
                paymentStatus: PaymentStatus.PAID,
                orderStatus: nextOrderStatus,
                tokenNumber,
              },
              include: { items: true },
            });

            await tx.orderStatusHistory.create({
              data: {
                orderId: payment.orderId,
                status: nextOrderStatus,
                notes: isEndOfMealSettlement
                  ? 'End-of-meal bill settled via Razorpay Webhook'
                  : 'Payment captured via Razorpay Webhook',
              },
            });

            if (isEndOfMealSettlement) {
              emitOrderStatusUpdate(payment.shopId, updatedOrder.id, {
                orderId: updatedOrder.id,
                orderCode: updatedOrder.orderCode,
                status: updatedOrder.orderStatus,
                paymentStatus: updatedOrder.paymentStatus,
                tokenNumber,
                updatedAt: updatedOrder.updatedAt,
              });
            } else {
              emitNewOrder(payment.shopId, {
                orderId: updatedOrder.id,
                orderCode: updatedOrder.orderCode,
                tokenNumber,
                totalAmount: Number(updatedOrder.totalAmount),
                items: updatedOrder.items,
                createdAt: updatedOrder.createdAt,
              });
            }
          }, { timeout: 15000, maxWait: 10000 });
        }
      }
    } else if (eventType === 'payment.failed') {
      const paymentEntity = payload.payload?.payment?.entity;
      const razorpayOrderId = paymentEntity?.order_id;
      if (razorpayOrderId) {
        await prisma.payment.updateMany({
          where: { razorpayOrderId },
          data: { status: PaymentStatus.FAILED },
        });
      }
    }

    // 4. Save Event for Idempotency
    await prisma.paymentWebhookEvent.create({
      data: {
        eventId,
        eventType,
        payload,
        status: 'PROCESSED',
      },
    });

    return { status: 'success' };
  }
}

export const paymentService = new PaymentService();
