import { prisma } from '../../config/database';
import { AppError } from '../../middleware/error.middleware';
import {
  ensureDefaultBranch,
  getCommonSettings,
  resolveShopBranch,
  syncBranchTables,
  ShopCommonSettings,
} from '../../utils/branchHelper';
import { uploadImageToStorage } from '../../utils/uploader';

export const branchService = {
  async listBranches(shopId: number) {
    const branches = await ensureDefaultBranch(shopId);
    const shop = await prisma.shop.findUnique({
      where: { id: shopId },
      select: { commonSettings: true },
    });
    return {
      branches,
      commonSettings: getCommonSettings(shop?.commonSettings),
    };
  },

  async createBranch(
    shopId: number,
    data: {
      name: string;
      address?: string;
      phone?: string;
      hours?: string;
      hasDining?: boolean;
      tableCount?: number;
      hasTakeaway?: boolean;
      cloneMenuFromBranchId?: number;
    }
  ) {
    if (!data.name || !data.name.trim()) {
      throw new AppError('Branch name is required', 400);
    }

    await ensureDefaultBranch(shopId);
    const shop = await prisma.shop.findUnique({ where: { id: shopId } });
    if (!shop) throw new AppError('Shop not found', 404);

    const slugBase = data.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '') || 'branch';
    const slug = `${slugBase}-${Date.now().toString().slice(-4)}`;

    const branch = await prisma.branch.create({
      data: {
        shopId,
        name: data.name.trim(),
        slug,
        address: data.address?.trim() || null,
        phone: data.phone?.trim() || shop.phone || null,
        hours: data.hours?.trim() || null,
        isActive: true,
        isDefault: false,
        hasDining: Boolean(data.hasDining ?? shop.hasDining),
        tableCount: Math.max(0, Number(data.tableCount ?? shop.tableCount ?? 0)),
        hasTakeaway: data.hasTakeaway !== undefined ? Boolean(data.hasTakeaway) : shop.hasTakeaway,
        requireOnlinePayment: shop.requireOnlinePayment,
        isOrderingEnabled: shop.isOrderingEnabled,
        defaultPrepMinutes: shop.defaultPrepMinutes,
      },
    });

    if (branch.tableCount > 0) {
      await syncBranchTables(shopId, branch.id, branch.tableCount);
    }

    // Optional menu cloning into independent branch-scoped categories & products
    if (data.cloneMenuFromBranchId) {
      const sourceCategories = await prisma.category.findMany({
        where: { shopId, branchId: data.cloneMenuFromBranchId },
        include: { products: true },
      });

      for (const cat of sourceCategories) {
        const newCat = await prisma.category.create({
          data: {
            shopId,
            branchId: branch.id,
            name: cat.name,
            description: cat.description,
            sortOrder: cat.sortOrder,
            isActive: cat.isActive,
          },
        });

        for (const prod of cat.products) {
          await prisma.product.create({
            data: {
              shopId,
              branchId: branch.id,
              categoryId: newCat.id,
              name: prod.name,
              description: prod.description,
              price: prod.price,
              packingCharge: prod.packingCharge,
              imageUrl: prod.imageUrl,
              isAvailable: prod.isAvailable,
            },
          });
        }
      }
    }

    return branch;
  },

  async updateBranch(
    shopId: number,
    branchId: number,
    data: Partial<{
      name: string;
      address: string | null;
      phone: string | null;
      hours: string | null;
      isActive: boolean;
      hasDining: boolean;
      tableCount: number;
      hasTakeaway: boolean;
      requireOnlinePayment: boolean;
      isOrderingEnabled: boolean;
      defaultPrepMinutes: number;
    }>
  ) {
    const existing = await prisma.branch.findFirst({ where: { id: branchId, shopId } });
    if (!existing) throw new AppError('Branch not found', 404);

    const updated = await prisma.branch.update({
      where: { id: branchId },
      data: {
        ...(data.name !== undefined && { name: data.name.trim() }),
        ...(data.address !== undefined && { address: data.address }),
        ...(data.phone !== undefined && { phone: data.phone }),
        ...(data.hours !== undefined && { hours: data.hours }),
        ...(data.isActive !== undefined && { isActive: Boolean(data.isActive) }),
        ...(data.hasDining !== undefined && { hasDining: Boolean(data.hasDining) }),
        ...(data.tableCount !== undefined && { tableCount: Math.max(0, Number(data.tableCount) || 0) }),
        ...(data.hasTakeaway !== undefined && { hasTakeaway: Boolean(data.hasTakeaway) }),
        ...(data.requireOnlinePayment !== undefined && { requireOnlinePayment: Boolean(data.requireOnlinePayment) }),
        ...(data.isOrderingEnabled !== undefined && { isOrderingEnabled: Boolean(data.isOrderingEnabled) }),
        ...(data.defaultPrepMinutes !== undefined && { defaultPrepMinutes: Math.max(1, Number(data.defaultPrepMinutes) || 15) }),
      },
    });

    if (data.tableCount !== undefined && updated.tableCount > 0) {
      await syncBranchTables(shopId, updated.id, updated.tableCount);
    }

    return updated;
  },

  async updateCommonSettings(shopId: number, settings: ShopCommonSettings) {
    const shop = await prisma.shop.update({
      where: { id: shopId },
      data: { commonSettings: settings as any },
      select: { commonSettings: true },
    });
    return getCommonSettings(shop.commonSettings);
  },

  async getPackingSettings(shopId: number, branchIdParam?: string | number | null) {
    const branch = await resolveShopBranch(shopId, branchIdParam, false);
    return {
      branchId: branch.id,
      enabled: branch.packingChargeEnabled,
      mode: branch.packingChargeMode as 'FIXED' | 'ITEM_WISE',
      amount: Number(branch.packingChargeAmount),
      qtyRule: branch.packingChargeQtyRule as 'PER_ORDER' | 'PER_UNIT' | 'PER_LINE',
    };
  },

  async updatePackingSettings(
    shopId: number,
    branchIdParam: string | number | null | undefined,
    data: {
      enabled: boolean;
      mode: 'FIXED' | 'ITEM_WISE';
      amount: number;
      qtyRule?: 'PER_ORDER' | 'PER_UNIT' | 'PER_LINE';
    }
  ) {
    const branch = await resolveShopBranch(shopId, branchIdParam);
    if (!['FIXED', 'ITEM_WISE'].includes(data.mode)) {
      throw new AppError('Packing mode must be FIXED or ITEM_WISE', 400);
    }
    const qtyRule = data.qtyRule && ['PER_ORDER', 'PER_UNIT', 'PER_LINE'].includes(data.qtyRule)
      ? data.qtyRule
      : data.mode === 'FIXED'
        ? 'PER_ORDER'
        : 'PER_UNIT';

    const updated = await prisma.branch.update({
      where: { id: branch.id },
      data: {
        packingChargeEnabled: Boolean(data.enabled),
        packingChargeMode: data.mode,
        packingChargeAmount: Math.max(0, Number(data.amount) || 0),
        packingChargeQtyRule: qtyRule,
      },
    });

    return {
      branchId: updated.id,
      enabled: updated.packingChargeEnabled,
      mode: updated.packingChargeMode,
      amount: Number(updated.packingChargeAmount),
      qtyRule: updated.packingChargeQtyRule,
    };
  },

  async getBookingSettings(shopId: number, branchIdParam?: string | number | null) {
    const branch = await resolveShopBranch(shopId, branchIdParam, false);
    return {
      branchId: branch.id,
      minBookingAmount: Number(branch.tableBookingMinAmount),
      refundPolicy: branch.tableBookingRefundPolicy as 'FULL' | 'PARTIAL' | 'NONE',
      refundCutoffHours: branch.tableBookingRefundCutoffHours,
    };
  },

  async updateBookingSettings(
    shopId: number,
    branchIdParam: string | number | null | undefined,
    data: {
      minBookingAmount: number;
      refundPolicy?: 'FULL' | 'PARTIAL' | 'NONE';
      refundCutoffHours?: number;
    }
  ) {
    const branch = await resolveShopBranch(shopId, branchIdParam);
    const policy = data.refundPolicy && ['FULL', 'PARTIAL', 'NONE'].includes(data.refundPolicy)
      ? data.refundPolicy
      : branch.tableBookingRefundPolicy;

    const updated = await prisma.branch.update({
      where: { id: branch.id },
      data: {
        tableBookingMinAmount: Math.max(0, Number(data.minBookingAmount) || 0),
        tableBookingRefundPolicy: policy,
        ...(data.refundCutoffHours !== undefined && {
          tableBookingRefundCutoffHours: Math.max(0, Number(data.refundCutoffHours) || 0),
        }),
      },
    });

    return {
      branchId: updated.id,
      minBookingAmount: Number(updated.tableBookingMinAmount),
      refundPolicy: updated.tableBookingRefundPolicy,
      refundCutoffHours: updated.tableBookingRefundCutoffHours,
    };
  },

  async listTables(shopId: number, branchIdParam?: string | number | null) {
    const branch = await resolveShopBranch(shopId, branchIdParam, false);
    const tables = await syncBranchTables(shopId, branch.id, branch.tableCount);
    return { branchId: branch.id, tables };
  },

  async updateTable(
    shopId: number,
    tableId: number,
    data: { label?: string; seats?: number; isActive?: boolean }
  ) {
    const existing = await prisma.shopTable.findFirst({ where: { id: tableId, shopId } });
    if (!existing) throw new AppError('Table not found', 404);

    return prisma.shopTable.update({
      where: { id: tableId },
      data: {
        ...(data.label !== undefined && { label: data.label.trim() || `Table ${existing.tableNumber}` }),
        ...(data.seats !== undefined && { seats: Math.max(1, Math.min(30, Number(data.seats) || 4)) }),
        ...(data.isActive !== undefined && { isActive: Boolean(data.isActive) }),
      },
    });
  },

  async uploadTablePhoto(shopId: number, tableId: number, file: Express.Multer.File) {
    const existing = await prisma.shopTable.findFirst({ where: { id: tableId, shopId } });
    if (!existing) throw new AppError('Table not found', 404);

    const allowed = ['image/jpeg', 'image/png', 'image/webp', 'image/jpg'];
    if (!allowed.includes(file.mimetype)) {
      throw new AppError('Only JPG, PNG, and WebP images are allowed', 400);
    }
    if (file.size > 5 * 1024 * 1024) {
      throw new AppError('Table photo must be under 5 MB', 400);
    }

    const folder = `hotelkada/tables/${existing.branchId || 'main'}_${existing.id}`;
    const photoUrl = await uploadImageToStorage(
      file.buffer,
      `table_${existing.tableNumber}_${Date.now()}_${file.originalname}`,
      folder
    );

    return prisma.shopTable.update({
      where: { id: tableId },
      data: { photoUrl },
    });
  },

  async deleteTablePhoto(shopId: number, tableId: number) {
    const existing = await prisma.shopTable.findFirst({ where: { id: tableId, shopId } });
    if (!existing) throw new AppError('Table not found', 404);

    return prisma.shopTable.update({
      where: { id: tableId },
      data: { photoUrl: null },
    });
  },
};
