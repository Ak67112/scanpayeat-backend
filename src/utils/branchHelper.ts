import { prisma } from '../config/database';
import { AppError } from '../middleware/error.middleware';

export interface ShopCommonSettings {
  shareMenuAcrossBranches?: boolean;
  shareOffersAcrossBranches?: boolean;
  shareCouponsAcrossBranches?: boolean;
  sharePackingAcrossBranches?: boolean;
  shareBookingSettingsAcrossBranches?: boolean;
}

export function getCommonSettings(raw: unknown): ShopCommonSettings {
  if (!raw || typeof raw !== 'object') return {};
  return raw as ShopCommonSettings;
}

/**
 * Ensures every shop has at least one default Branch and returns all active/all branches.
 */
export async function ensureDefaultBranch(shopId: number) {
  const existing = await prisma.branch.findMany({
    where: { shopId },
    orderBy: [{ isDefault: 'desc' }, { id: 'asc' }],
  });

  if (existing.length > 0) {
    return existing;
  }

  const shop = await prisma.shop.findUnique({ where: { id: shopId } });
  if (!shop) {
    throw new AppError('Shop not found', 404);
  }

  const defaultBranch = await prisma.branch.create({
    data: {
      shopId: shop.id,
      name: 'Main Branch',
      slug: `${shop.slug}-main`,
      address: shop.address,
      phone: shop.phone,
      isActive: true,
      isDefault: true,
      hasDining: shop.hasDining,
      tableCount: shop.tableCount,
      hasTakeaway: shop.hasTakeaway,
      requireOnlinePayment: shop.requireOnlinePayment,
      isOrderingEnabled: shop.isOrderingEnabled,
      defaultPrepMinutes: shop.defaultPrepMinutes,
      packingChargeEnabled: shop.packingChargeEnabled,
      packingChargeMode: shop.packingChargeMode,
      packingChargeAmount: shop.packingChargeAmount,
      packingChargeQtyRule: shop.packingChargeQtyRule,
      tableBookingMinAmount: shop.tableBookingMinAmount,
      tableBookingRefundPolicy: shop.tableBookingRefundPolicy,
      tableBookingRefundCutoffHours: shop.tableBookingRefundCutoffHours,
    },
  });

  // Backfill legacy records with null branchId to the default branch
  await Promise.all([
    prisma.category.updateMany({ where: { shopId, branchId: null }, data: { branchId: defaultBranch.id } }),
    prisma.product.updateMany({ where: { shopId, branchId: null }, data: { branchId: defaultBranch.id } }),
    prisma.shopTable.updateMany({ where: { shopId, branchId: null }, data: { branchId: defaultBranch.id } }),
    prisma.order.updateMany({ where: { shopId, branchId: null }, data: { branchId: defaultBranch.id } }),
    prisma.tableBooking.updateMany({ where: { shopId, branchId: null }, data: { branchId: defaultBranch.id } }),
  ]);

  return [defaultBranch];
}

/**
 * Resolves and validates branchId for branch-scoped operations.
 * Rejects if a multi-branch shop omits branchId or if branchId belongs to another shop.
 */
export async function resolveShopBranch(
  shopId: number,
  rawBranchId?: string | number | null,
  requireExplicitWhenMultiBranch = true
) {
  const branches = await ensureDefaultBranch(shopId);

  if (rawBranchId !== undefined && rawBranchId !== null && rawBranchId !== '') {
    const parsedId = typeof rawBranchId === 'number' ? rawBranchId : parseInt(String(rawBranchId), 10);
    if (Number.isNaN(parsedId)) {
      throw new AppError('Invalid branchId', 400);
    }
    const found = branches.find((b) => b.id === parsedId);
    if (!found) {
      throw new AppError('Branch not found for this shop', 404);
    }
    return found;
  }

  const activeBranches = branches.filter((b) => b.isActive);
  if (requireExplicitWhenMultiBranch && activeBranches.length > 1) {
    throw new AppError('branchId is required when shop has multiple branches', 400);
  }

  return branches.find((b) => b.isDefault) || branches[0];
}

/**
 * Ensures ShopTable rows 1..tableCount exist for the branch.
 */
export async function syncBranchTables(shopId: number, branchId: number, tableCount: number) {
  const count = Math.max(0, Math.min(200, tableCount));
  const existing = await prisma.shopTable.findMany({
    where: { shopId, branchId },
    orderBy: { tableNumber: 'asc' },
  });

  const existingNumbers = new Set(existing.map((t) => t.tableNumber));
  const toCreate: Array<{
    shopId: number;
    branchId: number;
    tableNumber: number;
    label: string;
    seats: number;
    isActive: boolean;
  }> = [];

  for (let num = 1; num <= count; num++) {
    if (!existingNumbers.has(num)) {
      toCreate.push({
        shopId,
        branchId,
        tableNumber: num,
        label: `Table ${num}`,
        seats: 4,
        isActive: true,
      });
    }
  }

  if (toCreate.length > 0) {
    await prisma.shopTable.createMany({ data: toCreate, skipDuplicates: true });
  }

  return prisma.shopTable.findMany({
    where: { shopId, branchId, tableNumber: { lte: count } },
    orderBy: { tableNumber: 'asc' },
  });
}
