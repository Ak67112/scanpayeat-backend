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

export type CheckoutDto = z.infer<typeof checkoutSchema>;
export type UpdateOrderStatusDto = z.infer<typeof updateOrderStatusSchema>;
export type CreateOrderReviewDto = z.infer<typeof createOrderReviewSchema>;
