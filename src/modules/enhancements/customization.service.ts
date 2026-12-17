import { prisma } from '../../config/database';
import { AppError } from '../../middleware/error.middleware';
import { resolveShopBranch } from '../../utils/branchHelper';

export const customizationService = {
  async listGroups(shopId: number, branchIdParam?: string | number | null) {
    const branch = await resolveShopBranch(shopId, branchIdParam, false);
    return prisma.customizationGroup.findMany({
      where: {
        shopId,
        OR: [{ branchId: branch.id }, { branchId: null }],
      },
      include: {
        options: { orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] },
        products: { select: { productId: true } },
      },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    });
  },

  async createGroup(
    shopId: number,
    branchIdParam: string | number | null | undefined,
    data: {
      name: string;
      type?: 'SINGLE' | 'MULTIPLE';
      isMandatory?: boolean;
      minSelect?: number;
      maxSelect?: number;
      options?: Array<{ name: string; extraPrice?: number; isAvailable?: boolean }>;
      productIds?: number[];
    }
  ) {
    if (!data.name || !data.name.trim()) {
      throw new AppError('Group name is required', 400);
    }

    const branch = await resolveShopBranch(shopId, branchIdParam);
    const type = data.type === 'MULTIPLE' ? 'MULTIPLE' : 'SINGLE';
    const isMandatory = Boolean(data.isMandatory);
    const minSelect = isMandatory ? Math.max(1, Number(data.minSelect ?? 1)) : Math.max(0, Number(data.minSelect ?? 0));
    const maxSelect =
      type === 'SINGLE'
        ? 1
        : Math.max(minSelect || 1, Number(data.maxSelect ?? (data.options?.length || 5)));

    const group = await prisma.customizationGroup.create({
      data: {
        shopId,
        branchId: branch.id,
        name: data.name.trim(),
        type,
        isMandatory,
        minSelect,
        maxSelect,
        isActive: true,
        options: data.options?.length
          ? {
              create: data.options.map((opt, idx) => ({
                name: opt.name.trim(),
                extraPrice: Math.max(0, Number(opt.extraPrice ?? 0)),
                isAvailable: opt.isAvailable !== false,
                sortOrder: idx,
              })),
            }
          : undefined,
      },
      include: {
        options: { orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] },
        products: { select: { productId: true } },
      },
    });

    if (Array.isArray(data.productIds) && data.productIds.length > 0) {
      await this.linkProductsToGroup(shopId, group.id, data.productIds);
    }

    return prisma.customizationGroup.findUnique({
      where: { id: group.id },
      include: {
        options: { orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] },
        products: { select: { productId: true } },
      },
    });
  },

  async updateGroup(
    shopId: number,
    groupId: number,
    data: Partial<{
      name: string;
      type: 'SINGLE' | 'MULTIPLE';
      isMandatory: boolean;
      minSelect: number;
      maxSelect: number;
      isActive: boolean;
      productIds: number[];
    }>
  ) {
    const existing = await prisma.customizationGroup.findFirst({ where: { id: groupId, shopId } });
    if (!existing) throw new AppError('Customization group not found', 404);

    const nextType = data.type ?? (existing.type as 'SINGLE' | 'MULTIPLE');
    const nextMandatory = data.isMandatory !== undefined ? Boolean(data.isMandatory) : existing.isMandatory;
    const nextMin =
      data.minSelect !== undefined
        ? Math.max(nextMandatory ? 1 : 0, Number(data.minSelect))
        : nextMandatory
          ? Math.max(1, existing.minSelect)
          : existing.minSelect;
    const nextMax =
      nextType === 'SINGLE'
        ? 1
        : data.maxSelect !== undefined
          ? Math.max(nextMin || 1, Number(data.maxSelect))
          : Math.max(nextMin || 1, existing.maxSelect);

    await prisma.customizationGroup.update({
      where: { id: groupId },
      data: {
        ...(data.name !== undefined && { name: data.name.trim() }),
        type: nextType,
        isMandatory: nextMandatory,
        minSelect: nextMin,
        maxSelect: nextMax,
        ...(data.isActive !== undefined && { isActive: Boolean(data.isActive) }),
      },
    });

    if (Array.isArray(data.productIds)) {
      await this.linkProductsToGroup(shopId, groupId, data.productIds);
    }

    return prisma.customizationGroup.findUnique({
      where: { id: groupId },
      include: {
        options: { orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] },
        products: { select: { productId: true } },
      },
    });
  },

  async deleteGroup(shopId: number, groupId: number) {
    const existing = await prisma.customizationGroup.findFirst({ where: { id: groupId, shopId } });
    if (!existing) throw new AppError('Customization group not found', 404);
    await prisma.customizationGroup.delete({ where: { id: groupId } });
  },

  async addOption(
    shopId: number,
    groupId: number,
    data: { name: string; extraPrice?: number; isAvailable?: boolean }
  ) {
    const group = await prisma.customizationGroup.findFirst({ where: { id: groupId, shopId } });
    if (!group) throw new AppError('Customization group not found', 404);
    if (!data.name || !data.name.trim()) throw new AppError('Option name is required', 400);

    return prisma.customizationOption.create({
      data: {
        groupId,
        name: data.name.trim(),
        extraPrice: Math.max(0, Number(data.extraPrice ?? 0)),
        isAvailable: data.isAvailable !== false,
      },
    });
  },

  async updateOption(
    shopId: number,
    optionId: number,
    data: Partial<{ name: string; extraPrice: number; isAvailable: boolean }>
  ) {
    const option = await prisma.customizationOption.findFirst({
      where: { id: optionId, group: { shopId } },
    });
    if (!option) throw new AppError('Customization option not found', 404);

    return prisma.customizationOption.update({
      where: { id: optionId },
      data: {
        ...(data.name !== undefined && { name: data.name.trim() }),
        ...(data.extraPrice !== undefined && { extraPrice: Math.max(0, Number(data.extraPrice) || 0) }),
        ...(data.isAvailable !== undefined && { isAvailable: Boolean(data.isAvailable) }),
      },
    });
  },

  async deleteOption(shopId: number, optionId: number) {
    const option = await prisma.customizationOption.findFirst({
      where: { id: optionId, group: { shopId } },
    });
    if (!option) throw new AppError('Customization option not found', 404);
    await prisma.customizationOption.delete({ where: { id: optionId } });
  },

  async linkProductsToGroup(shopId: number, groupId: number, productIds: number[]) {
    const group = await prisma.customizationGroup.findFirst({ where: { id: groupId, shopId } });
    if (!group) throw new AppError('Customization group not found', 404);

    const validProducts = await prisma.product.findMany({
      where: { shopId, id: { in: productIds } },
      select: { id: true },
    });
    const validIds = validProducts.map((p) => p.id);

    await prisma.$transaction([
      prisma.productCustomizationGroup.deleteMany({ where: { groupId } }),
      ...(validIds.length > 0
        ? [
            prisma.productCustomizationGroup.createMany({
              data: validIds.map((productId) => ({ productId, groupId })),
              skipDuplicates: true,
            }),
          ]
        : []),
    ]);
  },

  async setProductCustomizations(shopId: number, productId: number, groupIds: number[]) {
    const product = await prisma.product.findFirst({ where: { id: productId, shopId } });
    if (!product) throw new AppError('Product not found', 404);

    const validGroups = await prisma.customizationGroup.findMany({
      where: { shopId, id: { in: groupIds } },
      select: { id: true },
    });
    const validIds = validGroups.map((g) => g.id);

    await prisma.$transaction([
      prisma.productCustomizationGroup.deleteMany({ where: { productId } }),
      ...(validIds.length > 0
        ? [
            prisma.productCustomizationGroup.createMany({
              data: validIds.map((groupId, idx) => ({ productId, groupId, sortOrder: idx })),
              skipDuplicates: true,
            }),
          ]
        : []),
    ]);

    return prisma.productCustomizationGroup.findMany({
      where: { productId },
      include: { group: { include: { options: true } } },
      orderBy: { sortOrder: 'asc' },
    });
  },
};
