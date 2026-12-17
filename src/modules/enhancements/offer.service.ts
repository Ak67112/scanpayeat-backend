import { prisma } from '../../config/database';
import { AppError } from '../../middleware/error.middleware';
import { resolveShopBranch } from '../../utils/branchHelper';
import { calculateDiscountAmount, round2 } from '../../utils/pricing';

export interface EvaluatedOfferResult {
  appliedOffer: {
    id: number;
    title: string;
    offerType: string;
    discountType: string;
    discountValue: number;
    discountAmount: number;
  } | null;
  ineligibleNotices: Array<{
    offerId: number;
    title: string;
    reason: string;
  }>;
}

export function checkOfferEligibility(
  offer: {
    id: number;
    title: string;
    offerType: string;
    discountType: string;
    discountValue: any;
    minOrderAmount: any;
    maxDiscount: any;
    validDays: number[];
    startAt: Date | null;
    endAt: Date | null;
    maxUsageCount: number | null;
    usageCount: number;
    isActive: boolean;
  },
  subtotal: number,
  now = new Date()
): { eligible: boolean; discountAmount: number; reason?: string } {
  if (!offer.isActive) {
    return { eligible: false, discountAmount: 0, reason: 'This offer is inactive' };
  }

  if (offer.startAt && now < new Date(offer.startAt)) {
    return { eligible: false, discountAmount: 0, reason: 'This offer has not started yet' };
  }

  if (offer.endAt && now > new Date(offer.endAt)) {
    return { eligible: false, discountAmount: 0, reason: 'This offer has ended' };
  }

  if (Array.isArray(offer.validDays) && offer.validDays.length > 0) {
    const day = now.getDay();
    if (!offer.validDays.includes(day)) {
      return { eligible: false, discountAmount: 0, reason: 'Offer is not valid today' };
    }
  }

  if (offer.maxUsageCount !== null && offer.maxUsageCount !== undefined) {
    if (offer.usageCount >= offer.maxUsageCount) {
      return { eligible: false, discountAmount: 0, reason: 'Offer customer limit reached' };
    }
  }

  const minAmt = Number(offer.minOrderAmount || 0);
  if (subtotal < minAmt) {
    const diff = round2(minAmt - subtotal);
    return {
      eligible: false,
      discountAmount: 0,
      reason: `Add ₹${diff} more to unlock ${offer.title}`,
    };
  }

  const discountAmount = calculateDiscountAmount(subtotal, {
    discountType: offer.discountType as 'PERCENT' | 'FIXED',
    discountValue: Number(offer.discountValue),
    minOrderAmount: minAmt,
    maxDiscount: offer.maxDiscount !== null ? Number(offer.maxDiscount) : null,
  });

  if (discountAmount <= 0) {
    return { eligible: false, discountAmount: 0, reason: 'Offer discount is zero for this order' };
  }

  return { eligible: true, discountAmount };
}

