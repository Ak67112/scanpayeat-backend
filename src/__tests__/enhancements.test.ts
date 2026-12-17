import { describe, it, expect } from 'vitest';
import {
  calculateOrderBill,
  calculatePackingCharge,
  sanitizeNote,
  validateAndPriceCustomizations,
  CustomizationGroupRule,
} from '../utils/pricing';
import { checkOfferEligibility } from '../modules/enhancements/offer.service';

describe('HotelKada Enhancement Spec — Pricing, Customization, Packing & Offers (T02-T18)', () => {
  const burgerGroups: CustomizationGroupRule[] = [
    {
      id: 1,
      name: 'Size',
      type: 'SINGLE',
      isMandatory: true,
      minSelect: 1,
      maxSelect: 1,
      options: [
        { id: 101, name: 'Small', extraPrice: 0, isAvailable: true },
        { id: 102, name: 'Medium', extraPrice: 20, isAvailable: true },
        { id: 103, name: 'Large', extraPrice: 40, isAvailable: true },
      ],
    },
    {
      id: 2,
      name: 'Add Ons',
      type: 'MULTIPLE',
      isMandatory: false,
      minSelect: 0,
      maxSelect: 2,
      options: [
        { id: 201, name: 'Cheese Slice', extraPrice: 30, isAvailable: true },
        { id: 202, name: 'Fries', extraPrice: 30, isAvailable: true },
        { id: 203, name: 'Truffle Mayo', extraPrice: 25, isAvailable: false },
      ],
    },
  ];

  it('T02: Burger with Size=Large (+40), +Cheese (+30), qty 2 computes exact line total & bill', () => {
    const cust = validateAndPriceCustomizations(burgerGroups, [103, 201]);
    expect(cust.valid).toBe(true);
    expect(cust.optionsTotal).toBe(70);

    const bill = calculateOrderBill({
      items: [{ productId: 1, quantity: 2, basePrice: 100, optionsTotal: cust.optionsTotal }],
      orderType: 'TAKEAWAY',
      packingConfig: { enabled: true, mode: 'FIXED', amount: 10, qtyRule: 'PER_ORDER' },
      couponRule: { discountType: 'PERCENT', discountValue: 10, minOrderAmount: 100 },
      gstEnabled: false,
    });

    expect(bill.subtotal).toBe(340);
    expect(bill.couponDiscount).toBe(34);
    expect(bill.packingCharge).toBe(10);
    expect(bill.totalAmount).toBe(316);
  });

  it('T03: Skips mandatory Size group -> rejected', () => {
    const cust = validateAndPriceCustomizations(burgerGroups, [201]);
    expect(cust.valid).toBe(false);
    expect(cust.error).toContain('Size');
  });

  it('T04: Selecting more than maxSelect options -> rejected', () => {
    const twoMaxGroups: CustomizationGroupRule[] = [
      burgerGroups[0],
      {
        ...burgerGroups[1],
        maxSelect: 1,
      },
    ];
    const cust = validateAndPriceCustomizations(twoMaxGroups, [101, 201, 202]);
    expect(cust.valid).toBe(false);
    expect(cust.error).toContain('at most 1');
  });

  it('Unavailable option cannot be selected', () => {
    const cust = validateAndPriceCustomizations(burgerGroups, [101, 203]);
    expect(cust.valid).toBe(false);
    expect(cust.error).toContain('unavailable');
  });

  it('T05: Takeaway special notes are sanitized and capped at 200 chars', () => {
    const dirty = '  <script>Less spicy, no onion</script>   ';
    expect(sanitizeNote(dirty, 200)).toBe('scriptLess spicy, no onion/script');
    expect(sanitizeNote('a'.repeat(250), 200)?.length).toBe(200);
  });

  it('T06 & T07: Packing charge applies to Takeaway only and never to Dine-In', () => {
    const items = [{ productId: 1, quantity: 2, basePrice: 100, optionsTotal: 0 }];
    expect(
      calculatePackingCharge('TAKEAWAY', { enabled: true, mode: 'FIXED', amount: 10, qtyRule: 'PER_ORDER' }, items)
    ).toBe(10);
    expect(
      calculatePackingCharge('DINE_IN', { enabled: true, mode: 'FIXED', amount: 10, qtyRule: 'PER_ORDER' }, items)
    ).toBe(0);
    expect(
      calculatePackingCharge('TAKEAWAY', { enabled: true, mode: 'ITEM_WISE', amount: 5, qtyRule: 'PER_UNIT' }, items)
    ).toBe(10);
    expect(
      calculatePackingCharge('TAKEAWAY', { enabled: false, mode: 'FIXED', amount: 10, qtyRule: 'PER_ORDER' }, items)
    ).toBe(0);
  });

  it('T13 & T14: Offer customer-count limit, expiry, and min-order messages', () => {
    const baseOffer = {
      id: 1,
      title: 'First 50 Customers',
      offerType: 'CUSTOMER_COUNT',
      discountType: 'FIXED',
      discountValue: 50,
      minOrderAmount: 200,
      maxDiscount: null,
      validDays: [],
      startAt: null,
      endAt: null,
      maxUsageCount: 50,
      usageCount: 50,
      isActive: true,
    };
    const limitCheck = checkOfferEligibility(baseOffer, 300);
    expect(limitCheck.eligible).toBe(false);
    expect(limitCheck.reason).toContain('limit');

    const expiredCheck = checkOfferEligibility(
      { ...baseOffer, usageCount: 10, endAt: new Date(Date.now() - 60_000) },
      300
    );
    expect(expiredCheck.eligible).toBe(false);
    expect(expiredCheck.reason).toBe('This offer has ended');

    const minCheck = checkOfferEligibility({ ...baseOffer, usageCount: 10 }, 120);
    expect(minCheck.eligible).toBe(false);
    expect(minCheck.reason).toContain('Add ₹80 more');
  });

  it('T18: Discount larger than subtotal is capped and total is never negative', () => {
    const bill = calculateOrderBill({
      items: [{ productId: 1, quantity: 1, basePrice: 100, optionsTotal: 0 }],
      orderType: 'DINE_IN',
      packingConfig: { enabled: false, mode: 'FIXED', amount: 0, qtyRule: 'PER_ORDER' },
      offerRule: { discountType: 'FIXED', discountValue: 80 },
      couponRule: { discountType: 'FIXED', discountValue: 500 },
      gstEnabled: false,
    });

    expect(bill.offerDiscount).toBe(80);
    expect(bill.couponDiscount).toBe(20);
    expect(bill.totalDiscount).toBe(100);
    expect(bill.totalAmount).toBe(0);
  });
});
