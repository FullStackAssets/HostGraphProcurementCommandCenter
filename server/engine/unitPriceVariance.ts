export interface UnitPriceVariance {
  normalizedAccountUnitPrice: number;
  normalizedPaidUnitPrice: number;
  variance: number;
}

/**
 * Normalizes a contracted (account) pack price and a paid pack price to a per-unit
 * basis and returns paid minus contracted. Returns null when the unit basis is unusable.
 * Shared by vendor-API reconciliation and invoice-upload reconciliation so both use one formula.
 */
export function computeUnitPriceVariance(input: {
  accountPrice: number;
  paidPrice: number;
  packQuantity: number;
  unitQuantity: number;
}): UnitPriceVariance | null {
  const totalUnits = input.packQuantity * input.unitQuantity;
  if (!Number.isFinite(totalUnits) || totalUnits <= 0) return null;
  if (!Number.isFinite(input.accountPrice) || !Number.isFinite(input.paidPrice)) return null;
  const normalizedAccountUnitPrice = input.accountPrice / totalUnits;
  const normalizedPaidUnitPrice = input.paidPrice / totalUnits;
  return {
    normalizedAccountUnitPrice,
    normalizedPaidUnitPrice,
    variance: normalizedPaidUnitPrice - normalizedAccountUnitPrice,
  };
}
