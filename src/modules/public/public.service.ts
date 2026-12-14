import { prisma } from '../../config/database';
import { AppError } from '../../middleware/error.middleware';
import { walletService } from '../wallets/wallet.service';
import { getBusinessDate } from '../../utils/tokenGenerator';

function evaluateQrStatusFromShopkeepers(shopkeepers: any[], isShopActive: boolean) {
  if (!isShopActive) {
    return {
      isQrActive: false,
      qrClosedReason: 'This restaurant outlet is currently inactive.',
    };
  }
  const activeKeeper = shopkeepers?.find((k) => k.isActive) || shopkeepers?.[0];
  const wallet = activeKeeper?.wallet;
  if (!wallet) {
    // Wallet not yet created — allow ordering by default
    return { isQrActive: true, qrClosedReason: null };
  }
  if (!wallet.isQrEnabled) {
    return {
      isQrActive: false,
      qrClosedReason: 'Online QR ordering is currently paused by administration.',
    };
  }
  const currentBalance = Number(wallet.balance);
  const minLimit = Number(wallet.minWalletLimit);
  if (currentBalance < minLimit) {
    return {
      isQrActive: false,
      qrClosedReason: `Online QR ordering is temporarily paused due to minimum wallet balance limit. (Current: ₹${currentBalance.toFixed(2)}, Required: ₹${minLimit.toFixed(2)}).`,
    };
  }
  return { isQrActive: true, qrClosedReason: null };
}

