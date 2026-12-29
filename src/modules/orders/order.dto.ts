import { z } from 'zod';
import { OrderStatus } from '@prisma/client';

export const checkoutItemSchema = z.object({
  productId: z.number().int().positive('productId must be a positive integer'),
  quantity: z.number().int().min(1, 'Quantity must be at least 1'),
  selectedOptionIds: z.array(z.number().int().positive()).optional().default([]),
  notes: z.string().max(200).optional(),
});

export const checkoutSchema = z
  .object({
    shopId: z.number().int().positive().optional(),
    shopSlug: z.string().optional(),
    branchId: z.number().int().positive().optional(),
    tableNumber: z.string().optional(),
    orderType: z.enum(['DINE_IN', 'TAKEAWAY']).optional().default('DINE_IN'),
    paymentMethod: z.enum(['ONLINE', 'COUNTER']).optional(),
    items: z.array(checkoutItemSchema).min(1, 'Order must contain at least 1 item'),
    customerName: z.string().optional(),
    customerPhone: z.string().optional(),
    notes: z.string().max(200).optional(),
    couponCode: z.string().optional(),
  })
  .refine((data) => data.shopId !== undefined || data.shopSlug !== undefined, {
    message: 'Either shopId or shopSlug must be provided',
  });

export const updateOrderStatusSchema = z.object({
  status: z.nativeEnum(OrderStatus),
  notes: z.string().optional(),
  estimatedPrepMinutes: z.number().int().min(1).max(180).optional(),
});

export const createOrderReviewSchema = z.object({
  rating: z.number().int().min(1).max(5),
  tags: z.array(z.string().max(40)).max(6).optional().default([]),
  comment: z.string().max(500).optional(),
});

export const manualPosOrderSchema = z.object({
  branchId: z.number().int().positive().optional(),
  orderType: z.enum(['DINE_IN', 'TAKEAWAY']).default('TAKEAWAY'),
  tableNumber: z.string().max(30).optional(),
  paymentMethod: z.enum(['CASH', 'UPI', 'CARD', 'COUNTER']).default('CASH'),
  paymentStatus: z.enum(['PAID', 'PENDING']).default('PAID'),
  markCompleted: z.boolean().optional().default(false),
  applyPackingCharge: z.boolean().optional().default(true),
  discountType: z.enum(['FIXED', 'PERCENT']).optional(),
  discountValue: z.number().min(0).optional().default(0),
  customerName: z.string().max(80).optional(),
  customerPhone: z.string().max(20).optional(),
  notes: z.string().max(200).optional(),
  items: z.array(checkoutItemSchema).min(1, 'Bill must contain at least 1 item'),
});

export type CheckoutDto = z.infer<typeof checkoutSchema>;
export type UpdateOrderStatusDto = z.infer<typeof updateOrderStatusSchema>;
export type CreateOrderReviewDto = z.infer<typeof createOrderReviewSchema>;
export type ManualPosOrderDto = z.infer<typeof manualPosOrderSchema>;
