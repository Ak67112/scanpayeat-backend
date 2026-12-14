import { Router, Request, Response, NextFunction } from 'express';
import { orderController } from '../orders/order.controller';
import { authenticate } from '../../middleware/auth.middleware';
import { requireRole } from '../../middleware/role.middleware';
import { prisma } from '../../config/database';
import { sendSuccess } from '../../utils/response';
import { upload, uploadImageToStorage } from '../../utils/uploader';
import { AppError } from '../../middleware/error.middleware';

const router = Router();

// Customer only routes
router.use(authenticate, requireRole('CUSTOMER'));

router.get('/orders', orderController.getMyOrders);
router.get('/orders/:orderCode', orderController.getMyOrderByCode);

// Customer Table Bookings
router.get('/table-bookings', async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const bookings = await prisma.tableBooking.findMany({
      where: { customerId: req.user!.id },
      orderBy: [{ bookingDate: 'desc' }, { createdAt: 'desc' }],
      include: {
        shop: {
          select: {
            id: true,
            name: true,
            slug: true,
            address: true,
            logoUrl: true,
          },
        },
      },
    });
    sendSuccess(res, { bookings }, 'Customer table bookings retrieved', 200);
  } catch (err) {
    next(err);
  }
});

router.patch('/table-bookings/:id/cancel', async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const bookingId = parseInt(req.params.id, 10);
    if (isNaN(bookingId)) {
      throw new AppError('Invalid booking ID.', 400);
    }
    const existing = await prisma.tableBooking.findFirst({
      where: { id: bookingId, customerId: req.user!.id },
    });
    if (!existing) {
      throw new AppError('Table booking not found.', 404);
    }
    if (existing.status === 'CANCELLED' || existing.status === 'COMPLETED') {
      throw new AppError(`Cannot cancel a ${existing.status.toLowerCase()} booking.`, 400);
    }
    const booking = await prisma.tableBooking.update({
      where: { id: bookingId },
      data: { status: 'CANCELLED' },
    });
    sendSuccess(res, { booking }, 'Table reservation cancelled successfully', 200);
  } catch (err) {
    next(err);
  }
});

// Customer Profile
router.get('/profile', async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const customer = await prisma.customer.findUnique({
      where: { id: req.user!.id },
      select: {
        id: true,
        name: true,
        email: true,
        mobile: true,
        avatarUrl: true,
        createdAt: true,
      },
    });
    const safeCustomer = customer
      ? {
          ...customer,
          email:
            customer.email.endsWith('@customer.hotelkada.local') ||
            customer.email.endsWith('@customer.scanpayeat.local')
              ? null
              : customer.email,
        }
      : null;
    sendSuccess(res, { customer: safeCustomer }, 'Customer profile retrieved', 200);
  } catch (err) {
    next(err);
  }
});

router.patch('/profile', async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { name, mobile, avatarUrl } = req.body;
    const customer = await prisma.customer.update({
      where: { id: req.user!.id },
      data: {
        ...(name && { name }),
        ...(mobile !== undefined && { mobile }),
        ...(avatarUrl !== undefined && { avatarUrl }),
      },
      select: {
        id: true,
        name: true,
        email: true,
        mobile: true,
        avatarUrl: true,
      },
    });
    const safeCustomer = customer
      ? {
          ...customer,
          email:
            customer.email.endsWith('@customer.hotelkada.local') ||
            customer.email.endsWith('@customer.scanpayeat.local')
              ? null
              : customer.email,
        }
      : null;
    sendSuccess(res, { customer: safeCustomer }, 'Customer profile updated successfully', 200);
  } catch (err) {
    next(err);
  }
});

router.post(
  '/upload',
  upload.single('image'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.file) {
        throw new AppError('No image file provided', 400);
      }
      const imageUrl = await uploadImageToStorage(
        req.file.buffer,
        `avatar_${Date.now()}_${req.file.originalname}`,
        'scanpayeat/avatars'
      );
      sendSuccess(res, { imageUrl }, 'Avatar uploaded successfully', 200);
    } catch (err) {
      next(err);
    }
  }
);

export default router;