export class PublicService {
  /**
   * List all active shops with ratings & prep time for HotelKada discovery
   */
  async listShops(filters?: {
    search?: string;
    district?: string;
    state?: string;
    hasDining?: boolean;
  }) {
    const where: any = { isActive: true };

    if (filters?.district) {
      where.district = { equals: filters.district.trim(), mode: 'insensitive' };
    }
    if (filters?.state) {
      where.state = { equals: filters.state.trim(), mode: 'insensitive' };
    }
    if (filters?.hasDining !== undefined) {
      where.hasDining = filters.hasDining;
    }
    if (filters?.search && filters.search.trim()) {
      const q = filters.search.trim();
      where.OR = [
        { name: { contains: q, mode: 'insensitive' } },
        { description: { contains: q, mode: 'insensitive' } },
        { address: { contains: q, mode: 'insensitive' } },
        { district: { contains: q, mode: 'insensitive' } },
        {
          products: {
            some: {
              isAvailable: true,
              name: { contains: q, mode: 'insensitive' },
            },
          },
        },
      ];
    }

    const [shops, reviewStats] = await Promise.all([
      prisma.shop.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }],
        select: {
          id: true,
          name: true,
          slug: true,
          subdomain: true,
          address: true,
          state: true,
          district: true,
          phone: true,
          logoUrl: true,
          bannerUrl: true,
          description: true,
          hasDining: true,
          tableCount: true,
          hasTakeaway: true,
          requireOnlinePayment: true,
          isOrderingEnabled: true,
          defaultPrepMinutes: true,
          shopkeepers: {
            where: { isActive: true },
            orderBy: { id: 'asc' },
            select: {
              isActive: true,
              wallet: {
                select: {
                  balance: true,
                  minWalletLimit: true,
                  isQrEnabled: true,
                },
              },
            },
            take: 1,
          },
        },
      }),
      prisma.orderReview.groupBy({
        by: ['shopId'],
        _avg: { rating: true },
        _count: { rating: true },
      }),
    ]);

    const ratingMap = new Map<number, { averageRating: number; reviewCount: number }>();
    for (const stat of reviewStats) {
      ratingMap.set(stat.shopId, {
        averageRating: stat._avg.rating ? Number(stat._avg.rating.toFixed(1)) : 0,
        reviewCount: stat._count.rating || 0,
      });
    }

    return shops.map(({ shopkeepers, ...shop }) => {
      const { isQrActive, qrClosedReason } = evaluateQrStatusFromShopkeepers(shopkeepers, true);
      const ratingInfo = ratingMap.get(shop.id) || { averageRating: 0, reviewCount: 0 };
      return {
        ...shop,
        isQrActive,
        qrClosedReason,
        averageRating: ratingInfo.averageRating,
        reviewCount: ratingInfo.reviewCount,
      };
    });
  }

  /**
   * Public: Combined Search for both Hotels/Shops and Dishes
   */
  async searchCatalog(query: string) {
    const q = (query || '').trim();
    if (!q) {
      const shops = await this.listShops();
      return { shops, dishes: [] };
    }

    const [shops, rawDishes] = await Promise.all([
      this.listShops({ search: q }),
      prisma.product.findMany({
        where: {
          isAvailable: true,
          shop: { isActive: true },
          OR: [
            { name: { contains: q, mode: 'insensitive' } },
            { description: { contains: q, mode: 'insensitive' } },
          ],
        },
        take: 12,
        orderBy: { name: 'asc' },
        select: {
          id: true,
          name: true,
          price: true,
          imageUrl: true,
          description: true,
          shop: {
            select: {
              id: true,
              name: true,
              slug: true,
              district: true,
              defaultPrepMinutes: true,
              hasDining: true,
              tableCount: true,
              hasTakeaway: true,
            },
          },
        },
      }),
    ]);

    const dishes = rawDishes.map((d) => ({
      ...d,
      price: Number(d.price),
    }));

    return { shops, dishes };
  }

  /**
   * Get public shop information by slug or subdomain
   */
  async getShopBySlug(slug: string) {
    const normalizedSlug = slug.toLowerCase().trim();

    const shop = await prisma.shop.findFirst({
      where: {
        OR: [{ slug: normalizedSlug }, { subdomain: normalizedSlug }],
        isActive: true,
      },
      select: {
        id: true,
        name: true,
        slug: true,
        subdomain: true,
        address: true,
        state: true,
        district: true,
        phone: true,
        qrUrl: true,
        logoUrl: true,
        bannerUrl: true,
        description: true,
        ambienceImages: true,
        hasDining: true,
        tableCount: true,
        hasTakeaway: true,
        requireOnlinePayment: true,
        isOrderingEnabled: true,
        defaultPrepMinutes: true,
        gstEnabled: true,
        cgstRate: true,
        sgstRate: true,
        gstNumber: true,
        createdAt: true,
        shopkeepers: {
          where: { isActive: true },
          orderBy: { id: 'asc' },
          select: {
            id: true,
            name: true,
            avatarUrl: true,
            isActive: true,
            wallet: {
              select: {
                balance: true,
                minWalletLimit: true,
                isQrEnabled: true,
              },
            },
          },
          take: 1,
        },
      },
    });

    if (!shop) {
      throw new AppError('Shop not found or currently inactive.', 404);
    }

    const { isQrActive, qrClosedReason } = evaluateQrStatusFromShopkeepers(shop.shopkeepers, true);
    const sanitizedKeepers = shop.shopkeepers.map((k) => ({
      id: k.id,
      name: k.name,
      avatarUrl: k.avatarUrl,
    }));

    const ratingAgg = await prisma.orderReview.aggregate({
      where: { shopId: shop.id },
      _avg: { rating: true },
      _count: { rating: true },
    });

    return {
      ...shop,
      shopkeepers: sanitizedKeepers,
      isQrActive,
      qrClosedReason,
      averageRating: ratingAgg._avg.rating ? Number(ratingAgg._avg.rating.toFixed(1)) : 0,
      reviewCount: ratingAgg._count.rating || 0,
    };
  }

  /**
   * Get full public menu (categories and available products) for a shop in a single parallel batch
   */
  async getShopMenu(slug: string) {
    const normalizedSlug = slug.toLowerCase().trim();

    const shop = await prisma.shop.findFirst({
      where: {
        OR: [{ slug: normalizedSlug }, { subdomain: normalizedSlug }],
        isActive: true,
      },
      select: {
        id: true,
        name: true,
        slug: true,
        subdomain: true,
        address: true,
        state: true,
        district: true,
        phone: true,
        qrUrl: true,
        logoUrl: true,
        bannerUrl: true,
        description: true,
        ambienceImages: true,
        hasDining: true,
        tableCount: true,
        hasTakeaway: true,
        requireOnlinePayment: true,
        isOrderingEnabled: true,
        defaultPrepMinutes: true,
        gstEnabled: true,
        cgstRate: true,
        sgstRate: true,
        gstNumber: true,
        createdAt: true,
        shopkeepers: {
          where: { isActive: true },
          orderBy: { id: 'asc' },
          select: {
            id: true,
            name: true,
            avatarUrl: true,
            isActive: true,
            wallet: {
              select: {
                balance: true,
                minWalletLimit: true,
                isQrEnabled: true,
              },
            },
          },
          take: 1,
        },
        categories: {
          where: { isActive: true },
          orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        },
        products: {
          where: { isAvailable: true },
          orderBy: { name: 'asc' },
        },
        _count: {
          select: { reviews: true },
        },
      },
    });

    if (!shop) {
      throw new AppError('Shop not found or currently inactive.', 404);
    }

    const ratingAgg = await prisma.orderReview.aggregate({
      where: { shopId: shop.id },
      _avg: { rating: true },
      _count: { rating: true },
    });

    const { isQrActive, qrClosedReason } = evaluateQrStatusFromShopkeepers(shop.shopkeepers, true);
    const { categories, products, shopkeepers, _count, ...shopFields } = shop;

    return {
      shop: {
        ...shopFields,
        shopkeepers: shopkeepers.map((k) => ({
          id: k.id,
          name: k.name,
          avatarUrl: k.avatarUrl,
        })),
        isQrActive,
        qrClosedReason,
        averageRating: ratingAgg._avg.rating ? Number(ratingAgg._avg.rating.toFixed(1)) : 0,
        reviewCount: ratingAgg._count.rating || 0,
      },
      categories,
      products: products.map((p) => ({
        ...p,
        price: Number(p.price),
      })),
    };
  }

  /**
   * Record a QR scan event for a shop (Counter QR or Table QR)
   */
  async recordQrScan(data: {
    slug: string;
    tableNumber?: string | null;
    qrType?: string;
    token?: string;
    ipAddress?: string;
    userAgent?: string;
  }) {
    const normalizedSlug = data.slug.toLowerCase().trim();
    const shop = await prisma.shop.findFirst({
      where: {
        OR: [{ slug: normalizedSlug }, { subdomain: normalizedSlug }],
        isActive: true,
      },
      select: { id: true },
    });

    if (!shop) {
      throw new AppError('Shop not found or currently inactive.', 404);
    }

    // Normalize table number: extract digit or keep as string
    let normalizedTable: string | null = null;
    if (data.tableNumber && data.tableNumber !== '0') {
      const match = String(data.tableNumber).match(/\d+/);
      normalizedTable = match ? match[0] : String(data.tableNumber).trim();
    }

    // Debounce duplicate scans from same IP & table within 45 seconds to avoid double-counting on quick page reloads
    if (data.ipAddress) {
      const recent = await prisma.qrScan.findFirst({
        where: {
          shopId: shop.id,
          tableNumber: normalizedTable,
          ipAddress: data.ipAddress,
          createdAt: {
            gte: new Date(Date.now() - 45 * 1000),
          },
        },
        select: { id: true },
      });

      if (recent) {
        return {
          recorded: false,
          debounced: true,
          shopId: shop.id,
          tableNumber: normalizedTable,
        };
      }
    }

    const scan = await prisma.qrScan.create({
      data: {
        shopId: shop.id,
        tableNumber: normalizedTable,
        qrType: data.qrType || (normalizedTable ? 'TABLE' : 'COUNTER'),
        token: data.token || null,
        ipAddress: data.ipAddress || null,
        userAgent: data.userAgent || null,
      },
    });

    const totalScans = await prisma.qrScan.count({
      where: { shopId: shop.id },
    });

    return {
      recorded: true,
      scanId: scan.id,
      shopId: shop.id,
      tableNumber: normalizedTable,
      totalScans,
    };
  }

  /**
   * Public: Get BookMyShow-style dining table availability for a shop (only when hasDining = true)
   */
  async getTableAvailability(slug: string, bookingDate?: string, timeSlot?: string) {
    const normalizedSlug = slug.toLowerCase().trim();
    const shop = await prisma.shop.findFirst({
      where: {
        OR: [{ slug: normalizedSlug }, { subdomain: normalizedSlug }],
        isActive: true,
      },
      select: {
        id: true,
        name: true,
        slug: true,
        hasDining: true,
        tableCount: true,
      },
    });

    if (!shop) {
      throw new AppError('Shop not found or currently inactive.', 404);
    }
    if (!shop.hasDining || shop.tableCount <= 0) {
      throw new AppError('Table pre-booking is available only for restaurants with dining enabled.', 400);
    }

    const targetDate = bookingDate || getBusinessDate();
    const todayDate = getBusinessDate();

    const [bookings, activeDineInOrders] = await Promise.all([
      prisma.tableBooking.findMany({
        where: {
          shopId: shop.id,
          bookingDate: targetDate,
          ...(timeSlot ? { timeSlot } : {}),
          status: { in: ['CONFIRMED', 'SEATED'] },
        },
        select: {
          id: true,
          tableNumber: true,
          timeSlot: true,
          status: true,
          guests: true,
        },
      }),
      // Only mark tables OCCUPIED from live orders when viewing immediate/current availability (no future slot selected)
      targetDate === todayDate && !timeSlot
        ? prisma.order.findMany({
            where: {
              shopId: shop.id,
              tableNumber: { not: null },
              orderStatus: { in: ['CONFIRMED', 'PREPARING', 'READY'] },
              createdAt: { gte: new Date(Date.now() - 4 * 60 * 60 * 1000) },
            },
            select: { tableNumber: true },
          })
        : Promise.resolve([]),
    ]);

    const bookedTableMap = new Map<number, { status: string; timeSlot: string }>();
    for (const b of bookings) {
      bookedTableMap.set(b.tableNumber, { status: b.status, timeSlot: b.timeSlot });
    }

    const occupiedSet = new Set<number>();
    for (const ord of activeDineInOrders) {
      const num = parseInt(String(ord.tableNumber || '').replace(/\D+/g, ''), 10);
      if (!isNaN(num) && num > 0) occupiedSet.add(num);
    }

    const tables = Array.from({ length: shop.tableCount }, (_, idx) => {
      const tableNum = idx + 1;
      const booking = bookedTableMap.get(tableNum);
      const isOccupiedNow = occupiedSet.has(tableNum);
      const status = booking ? 'BOOKED' : isOccupiedNow ? 'OCCUPIED' : 'AVAILABLE';
      return {
        tableNumber: tableNum,
        label: `T${tableNum}`,
        seats: tableNum % 3 === 0 ? 6 : tableNum % 2 === 0 ? 4 : 2,
        status,
        bookingStatus: booking?.status || null,
      };
    });

    return {
      shop: {
        id: shop.id,
        name: shop.name,
        slug: shop.slug,
        hasDining: shop.hasDining,
        tableCount: shop.tableCount,
      },
      bookingDate: targetDate,
      timeSlot: timeSlot || null,
      tables,
    };
  }

  /**
   * Public/Customer: Pre-book a dining table (only when hasDining = true)
   */
  async createTableBooking(
    slug: string,
    data: {
      tableNumber: number;
      customerName: string;
      customerPhone: string;
      guests?: number;
      bookingDate: string;
      timeSlot: string;
      notes?: string;
      customerId?: number;
    }
  ) {
    const normalizedSlug = slug.toLowerCase().trim();
    const shop = await prisma.shop.findFirst({
      where: {
        OR: [{ slug: normalizedSlug }, { subdomain: normalizedSlug }],
        isActive: true,
      },
      select: {
        id: true,
        name: true,
        slug: true,
        hasDining: true,
        tableCount: true,
      },
    });

    if (!shop) {
      throw new AppError('Shop not found or currently inactive.', 404);
    }
    if (!shop.hasDining || shop.tableCount <= 0) {
      throw new AppError('Table pre-booking is only enabled for dine-in restaurants.', 400);
    }

    const tableNum = Number(data.tableNumber);
    if (!Number.isInteger(tableNum) || tableNum < 1 || tableNum > shop.tableCount) {
      throw new AppError(`Please select a valid table between 1 and ${shop.tableCount}.`, 400);
    }

    if (!data.customerName?.trim() || !data.customerPhone?.trim()) {
      throw new AppError('Guest name and phone number are required to book a table.', 400);
    }

    const digitsOnly = data.customerPhone.replace(/\D/g, '');
    const normalizedPhone =
      digitsOnly.length === 12 && digitsOnly.startsWith('91')
        ? digitsOnly.slice(2)
        : digitsOnly;
    if (!/^[6-9]\d{9}$/.test(normalizedPhone)) {
      throw new AppError('Please enter a valid 10-digit mobile number.', 400);
    }

    if (!data.bookingDate?.trim() || !data.timeSlot?.trim()) {
      throw new AppError('Booking date and time slot are required.', 400);
    }

    const todayDate = getBusinessDate();
    if (data.bookingDate.trim() < todayDate) {
      throw new AppError('Cannot book a table for a past date.', 400);
    }

    if (data.bookingDate.trim() === todayDate) {
      const slotMatch = data.timeSlot.trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
      if (slotMatch) {
        let hours = parseInt(slotMatch[1], 10);
        const mins = parseInt(slotMatch[2], 10);
        const ampm = slotMatch[3].toUpperCase();
        if (ampm === 'PM' && hours !== 12) hours += 12;
        if (ampm === 'AM' && hours === 12) hours = 0;
        const slotDate = new Date();
        slotDate.setHours(hours, mins, 0, 0);
        if (slotDate.getTime() <= Date.now()) {
          throw new AppError('Selected time slot has already passed for today. Please pick a future slot.', 400);
        }
      }
    }

    const requestedGuests = Math.max(1, Math.min(20, Number(data.guests) || 2));
    const tableSeats = tableNum % 3 === 0 ? 6 : tableNum % 2 === 0 ? 4 : 2;
    if (requestedGuests > tableSeats) {
      throw new AppError(
        `Table #${tableNum} seats up to ${tableSeats} guests. Please select a larger table for ${requestedGuests} guests.`,
        400
      );
    }

    const existingBooking = await prisma.tableBooking.findFirst({
      where: {
        shopId: shop.id,
        tableNumber: tableNum,
        bookingDate: data.bookingDate.trim(),
        timeSlot: data.timeSlot.trim(),
        status: { in: ['CONFIRMED', 'SEATED'] },
      },
    });

    if (existingBooking) {
      throw new AppError(
        `Table #${tableNum} is already booked for ${data.timeSlot} on ${data.bookingDate}. Please pick another table or slot.`,
        409
      );
    }

    const booking = await prisma.tableBooking.create({
      data: {
        shopId: shop.id,
        tableNumber: tableNum,
        customerId: data.customerId ?? null,
        customerName: data.customerName.trim(),
        customerPhone: normalizedPhone,
        guests: requestedGuests,
        bookingDate: data.bookingDate.trim(),
        timeSlot: data.timeSlot.trim(),
        status: 'CONFIRMED',
        notes: data.notes?.trim() || null,
      },
    });

    return {
      booking,
      shop: {
        id: shop.id,
        name: shop.name,
        slug: shop.slug,
      },
    };
  }
}

export const publicService = new PublicService();
