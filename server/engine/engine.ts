import { FindingSchema, type Finding } from '../../shared/contracts/findings';
import { computeUnitPriceVariance } from './unitPriceVariance';
import { LOCAL_ENGINE_CALCULATION_VERSION, sha256Hex, type ContractPrice, type InvoiceLine } from './records';
import type { EngineState, LineResult } from './store';

export const LOCAL_ACCOUNT_ID = 'local-pilot';
/** Per-unit differences at or below half a cent are treated as rounding, not leakage. */
export const UNIT_TOLERANCE = 0.005;

function round2(value: number) {
  return Math.round(value * 100) / 100;
}

export function findContractPrice(line: InvoiceLine, prices: readonly ContractPrice[]): ContractPrice | null {
  const candidates = prices.filter(
    (price) =>
      price.vendorId === line.vendorId &&
      price.sku === line.sku &&
      price.effectiveFrom <= line.invoiceDate &&
      (price.effectiveTo === null || price.effectiveTo >= line.invoiceDate),
  );
  if (candidates.length === 0) return null;
  // Latest effective price wins; ties go to the most recently uploaded row (stable sort over reversed upload order).
  return [...candidates].reverse().sort((a, b) => (a.effectiveFrom === b.effectiveFrom ? 0 : a.effectiveFrom < b.effectiveFrom ? 1 : -1))[0];
}

export function reconcileInvoiceLine(
  line: InvoiceLine,
  prices: readonly ContractPrice[],
  files: EngineState['files'],
  now: string,
): { result: LineResult; finding: Finding | null } {
  const paidExtended = round2(line.paidPackPrice * line.packs);
  const base: LineResult = {
    lineId: line.id,
    status: 'NO_CONTRACT_PRICE',
    contractPriceId: null,
    normalizedContractUnitPrice: null,
    normalizedPaidUnitPrice: null,
    unitVariance: null,
    paidExtended,
    contractExtended: null,
    overchargeExtended: null,
    findingId: null,
  };

  const contract = findContractPrice(line, prices);
  if (!contract) return { result: base, finding: null };
  if (contract.unit !== line.unit) {
    return { result: { ...base, status: 'INCOMPATIBLE_UNIT_BASIS', contractPriceId: contract.id }, finding: null };
  }

  // Express the contracted price on the invoice line's pack basis, then use the shared formula.
  const contractUnitPrice = contract.contractPackPrice / (contract.packQuantity * contract.unitQuantity);
  const invoiceUnitsPerPack = line.packQuantity * line.unitQuantity;
  const variance = computeUnitPriceVariance({
    accountPrice: contractUnitPrice * invoiceUnitsPerPack,
    paidPrice: line.paidPackPrice,
    packQuantity: line.packQuantity,
    unitQuantity: line.unitQuantity,
  });
  if (!variance) return { result: { ...base, status: 'INCOMPATIBLE_UNIT_BASIS', contractPriceId: contract.id }, finding: null };

  const unitsBought = invoiceUnitsPerPack * line.packs;
  const contractExtended = round2(variance.normalizedAccountUnitPrice * unitsBought);
  const overchargeExtended = round2(variance.variance * unitsBought);
  const status = variance.variance > UNIT_TOLERANCE ? 'OVER_CONTRACT' : variance.variance < -UNIT_TOLERANCE ? 'UNDER_CONTRACT' : 'AT_CONTRACT';
  const result: LineResult = {
    ...base,
    status,
    contractPriceId: contract.id,
    normalizedContractUnitPrice: variance.normalizedAccountUnitPrice,
    normalizedPaidUnitPrice: variance.normalizedPaidUnitPrice,
    unitVariance: variance.variance,
    contractExtended,
    overchargeExtended,
  };
  if (status !== 'OVER_CONTRACT') return { result, finding: null };

  const invoiceFile = files.find((file) => file.id === line.invoiceFileId);
  const contractFile = files.find((file) => file.id === contract.contractFileId);
  const findingId = `finding-${sha256Hex(`${line.id}:${contract.id}:${LOCAL_ENGINE_CALCULATION_VERSION}`).slice(0, 20)}`;
  const finding = FindingSchema.parse({
    id: findingId,
    accountId: LOCAL_ACCOUNT_ID,
    locationId: line.location,
    vendorId: line.vendorId,
    sourceRecordIds: [line.invoiceFileId, line.id, contract.id],
    sourcePeriod: { from: line.invoiceDate, to: line.invoiceDate },
    observedAmount: paidExtended,
    calculatedVariance: overchargeExtended,
    calculationMethod: 'invoice-vs-contract-unit-price-variance (extended USD)',
    calculationVersion: LOCAL_ENGINE_CALCULATION_VERSION,
    confidence: 1,
    evidenceState: 'DETECTED',
    reviewerState: 'UNREVIEWED',
    createdAt: now,
    updatedAt: now,
    provenance: [
      {
        sourceSystem: 'invoice-upload',
        sourceRecordId: invoiceFile?.checksumSha256 ?? line.invoiceFileId,
        locator: `${invoiceFile?.originalFilename ?? 'invoice'}#row${line.rowNumber}`,
      },
      {
        sourceSystem: 'contract-price-upload',
        sourceRecordId: contractFile?.checksumSha256 ?? contract.contractFileId,
        locator: `${contractFile?.originalFilename ?? 'contract'}#row${contract.rowNumber}`,
      },
    ],
  });
  return { result: { ...result, findingId }, finding };
}

/** Recomputes every line against the current contract prices. Deterministic for a given state. */
export function recomputeAll(state: EngineState, now = new Date().toISOString()) {
  const lineResults: LineResult[] = [];
  const findings: Finding[] = [];
  for (const line of state.invoiceLines) {
    const { result, finding } = reconcileInvoiceLine(line, state.contractPrices, state.files, now);
    lineResults.push(result);
    if (finding) findings.push(finding);
  }
  state.lineResults = lineResults;
  state.findings = findings;
  state.recomputedAt = now;
}
