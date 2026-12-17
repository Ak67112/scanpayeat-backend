export interface SelectedOptionInput {
  groupId: number;
  groupName: string;
  optionId: number;
  optionName: string;
  extraPrice: number;
}

export interface CustomizationGroupRule {
  id: number;
  name: string;
  type: 'SINGLE' | 'MULTIPLE';
  isMandatory: boolean;
  minSelect: number;
  maxSelect: number;
  options: Array<{
    id: number;
    name: string;
    extraPrice: number;
    isAvailable: boolean;
  }>;
}

export interface PackingChargeConfig {
  enabled: boolean;
  mode: 'FIXED' | 'ITEM_WISE';
  amount: number;
  qtyRule: 'PER_ORDER' | 'PER_UNIT' | 'PER_LINE';
}

export interface DiscountRuleInput {
  discountType: 'PERCENT' | 'FIXED';
  discountValue: number;
  minOrderAmount?: number;
  maxDiscount?: number | null;
}

export interface BillLineItem {
  productId: number;
  quantity: number;
  basePrice: number;
  optionsTotal: number;
  itemPackingCharge?: number | null;
}

export interface BillCalculationResult {
  subtotal: number;
  offerDiscount: number;
  couponDiscount: number;
  totalDiscount: number;
  taxableAmount: number;
  packingCharge: number;
  cgstAmount: number;
  sgstAmount: number;
  tax: number;
  totalAmount: number;
}

export function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function sanitizeNote(note?: string | null, maxLen = 200): string | null {
  if (!note) return null;
  const cleaned = String(note)
    .replace(/[<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
  return cleaned.length > 0 ? cleaned : null;
}

export function validateAndPriceCustomizations(
  groups: CustomizationGroupRule[],
  selectedOptionIds: number[]
): {
  valid: boolean;
  error?: string;
  selectedOptions: SelectedOptionInput[];
  optionsTotal: number;
} {
  const selectedSet = new Set(selectedOptionIds);
  const selectedOptions: SelectedOptionInput[] = [];
  let optionsTotal = 0;

  for (const group of groups) {
    const chosenInGroup = group.options.filter((opt) => selectedSet.has(opt.id));

    for (const opt of chosenInGroup) {
      if (!opt.isAvailable) {
        return {
          valid: false,
          error: `"${opt.name}" in ${group.name} is currently unavailable`,
          selectedOptions: [],
          optionsTotal: 0,
        };
      }
    }

    const effectiveMin = group.isMandatory ? Math.max(1, group.minSelect || 1) : (group.minSelect || 0);
    const effectiveMax = group.type === 'SINGLE' ? 1 : Math.max(1, group.maxSelect || group.options.length || 1);

    if (chosenInGroup.length < effectiveMin) {
      return {
        valid: false,
        error: `Please select at least ${effectiveMin} option${effectiveMin > 1 ? 's' : ''} for ${group.name}`,
        selectedOptions: [],
        optionsTotal: 0,
      };
    }

    if (chosenInGroup.length > effectiveMax) {
      return {
        valid: false,
        error: `You can select at most ${effectiveMax} option${effectiveMax > 1 ? 's' : ''} for ${group.name}`,
        selectedOptions: [],
        optionsTotal: 0,
      };
    }

    for (const opt of chosenInGroup) {
      const price = Number(opt.extraPrice || 0);
      optionsTotal += price;
      selectedOptions.push({
        groupId: group.id,
        groupName: group.name,
        optionId: opt.id,
        optionName: opt.name,
        extraPrice: round2(price),
      });
    }
  }

  return {
    valid: true,
    selectedOptions,
    optionsTotal: round2(optionsTotal),
  };
}

export function calculateDiscountAmount(baseAmount: number, rule: DiscountRuleInput): number {
  if (baseAmount <= 0) return 0;
  if (rule.minOrderAmount && baseAmount < rule.minOrderAmount) return 0;

  let discount =
    rule.discountType === 'PERCENT'
      ? (baseAmount * Number(rule.discountValue)) / 100
      : Number(rule.discountValue);

  if (rule.maxDiscount !== undefined && rule.maxDiscount !== null && Number(rule.maxDiscount) > 0) {
    discount = Math.min(discount, Number(rule.maxDiscount));
  }

  discount = Math.max(0, Math.min(discount, baseAmount));
  return round2(discount);
}

export function calculatePackingCharge(
  orderType: string,
  config: PackingChargeConfig,
  items: BillLineItem[]
): number {
  if (orderType !== 'TAKEAWAY' || !config.enabled) {
    return 0;
  }

  if (config.mode === 'FIXED') {
    return round2(Math.max(0, Number(config.amount || 0)));
  }

  // ITEM_WISE
  let total = 0;
  for (const item of items) {
    const perItem =
      item.itemPackingCharge !== undefined && item.itemPackingCharge !== null
        ? Number(item.itemPackingCharge)
        : Number(config.amount || 0);
    if (perItem <= 0) continue;

    if (config.qtyRule === 'PER_LINE') {
      total += perItem;
    } else {
      // PER_UNIT default
      total += perItem * item.quantity;
    }
  }

  return round2(Math.max(0, total));
}

/**
 * Agreed calculation order (Section 7):
 * Subtotal -> offer discount -> coupon discount -> packing charge -> taxes -> total
 */
export function calculateOrderBill(params: {
  items: BillLineItem[];
  orderType: 'DINE_IN' | 'TAKEAWAY';
  packingConfig: PackingChargeConfig;
  offerRule?: DiscountRuleInput | null;
  couponRule?: DiscountRuleInput | null;
  gstEnabled?: boolean;
  cgstRate?: number;
  sgstRate?: number;
}): BillCalculationResult {
  const subtotal = round2(
    params.items.reduce(
      (sum, item) => sum + (Number(item.basePrice) + Number(item.optionsTotal)) * item.quantity,
      0
    )
  );

  // 1. Offer discount (capped to subtotal)
  const offerDiscount = params.offerRule
    ? calculateDiscountAmount(subtotal, params.offerRule)
    : 0;
  const afterOffer = round2(Math.max(0, subtotal - offerDiscount));

  // 2. Coupon discount (capped to remaining subtotal after offer)
  const couponDiscount = params.couponRule
    ? calculateDiscountAmount(afterOffer, params.couponRule)
    : 0;
  const totalDiscount = round2(Math.min(subtotal, offerDiscount + couponDiscount));

  // 3. Packing charge (takeaway only)
  const packingCharge = calculatePackingCharge(
    params.orderType,
    params.packingConfig,
    params.items
  );

  // 4. Taxable amount & GST
  const taxableAmount = round2(Math.max(0, subtotal - totalDiscount + packingCharge));
  const cgstRate = params.gstEnabled ? Number(params.cgstRate || 0) : 0;
  const sgstRate = params.gstEnabled ? Number(params.sgstRate || 0) : 0;
  const cgstAmount = params.gstEnabled ? round2((taxableAmount * cgstRate) / 100) : 0;
  const sgstAmount = params.gstEnabled ? round2((taxableAmount * sgstRate) / 100) : 0;
  const tax = round2(cgstAmount + sgstAmount);

  // 5. Final total (never negative)
  const totalAmount = round2(Math.max(0, taxableAmount + tax));

  return {
    subtotal,
    offerDiscount,
    couponDiscount,
    totalDiscount,
    taxableAmount,
    packingCharge,
    cgstAmount,
    sgstAmount,
    tax,
    totalAmount,
  };
}
