import { Request, Response, NextFunction } from 'express';
import { publicService } from './public.service';
import { sendSuccess } from '../../utils/response';

export class PublicController {
  async searchCatalog(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const q = (req.query.q as string) || '';
      const result = await publicService.searchCatalog(q);
      res.setHeader('Cache-Control', 'public, max-age=5, s-maxage=10, stale-while-revalidate=30');
      sendSuccess(res, result, 'Search results retrieved successfully', 200);
    } catch (error) {
      next(error);
    }
  }

  async listShops(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const search = req.query.search as string | undefined;
      const district = req.query.district as string | undefined;
      const state = req.query.state as string | undefined;
      const hasDiningParam = req.query.hasDining as string | undefined;
      const hasDining =
        hasDiningParam === 'true' ? true : hasDiningParam === 'false' ? false : undefined;

      const shops = await publicService.listShops({
        search,
        district,
        state,
        hasDining,
      });
      res.setHeader('Cache-Control', 'public, max-age=5, s-maxage=15, stale-while-revalidate=60');
      sendSuccess(res, { shops }, 'Shops retrieved successfully', 200);
    } catch (error) {
      next(error);
    }
  }

  async getShop(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { slug } = req.params;
      const shop = await publicService.getShopBySlug(slug);
      res.setHeader('Cache-Control', 'public, max-age=5, s-maxage=15, stale-while-revalidate=60');
      sendSuccess(res, { shop }, 'Shop retrieved successfully', 200);
    } catch (error) {
      next(error);
    }
  }

  async getMenu(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { slug } = req.params;
      const branchId = req.query.branchId as string | undefined;
      const menu = await publicService.getShopMenu(slug, branchId);
      res.setHeader('Cache-Control', 'public, max-age=5, s-maxage=15, stale-while-revalidate=60');
      sendSuccess(res, menu, 'Shop menu retrieved successfully', 200);
    } catch (error) {
      next(error);
    }
  }

  async getTableAvailability(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { slug } = req.params;
      const date = req.query.date as string | undefined;
      const timeSlot = req.query.timeSlot as string | undefined;
      const branchId = req.query.branchId as string | undefined;
      const result = await publicService.getTableAvailability(slug, date, timeSlot, branchId);
      sendSuccess(res, result, 'Table availability retrieved successfully', 200);
    } catch (error) {
      next(error);
    }
  }

  async createTableBooking(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { slug } = req.params;
      const result = await publicService.createTableBooking(slug, {
        ...req.body,
        customerId: req.user?.id,
      });
      sendSuccess(res, result, 'Table pre-booked successfully!', 201);
    } catch (error) {
      next(error);
    }
  }

  async verifyTableBooking(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { slug } = req.params;
      const result = await publicService.verifyTableBookingPayment(slug, req.body);
      sendSuccess(res, result, 'Table booking payment verified!', 200);
    } catch (error) {
      next(error);
    }
  }

  async failTableBooking(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { slug, bookingId } = req.params;
      const result = await publicService.failTableBookingPayment(slug, parseInt(bookingId, 10));
      sendSuccess(res, result, 'Table booking hold released.', 200);
    } catch (error) {
      next(error);
    }
  }

  async cancelTableBooking(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { slug, bookingId } = req.params;
      const result = await publicService.cancelTableBooking(slug, parseInt(bookingId, 10), req.body || {});
      sendSuccess(res, result, 'Table booking cancelled.', 200);
    } catch (error) {
      next(error);
    }
  }

  async recordScan(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { slug } = req.params;
      const { tableNumber, qrType, token } = req.body || {};
      const ipAddress =
        (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() ||
        req.socket.remoteAddress;
      const userAgent = req.headers['user-agent'];

      const result = await publicService.recordQrScan({
        slug,
        tableNumber: tableNumber ? String(tableNumber).trim() : null,
        qrType: qrType || (tableNumber ? 'TABLE' : 'COUNTER'),
        token: token || null,
        ipAddress,
        userAgent,
      });

      sendSuccess(res, result, 'QR scan recorded successfully', 200);
    } catch (error) {
      next(error);
    }
  }
}

export const publicController = new PublicController();