export const offerService = {
  async listShopOffers(shopId: number, branchIdParam?: string | number | null) {
    const branch = await resolveShopBranch(shopId, branchIdParam, false);
    return prisma.offer.findMany({
      where: {
        shopId,
        OR: [{ branchId: branch.id }, { branchId: null }],
      },
      orderBy: [{ isActive: 'desc' }, { createdAt: 'desc' }],
    });
  },

  async createOffer(
    shopId: number,
    branchIdParam: string | number | null | undefined,
    data: {
      title: string;
      description?: string;
      offerType?: string;
      discountType?: 'PERCENT' | 'FIXED';
      discountValue: number;
      minOrderAmount?: number;
      maxDiscount?: number | null;
      validDays?: number[];
      startAt?: string | null;
      endAt?: string | null;
      maxUsageCount?: number | null;
      applyToAllBranches?: boolean;
      isActive?: boolean;
    }
  ) {
    if (!data.title || !data.title.trim()) {
      throw new AppError('Offer title is required', 400);
    }

    const branch = data.applyToAllBranches ? null : await resolveShopBranch(shopId, branchIdParam);

    return prisma.offer.create({
      data: {
        shopId,
        branchId: branch ? branch.id : null,
        title: data.title.trim(),
        description: data.description?.trim() || null,
        offerType: data.offerType || 'DAILY',
        discountType: data.discountType === 'FIXED' ? 'FIXED' : 'PERCENT',
        discountValue: Math.max(0, Number(data.discountValue) || 0),
        minOrderAmount: Math.max(0, Number(data.minOrderAmount) || 0),
        maxDiscount:
          data.maxDiscount !== undefined && data.maxDiscount !== null && Number(data.maxDiscount) > 0
            ? Number(data.maxDiscount)
            : null,
        validDays: Array.isArray(data.validDays) ? data.validDays : [],
        startAt: data.startAt ? new Date(data.startAt) : null,
        endAt: data.endAt ? new Date(data.endAt) : null,
        maxUsageCount:
          data.maxUsageCount !== undefined && data.maxUsageCount !== null && Number(data.maxUsageCount) > 0
            ? Number(data.maxUsageCount)
            : null,
        isActive: data.isActive !== undefined ? Boolean(data.isActive) : true,
      },
    });
  },

  async updateOffer(
    shopId: number,
    offerId: number,
    data: Partial<{
      title: string;
      description: string | null;
      offerType: string;
      discountType: 'PERCENT' | 'FIXED';
      discountValue: number;
      minOrderAmount: number;
      maxDiscount: number | null;
      validDays: number[];
      startAt: string | null;
      endAt: string | null;
      maxUsageCount: number | null;
      isActive: boolean;
    }>
  ) {
    const existing = await prisma.offer.findFirst({ where: { id: offerId, shopId } });
    if (!existing) throw new AppError('Offer not found', 404);

    return prisma.offer.update({
      where: { id: offerId },
      data: {
        ...(data.title !== undefined && { title: data.title.trim() }),
        ...(data.description !== undefined && { description: data.description }),
        ...(data.offerType !== undefined && { offerType: data.offerType }),
        ...(data.discountType !== undefined && { discountType: data.discountType }),
        ...(data.discountValue !== undefined && { discountValue: Math.max(0, Number(data.discountValue) || 0) }),
        ...(data.minOrderAmount !== undefined && { minOrderAmount: Math.max(0, Number(data.minOrderAmount) || 0) }),
        ...(data.maxDiscount !== undefined && {
          maxDiscount: data.maxDiscount !== null && Number(data.maxDiscount) > 0 ? Number(data.maxDiscount) : null,
        }),
        ...(Array.isArray(data.validDays) && { validDays: data.validDays }),
        ...(data.startAt !== undefined && { startAt: data.startAt ? new Date(data.startAt) : null }),
        ...(data.endAt !== undefined && { endAt: data.endAt ? new Date(data.endAt) : null }),
        ...(data.maxUsageCount !== undefined && {
          maxUsageCount:
            data.maxUsageCount !== null && Number(data.maxUsageCount) > 0 ? Number(data.maxUsageCount) : null,
        }),
        ...(data.isActive !== undefined && { isActive: Boolean(data.isActive) }),
      },
    });
  },

  async deleteOffer(shopId: number, offerId: number) {
    const existing = await prisma.offer.findFirst({ where: { id: offerId, shopId } });
    if (!existing) throw new AppError('Offer not found', 404);
    await prisma.offer.delete({ where: { id: offerId } });
  },

  async evaluateBestOfferForOrder(
    shopId: number,
    branchId: number | null | undefined,
    subtotal: number,
    now = new Date()
  ): Promise<EvaluatedOfferResult> {
    const offers = await prisma.offer.findMany({
      where: {
        shopId,
        isActive: true,
        OR: branchId ? [{ branchId }, { branchId: null }] : [{ branchId: null }],
      },
      orderBy: { createdAt: 'desc' },
    });

    let bestOffer: EvaluatedOfferResult['appliedOffer'] = null;
    const ineligibleNotices: EvaluatedOfferResult['ineligibleNotices'] = [];

    for (const offer of offers) {
      const check = checkOfferEligibility(offer, subtotal, now);
      if (check.eligible) {
        if (!bestOffer || check.discountAmount > bestOffer.discountAmount) {
          bestOffer = {
            id: offer.id,
            title: offer.title,
            offerType: offer.offerType,
            discountType: offer.discountType,
            discountValue: Number(offer.discountValue),
            discountAmount: check.discountAmount,
          };
        }
      } else if (check.reason) {
        ineligibleNotices.push({
          offerId: offer.id,
          title: offer.title,
          reason: check.reason,
        });
      }
    }

    return { appliedOffer: bestOffer, ineligibleNotices };
  },
};
