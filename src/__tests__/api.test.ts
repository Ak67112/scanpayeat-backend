import { describe, it, expect } from 'vitest';
import request from 'supertest';
import app from '../app';
import { createShopSchema, updateShopSchema } from '../modules/admin/admin.dto';
import {
  checkoutSchema,
  updateOrderStatusSchema,
  createOrderReviewSchema,
} from '../modules/orders/order.dto';

describe('ScanPayEat API & DTO Verification Suite', () => {
  it('GET /health returns 200 healthy status', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.status).toBe('healthy');
  });

  it('GET /api/customer/table-bookings requires customer authentication (401)', async () => {
    const res = await request(app).get('/api/customer/table-bookings');
    expect(res.status).toBe(401);
    expect(res.body.success).toBe(false);
  });

  it('createShopSchema & updateShopSchema persist hasTakeaway and requireOnlinePayment', () => {
    const createParsed = createShopSchema.parse({
      name: 'Zorro Desserts',
      slug: 'zorro-test',
      subdomain: 'zorro-test',
      hasDining: true,
      tableCount: 5,
      hasTakeaway: false,
      requireOnlinePayment: false,
    });
    expect(createParsed.hasTakeaway).toBe(false);
    expect(createParsed.requireOnlinePayment).toBe(false);

    const updateParsed = updateShopSchema.parse({
      hasTakeaway: true,
      requireOnlinePayment: false,
    });
    expect(updateParsed.hasTakeaway).toBe(true);
    expect(updateParsed.requireOnlinePayment).toBe(false);
  });

  it('checkoutSchema, updateOrderStatusSchema & createOrderReviewSchema validate properly', () => {
    const checkoutParsed = checkoutSchema.parse({
      shopId: 1,
      orderType: 'DINE_IN',
      paymentMethod: 'COUNTER',
      tableNumber: '3',
      items: [{ productId: 10, quantity: 2 }],
    });
    expect(checkoutParsed.paymentMethod).toBe('COUNTER');

    const statusParsed = updateOrderStatusSchema.parse({
      status: 'PREPARING',
      estimatedPrepMinutes: 20,
    });
    expect(statusParsed.estimatedPrepMinutes).toBe(20);

    const reviewParsed = createOrderReviewSchema.parse({
      rating: 5,
      tags: ['Fast Prep', 'Tasty Food'],
      comment: 'Awesome experience',
    });
    expect(reviewParsed.rating).toBe(5);
  });
});
