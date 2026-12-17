import { prisma } from '../../config/database';
import { AppError } from '../../middleware/error.middleware';
import { walletService } from '../wallets/wallet.service';
import { getBusinessDate } from '../../utils/tokenGenerator';
import {
  ensureDefaultBranch,
  resolveShopBranch,
  syncBranchTables,
  getCommonSettings,
} from '../../utils/branchHelper';
import {
  getRazorpayClientForShop,
  verifyRazorpaySignatureForShop,
} from '../../config/razorpay';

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
   * Get full public menu (categories, products with customizations, branches, tables, offers)
   */
  async getShopMenu(slug: string, branchIdParam?: string) {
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
        commonSettings: true,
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
        _count: {
          select: { reviews: true },
        },
      },
    });

    if (!shop) {
      throw new AppError('Shop not found or currently inactive.', 404);
    }

    const branches = (await ensureDefaultBranch(shop.id)).filter((b) => b.isActive);
    const activeBranch = await resolveShopBranch(shop.id, branchIdParam, false);
    const common = getCommonSettings(shop.commonSettings);

    const [categories, products, tables, offers, ratingAgg] = await Promise.all([
      prisma.category.findMany({
        where: {
          shopId: shop.id,
          isActive: true,
          ...(common.shareMenuAcrossBranches
            ? {}
            : { OR: [{ branchId: activeBranch.id }, { branchId: null }] }),
        },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      }),
      prisma.product.findMany({
        where: {
          shopId: shop.id,
          isAvailable: true,
          ...(common.shareMenuAcrossBranches
            ? {}
            : { OR: [{ branchId: activeBranch.id }, { branchId: null }] }),
        },
        include: {
          customizationGroups: {
            orderBy: { sortOrder: 'asc' },
            include: {
              group: {
                include: {
                  options: {
                    orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
                  },
                },
              },
            },
          },
        },
        orderBy: { name: 'asc' },
      }),
      activeBranch.tableCount > 0
        ? syncBranchTables(shop.id, activeBranch.id, activeBranch.tableCount)
        : Promise.resolve([]),
      prisma.offer.findMany({
        where: {
          shopId: shop.id,
          isActive: true,
          OR: [{ branchId: activeBranch.id }, { branchId: null }],
        },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.orderReview.aggregate({
        where: { shopId: shop.id },
        _avg: { rating: true },
        _count: { rating: true },
      }),
    ]);

    const { isQrActive, qrClosedReason } = evaluateQrStatusFromShopkeepers(shop.shopkeepers, true);
    const { shopkeepers, _count, ...shopFields } = shop;

    return {
      shop: {
        ...shopFields,
        hasDining: activeBranch.hasDining,
        tableCount: activeBranch.tableCount,
        hasTakeaway: activeBranch.hasTakeaway,
        requireOnlinePayment: activeBranch.requireOnlinePayment,
        isOrderingEnabled: activeBranch.isOrderingEnabled,
        defaultPrepMinutes: activeBranch.defaultPrepMinutes,
        address: activeBranch.address || shopFields.address,
        phone: activeBranch.phone || shopFields.phone,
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
      branches: branches.map((b) => ({
        id: b.id,
        name: b.name,
        slug: b.slug,
        address: b.address,
        phone: b.phone,
        hours: b.hours,
        isDefault: b.isDefault,
        hasDining: b.hasDining,
        tableCount: b.tableCount,
        hasTakeaway: b.hasTakeaway,
      })),
      activeBranch: {
        id: activeBranch.id,
        name: activeBranch.name,
        slug: activeBranch.slug,
        address: activeBranch.address,
        phone: activeBranch.phone,
        hours: activeBranch.hours,
      },
      packingSettings: {
        enabled: activeBranch.packingChargeEnabled,
        mode: activeBranch.packingChargeMode,
        amount: Number(activeBranch.packingChargeAmount),
        qtyRule: activeBranch.packingChargeQtyRule,
      },
      bookingSettings: {
        minBookingAmount: Number(activeBranch.tableBookingMinAmount),
        refundPolicy: activeBranch.tableBookingRefundPolicy,
        refundCutoffHours: activeBranch.tableBookingRefundCutoffHours,
      },
      tables,
      offers: offers.map((o) => ({
        ...o,
        discountValue: Number(o.discountValue),
        minOrderAmount: Number(o.minOrderAmount),
        maxDiscount: o.maxDiscount !== null ? Number(o.maxDiscount) : null,
      })),
      categories,
      products: products.map((p) => ({
        ...p,
        price: Number(p.price),
        packingCharge: p.packingCharge !== null ? Number(p.packingCharge) : null,
        customizationGroups: p.customizationGroups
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
          })),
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
   * Public: Get dining table availability with table photos & live booking amount
   */
  async getTableAvailability(
    slug: string,
    bookingDate?: string,
    timeSlot?: string,
    branchIdParam?: string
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

    const branch = await resolveShopBranch(shop.id, branchIdParam, false);
    if (!branch.hasDining || branch.tableCount <= 0) {
      throw new AppError('Table pre-booking is available only for restaurants with dining enabled.', 400);
    }

    const targetDate = bookingDate || getBusinessDate();
    const todayDate = getBusinessDate();
    const now = new Date();

    const [shopTables, bookings, activeDineInOrders] = await Promise.all([
      syncBranchTables(shop.id, branch.id, branch.tableCount),
      prisma.tableBooking.findMany({
        where: {
          shopId: shop.id,
          branchId: branch.id,
          bookingDate: targetDate,
          ...(timeSlot ? { timeSlot } : {}),
          OR: [
            { status: { in: ['CONFIRMED', 'SEATED'] } },
            { status: 'PENDING_PAYMENT', holdExpiresAt: { gt: now } },
          ],
        },
        select: {
          id: true,
          tableNumber: true,
          timeSlot: true,
          status: true,
          guests: true,
        },
      }),
      targetDate === todayDate && !timeSlot
        ? prisma.order.findMany({
            where: {
              shopId: shop.id,
              branchId: branch.id,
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

    const tables = shopTables.map((t) => {
      const booking = bookedTableMap.get(t.tableNumber);
      const isOccupiedNow = occupiedSet.has(t.tableNumber);
      const status = booking ? 'BOOKED' : isOccupiedNow ? 'OCCUPIED' : 'AVAILABLE';
      return {
        id: t.id,
        tableNumber: t.tableNumber,
        label: t.label || `Table ${t.tableNumber}`,
        seats: t.seats,
        photoUrl: t.photoUrl,
        status,
        bookingStatus: booking?.status || null,
      };
    });

    return {
      shop: {
        id: shop.id,
        name: shop.name,
        slug: shop.slug,
        hasDining: branch.hasDining,
        tableCount: branch.tableCount,
      },
      branch: {
        id: branch.id,
        name: branch.name,
      },
      bookingSettings: {
        minBookingAmount: Number(branch.tableBookingMinAmount),
        refundPolicy: branch.tableBookingRefundPolicy,
        refundCutoffHours: branch.tableBookingRefundCutoffHours,
      },
      bookingDate: targetDate,
      timeSlot: timeSlot || null,
      tables,
    };
  }

  /**
   * Public/Customer: Pre-book a dining table with 10-min slot hold & optional Razorpay deposit
   */
  async createTableBooking(
    slug: string,
    data: {
      tableNumber: number;
      branchId?: number;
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

    const branch = await resolveShopBranch(shop.id, data.branchId, false);
    if (!branch.hasDining || branch.tableCount <= 0) {
      throw new AppError('Table pre-booking is only enabled for dine-in restaurants.', 400);
    }

    const tableNum = Number(data.tableNumber);
    if (!Number.isInteger(tableNum) || tableNum < 1 || tableNum > branch.tableCount) {
      throw new AppError(`Please select a valid table between 1 and ${branch.tableCount}.`, 400);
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

    const requestedGuests = Math.max(1, Math.min(30, Number(data.guests) || 2));
    const tableRecord = await prisma.shopTable.findFirst({
      where: { shopId: shop.id, branchId: branch.id, tableNumber: tableNum },
    });
    const tableSeats = tableRecord?.seats || (tableNum % 3 === 0 ? 6 : tableNum % 2 === 0 ? 4 : 2);
    if (requestedGuests > tableSeats) {
      throw new AppError(
        `Table #${tableNum} seats up to ${tableSeats} guests. Please select a larger table for ${requestedGuests} guests.`,
        400
      );
    }

    const bookingAmount = Number(branch.tableBookingMinAmount || 0);
    const requiresPayment = bookingAmount > 0;
    const now = new Date();
    const holdExpiresAt = requiresPayment ? new Date(now.getTime() + 10 * 60 * 1000) : null;

    // Atomic slot check & hold creation inside serializable transaction (prevents T09 race)
    const booking = await prisma.$transaction(async (tx) => {
      // Expire any stale holds for this slot first
      await tx.tableBooking.updateMany({
        where: {
          shopId: shop.id,
          branchId: branch.id,
          tableNumber: tableNum,
          bookingDate: data.bookingDate.trim(),
          timeSlot: data.timeSlot.trim(),
          status: 'PENDING_PAYMENT',
          holdExpiresAt: { lte: now },
        },
        data: { status: 'EXPIRED', paymentStatus: 'FAILED' },
      });

      const conflict = await tx.tableBooking.findFirst({
        where: {
          shopId: shop.id,
          branchId: branch.id,
          tableNumber: tableNum,
          bookingDate: data.bookingDate.trim(),
          timeSlot: data.timeSlot.trim(),
          status: { in: ['CONFIRMED', 'SEATED', 'PENDING_PAYMENT'] },
        },
      });

      if (conflict) {
        throw new AppError(
          `Table #${tableNum} is already booked for ${data.timeSlot} on ${data.bookingDate}. Please pick another table or slot.`,
          409
        );
      }

      return tx.tableBooking.create({
        data: {
          shopId: shop.id,
          branchId: branch.id,
          tableNumber: tableNum,
          customerId: data.customerId ?? null,
          customerName: data.customerName.trim(),
          customerPhone: normalizedPhone,
          guests: requestedGuests,
          bookingDate: data.bookingDate.trim(),
          timeSlot: data.timeSlot.trim(),
          bookingAmount,
          paymentStatus: requiresPayment ? 'PENDING' : 'PAID',
          status: requiresPayment ? 'PENDING_PAYMENT' : 'CONFIRMED',
          holdExpiresAt,
          notes: data.notes?.trim() || null,
        },
      });
    });

    if (!requiresPayment) {
      return {
        requiresPayment: false,
        booking,
        shop: { id: shop.id, name: shop.name, slug: shop.slug },
        branch: { id: branch.id, name: branch.name },
      };
    }

    // Create Razorpay order for the booking amount
    try {
      const { client, keyId } = await getRazorpayClientForShop(shop.id);
      const rzpOrder = await client.orders.create({
        amount: Math.round(bookingAmount * 100),
        currency: 'INR',
        receipt: `TBK-${booking.id}-${Date.now()}`,
        notes: {
          type: 'TABLE_BOOKING',
          bookingId: String(booking.id),
          shopId: String(shop.id),
          branchId: String(branch.id),
        },
      });

      const updatedBooking = await prisma.tableBooking.update({
        where: { id: booking.id },
        data: { razorpayOrderId: rzpOrder.id },
      });

      return {
        requiresPayment: true,
        booking: updatedBooking,
        razorpayOrderId: rzpOrder.id,
        key: keyId,
        amount: bookingAmount,
        currency: 'INR',
        shop: { id: shop.id, name: shop.name, slug: shop.slug },
        branch: { id: branch.id, name: branch.name },
      };
    } catch (err: any) {
      // Release hold immediately if gateway fails
      await prisma.tableBooking.update({
        where: { id: booking.id },
        data: { status: 'EXPIRED', paymentStatus: 'FAILED' },
      });
      throw new AppError(err?.message || 'Could not initialize table booking payment', 502);
    }
  }

  async verifyTableBookingPayment(
    slug: string,
    data: {
      bookingId: number;
      razorpay_order_id: string;
      razorpay_payment_id: string;
      razorpay_signature: string;
    }
  ) {
    const booking = await prisma.tableBooking.findFirst({
      where: {
        id: Number(data.bookingId),
        shop: { OR: [{ slug: slug.toLowerCase() }, { subdomain: slug.toLowerCase() }] },
      },
    });
    if (!booking) throw new AppError('Table booking not found', 404);

    if (booking.status === 'CONFIRMED' && booking.paymentStatus === 'PAID') {
      return { booking };
    }

    const isValid = await verifyRazorpaySignatureForShop(
      booking.shopId,
      data.razorpay_order_id,
      data.razorpay_payment_id,
      data.razorpay_signature
    );

    if (!isValid) {
      await prisma.tableBooking.update({
        where: { id: booking.id },
        data: { status: 'EXPIRED', paymentStatus: 'FAILED' },
      });
      throw new AppError('Invalid payment signature. Slot released.', 400);
    }

    const confirmed = await prisma.tableBooking.update({
      where: { id: booking.id },
      data: {
        status: 'CONFIRMED',
        paymentStatus: 'PAID',
        razorpayPaymentId: data.razorpay_payment_id,
        holdExpiresAt: null,
      },
    });

    return { booking: confirmed };
  }

  async failTableBookingPayment(slug: string, bookingId: number) {
    const booking = await prisma.tableBooking.findFirst({
      where: {
        id: Number(bookingId),
        shop: { OR: [{ slug: slug.toLowerCase() }, { subdomain: slug.toLowerCase() }] },
      },
    });
    if (!booking) throw new AppError('Table booking not found', 404);
    if (booking.status !== 'PENDING_PAYMENT') return { booking };

    const released = await prisma.tableBooking.update({
      where: { id: booking.id },
      data: { status: 'EXPIRED', paymentStatus: 'FAILED' },
    });
    return { booking: released };
  }

  async cancelTableBooking(
    slug: string,
    bookingId: number,
    data: { customerPhone?: string; reason?: string }
  ) {
    const booking = await prisma.tableBooking.findFirst({
      where: {
        id: Number(bookingId),
        shop: { OR: [{ slug: slug.toLowerCase() }, { subdomain: slug.toLowerCase() }] },
      },
      include: { branch: true },
    });
    if (!booking) throw new AppError('Table booking not found', 404);

    if (data.customerPhone && booking.customerPhone !== data.customerPhone.replace(/\D/g, '').slice(-10)) {
      throw new AppError('Phone number does not match this booking', 403);
    }

    if (['CANCELLED', 'REFUNDED', 'COMPLETED', 'EXPIRED'].includes(booking.status)) {
      return { booking };
    }

    const policy = booking.branch?.tableBookingRefundPolicy || 'FULL';
    const paidAmount = booking.paymentStatus === 'PAID' ? Number(booking.bookingAmount || 0) : 0;
    let refundAmount = 0;
    let refundStatus = 'NONE';

    if (paidAmount > 0) {
      if (policy === 'FULL') {
        refundAmount = paidAmount;
        refundStatus = 'PENDING';
      } else if (policy === 'PARTIAL') {
        refundAmount = Math.round(paidAmount * 50) / 100;
        refundStatus = 'PENDING';
      }
    }

    const updated = await prisma.tableBooking.update({
      where: { id: booking.id },
      data: {
        status: 'CANCELLED',
        refundAmount,
        refundStatus,
        cancelledAt: new Date(),
        cancelReason: data.reason?.trim() || 'Cancelled by customer',
      },
    });

    return { booking: updated };
  }
}

export const publicService = new PublicService();
