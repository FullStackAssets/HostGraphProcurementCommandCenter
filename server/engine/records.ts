import { createHash } from 'node:crypto';
import { CsvFormatError, parseCsvRecords } from './csv';

export const LOCAL_ENGINE_CALCULATION_VERSION = 'local-invoice-contract-v1';

export interface InvoiceLine {
  id: string;
  invoiceFileId: string;
  rowNumber: number;
  vendorId: string;
  vendorName: string;
  invoiceNumber: string;
  invoiceDate: string;
  location: string;
  category: string;
  sku: string;
  description: string;
  packQuantity: number;
  unitQuantity: number;
  unit: string;
  packs: number;
  paidPackPrice: number;
}

export interface ContractPrice {
  id: string;
  contractFileId: string;
  rowNumber: number;
  vendorId: string;
  vendorName: string;
  sku: string;
  description: string;
  contractPackPrice: number;
  packQuantity: number;
  unitQuantity: number;
  unit: string;
  effectiveFrom: string;
  effectiveTo: string | null;
}

export const INVOICE_COLUMNS = [
  'vendor', 'invoice_number', 'invoice_date', 'location', 'sku', 'description',
  'pack_quantity', 'unit_quantity', 'unit', 'packs', 'paid_pack_price',
] as const;

export const CONTRACT_COLUMNS = [
  'vendor', 'sku', 'contract_pack_price', 'pack_quantity', 'unit_quantity', 'unit', 'effective_from',
] as const;

export function sha256Hex(value: string | Buffer) {
  return createHash('sha256').update(value).digest('hex');
}

export function vendorSlug(name: string) {
  return name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'unknown-vendor';
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function isRealDate(value: string) {
  if (!DATE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

class RowProblems {
  problems: string[] = [];
  add(row: number, message: string) {
    this.problems.push(`row ${row}: ${message}`);
  }
  throwIfAny(kind: string) {
    if (this.problems.length === 0) return;
    const shown = this.problems.slice(0, 5).join('; ');
    const more = this.problems.length > 5 ? ` (+${this.problems.length - 5} more)` : '';
    throw new CsvFormatError(`${kind} rejected, nothing was saved: ${shown}${more}`);
  }
}

function money(raw: string) {
  const cleaned = raw.replace(/[$,\s]/g, '');
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return Number.NaN;
  return Number(cleaned);
}

function positive(raw: string) {
  const value = Number(raw.replace(/,/g, '').trim());
  return Number.isFinite(value) && value > 0 ? value : Number.NaN;
}

export function parseInvoiceCsv(text: string, invoiceFileId: string): InvoiceLine[] {
  const records = parseCsvRecords(text, INVOICE_COLUMNS);
  if (records.length === 0) throw new CsvFormatError('Invoice file has a header but no line items.');
  const problems = new RowProblems();
  const lines: InvoiceLine[] = [];

  for (const { rowNumber, values } of records) {
    const required = ['vendor', 'invoice_number', 'location', 'sku', 'description', 'unit'] as const;
    for (const key of required) if (!values[key]) problems.add(rowNumber, `${key} is empty`);
    if (!isRealDate(values.invoice_date)) problems.add(rowNumber, 'invoice_date must be YYYY-MM-DD');
    const packQuantity = positive(values.pack_quantity);
    const unitQuantity = positive(values.unit_quantity);
    const packs = positive(values.packs);
    const paidPackPrice = money(values.paid_pack_price);
    if (Number.isNaN(packQuantity)) problems.add(rowNumber, 'pack_quantity must be a positive number');
    if (Number.isNaN(unitQuantity)) problems.add(rowNumber, 'unit_quantity must be a positive number');
    if (Number.isNaN(packs)) problems.add(rowNumber, 'packs must be a positive number');
    if (Number.isNaN(paidPackPrice) || paidPackPrice < 0) problems.add(rowNumber, 'paid_pack_price must be a non-negative amount');

    lines.push({
      id: `line-${sha256Hex(`${invoiceFileId}:${rowNumber}`).slice(0, 16)}`,
      invoiceFileId,
      rowNumber,
      vendorId: vendorSlug(values.vendor),
      vendorName: values.vendor,
      invoiceNumber: values.invoice_number,
      invoiceDate: values.invoice_date,
      location: values.location,
      category: values.category || 'Uncategorized',
      sku: values.sku.toUpperCase(),
      description: values.description,
      packQuantity,
      unitQuantity,
      unit: values.unit.toLowerCase(),
      packs,
      paidPackPrice,
    });
  }

  problems.throwIfAny('Invoice file');
  return lines;
}

export function parseContractCsv(text: string, contractFileId: string): ContractPrice[] {
  const records = parseCsvRecords(text, CONTRACT_COLUMNS);
  if (records.length === 0) throw new CsvFormatError('Contract price file has a header but no prices.');
  const problems = new RowProblems();
  const prices: ContractPrice[] = [];

  for (const { rowNumber, values } of records) {
    for (const key of ['vendor', 'sku', 'unit'] as const) if (!values[key]) problems.add(rowNumber, `${key} is empty`);
    if (!isRealDate(values.effective_from)) problems.add(rowNumber, 'effective_from must be YYYY-MM-DD');
    const effectiveTo = values.effective_to ? values.effective_to : null;
    if (effectiveTo !== null && !isRealDate(effectiveTo)) problems.add(rowNumber, 'effective_to must be YYYY-MM-DD or empty');
    if (effectiveTo !== null && isRealDate(values.effective_from) && isRealDate(effectiveTo) && effectiveTo < values.effective_from) {
      problems.add(rowNumber, 'effective_to is before effective_from');
    }
    const packQuantity = positive(values.pack_quantity);
    const unitQuantity = positive(values.unit_quantity);
    const contractPackPrice = money(values.contract_pack_price);
    if (Number.isNaN(packQuantity)) problems.add(rowNumber, 'pack_quantity must be a positive number');
    if (Number.isNaN(unitQuantity)) problems.add(rowNumber, 'unit_quantity must be a positive number');
    if (Number.isNaN(contractPackPrice) || contractPackPrice < 0) problems.add(rowNumber, 'contract_pack_price must be a non-negative amount');

    prices.push({
      id: `contract-${sha256Hex(`${contractFileId}:${rowNumber}`).slice(0, 16)}`,
      contractFileId,
      rowNumber,
      vendorId: vendorSlug(values.vendor),
      vendorName: values.vendor,
      sku: values.sku.toUpperCase(),
      description: values.description ?? '',
      contractPackPrice,
      packQuantity,
      unitQuantity,
      unit: values.unit.toLowerCase(),
      effectiveFrom: values.effective_from,
      effectiveTo,
    });
  }

  problems.throwIfAny('Contract price file');
  return prices;
}
