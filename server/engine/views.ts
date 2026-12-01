import type {
  AlertsResponse,
  DashboardSummary,
  IngestionQueueResponse,
  MarginDrilldown,
  MarginGapResponse,
  MarginGapRow,
} from '../../shared/contracts/analytics';
import type { InvoiceLine } from './records';
import type { EngineState, LineResult } from './store';

const NO_BENCHMARK = 'No benchmark source connected';

export interface MarginGapFilters {
  location?: string;
  category?: string;
  dateFrom?: string;
  dateTo?: string;
}

const usd = (value: number) =>
  value.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 });

function isAll(value: string | undefined) {
  return !value || /^all\b/i.test(value.trim());
}

function isDate(value: string | undefined): value is string {
  return !!value && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

interface JoinedLine {
  line: InvoiceLine;
  result: LineResult;
}

function joinedLines(state: EngineState, filters: MarginGapFilters = {}): JoinedLine[] {
  const results = new Map(state.lineResults.map((result) => [result.lineId, result]));
  return state.invoiceLines
    .filter((line) => isAll(filters.location) || line.location === filters.location)
    .filter((line) => isAll(filters.category) || line.category === filters.category)
    .filter((line) => !isDate(filters.dateFrom) || line.invoiceDate >= filters.dateFrom)
    .filter((line) => !isDate(filters.dateTo) || line.invoiceDate <= filters.dateTo)
    .map((line) => ({ line, result: results.get(line.id) }))
    .filter((joined): joined is JoinedLine => joined.result !== undefined);
}

export function rowId(line: InvoiceLine) {
  return `${line.vendorId}--${line.sku}--${line.location}`.toLowerCase().replace(/[^a-z0-9-]+/g, '-');
}

interface RowAggregate {
  row: MarginGapRow;
  overcharge: number;
  linesOver: number;
  lines: JoinedLine[];
}

function aggregateRows(joined: JoinedLine[]): RowAggregate[] {
  const groups = new Map<string, JoinedLine[]>();
  for (const item of joined) {
    if (item.result.contractExtended === null) continue;
    const key = rowId(item.line);
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }

  return Array.from(groups.entries())
    .map(([id, items]) => {
      const first = items[0].line;
      const actualCost = items.reduce((sum, item) => sum + item.result.paidExtended, 0);
      const theoreticalCost = items.reduce((sum, item) => sum + (item.result.contractExtended ?? 0), 0);
      const overcharge = items.reduce((sum, item) => sum + Math.max(0, item.result.overchargeExtended ?? 0), 0);
      const linesOver = items.filter((item) => item.result.status === 'OVER_CONTRACT').length;
      const gapPct = theoreticalCost > 0 ? ((actualCost - theoreticalCost) / theoreticalCost) * 100 : 0;
      const issue =
        linesOver > 0
          ? `Paid above contract on ${linesOver} of ${items.length} invoice line(s): ${usd(overcharge)} detected, not yet confirmed with ${first.vendorName}.`
          : `Paid at or below contract on ${items.length} invoice line(s).`;
      return {
        row: {
          ingredientId: id,
          ingredient: first.description,
          category: first.category,
          location: first.location,
          actualCost: Math.round(actualCost * 100) / 100,
          theoreticalCost: Math.round(theoreticalCost * 100) / 100,
          gapPct: Math.round(gapPct * 10) / 10,
          benchmarkPct: 0,
          vendor: first.vendorName,
          issue,
        },
        overcharge: Math.round(overcharge * 100) / 100,
        linesOver,
        lines: items,
      };
    })
    .sort((a, b) => b.overcharge - a.overcharge);
}

export function marginGapView(state: EngineState, filters: MarginGapFilters): MarginGapResponse {
  return {
    filters: {
      location: filters.location ?? 'All locations',
      dateFrom: filters.dateFrom ?? '',
      dateTo: filters.dateTo ?? '',
      category: filters.category ?? 'All categories',
    },
    rows: aggregateRows(joinedLines(state, filters)).map((aggregate) => aggregate.row),
    benchmarkOverlay: [],
  };
}

export function marginDrilldownView(state: EngineState, ingredientId: string): MarginDrilldown | null {
  const aggregate = aggregateRows(joinedLines(state)).find((item) => item.row.ingredientId === ingredientId);
  if (!aggregate) return null;
  const { row } = aggregate;
  return {
    ingredientId,
    ingredient: row.ingredient,
    story:
      aggregate.linesOver > 0
        ? `${row.vendor} billed ${row.ingredient} at ${row.location} above the uploaded contract price on ${aggregate.linesOver} line(s). This is a detected variance from your own files, not a confirmed credit.`
        : `${row.vendor} billed ${row.ingredient} at ${row.location} at or below the uploaded contract price.`,
    invoiceDelta: `${usd(aggregate.overcharge)} over contract across ${aggregate.lines.length} invoice line(s)`,
    yieldDelta: 'No yield data connected',
    benchmarkDelta: NO_BENCHMARK,
    events: aggregate.lines
      .sort((a, b) => a.line.invoiceDate.localeCompare(b.line.invoiceDate))
      .map((item) => ({
        label: `${item.line.invoiceNumber} · ${item.line.invoiceDate}`,
        value: item.result.overchargeExtended ?? 0,
      })),
  };
}

export function dashboardView(state: EngineState): DashboardSummary {
  const joined = joinedLines(state);
  const rows = aggregateRows(joined);
  const totalOvercharge = rows.reduce((sum, row) => sum + row.overcharge, 0);
  const matched = joined.filter((item) => item.result.contractExtended !== null).length;
  const overLines = joined.filter((item) => item.result.status === 'OVER_CONTRACT').length;
  const unmatched = joined.filter((item) => item.result.status === 'NO_CONTRACT_PRICE').length;
  const unitMismatch = joined.filter((item) => item.result.status === 'INCOMPATIBLE_UNIT_BASIS').length;
  const invoiceCount = new Set(joined.map((item) => `${item.line.vendorId}:${item.line.invoiceNumber}`)).size;

  const byVendor = new Map<string, number>();
  for (const row of rows) byVendor.set(row.row.vendor, (byVendor.get(row.row.vendor) ?? 0) + row.overcharge);

  return {
    kpis: [
      {
        title: 'Detected over-contract spend',
        value: usd(totalOvercharge),
        delta: `${overLines} line(s)`,
        trend: totalOvercharge > 0 ? 'up' : 'flat',
        detail: 'Detected from your invoices and contract prices; not yet confirmed with vendors.',
      },
      {
        title: 'Invoice lines checked',
        value: String(matched),
        delta: `${unmatched} without a contract price`,
        trend: 'flat',
        detail: unitMismatch > 0 ? `${unitMismatch} line(s) need a unit review before they can be compared.` : 'Every matched line was compared on a per-unit basis.',
      },
      {
        title: 'Invoices analyzed',
        value: String(invoiceCount),
        delta: `${state.files.filter((file) => file.kind === 'INVOICE').length} file(s)`,
        trend: 'flat',
        detail: 'Counts distinct vendor invoice numbers from uploaded CSV files.',
      },
      {
        title: 'Contract prices on file',
        value: String(state.contractPrices.length),
        delta: `${state.files.filter((file) => file.kind === 'CONTRACT_PRICES').length} file(s)`,
        trend: 'flat',
        detail: 'Prices come only from contract files you uploaded.',
      },
    ],
    leakingIngredients: rows
      .filter((row) => row.overcharge > 0)
      .slice(0, 5)
      .map((row) => ({
        ingredient: row.row.ingredient,
        location: row.row.location,
        leakage: row.overcharge,
        variancePct: row.row.gapPct,
        issue: row.row.issue,
      })),
    actions: rows
      .filter((row) => row.overcharge > 0)
      .slice(0, 3)
      .map((row) => ({
        title: `Review ${row.row.vendor} pricing on ${row.row.ingredient}`,
        description: `${usd(row.overcharge)} paid above contract at ${row.row.location}. Check the contract terms before requesting a credit.`,
        owner: 'Operator',
        due: 'Next vendor review',
        severity: row.overcharge >= 100 ? 'high' : row.overcharge >= 20 ? 'medium' : 'low',
      })),
    benchmarkMix: [],
    marginBridge: Array.from(byVendor.entries())
      .filter(([, value]) => value > 0)
      .sort((a, b) => b[1] - a[1])
      .map(([label, value]) => ({ label, value: Math.round(value * 100) / 100 })),
    narrative:
      state.files.length === 0
        ? 'No invoices or contract prices uploaded yet. Upload a contract price list and invoice CSVs to compare what you paid with what you agreed to pay.'
        : `${usd(totalOvercharge)} of detected over-contract spend across ${overLines} invoice line(s). These are calculated from your uploaded files and are not confirmed savings until each vendor agrees.`,
  };
}

export function alertsView(state: EngineState): AlertsResponse {
  const lines = new Map(state.invoiceLines.map((line) => [line.id, line]));
  return {
    alerts: state.findings
      .map((finding) => {
        const line = lines.get(finding.sourceRecordIds[1]);
        const amount = finding.calculatedVariance;
        return {
          id: finding.id,
          severity: amount >= 100 ? 'critical' : amount >= 20 ? 'warning' : 'info',
          title: `${line?.vendorName ?? finding.vendorId}: ${line?.description ?? 'line item'} billed above contract`,
          detail: `${usd(amount)} over contract on invoice ${line?.invoiceNumber ?? 'unknown'} (detected, unconfirmed).`,
          timestamp: finding.sourcePeriod.from,
          location: finding.locationId,
        } as AlertsResponse['alerts'][number];
      })
      .sort((a, b) => b.timestamp.localeCompare(a.timestamp)),
  };
}

export function ingestionQueueView(state: EngineState): IngestionQueueResponse {
  return {
    items: [...state.files]
      .sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt))
      .map((file) => {
        const lines = state.invoiceLines.filter((line) => line.invoiceFileId === file.id);
        const vendors = Array.from(new Set(lines.map((line) => line.vendorName)));
        const locations = Array.from(new Set(lines.map((line) => line.location)));
        return {
          id: file.id,
          jobId: file.id,
          fileName: file.originalFilename,
          source: 'upload' as const,
          uploadedAt: file.uploadedAt,
          status: 'completed' as const,
          location: locations.length === 1 ? locations[0] : locations.length > 1 ? 'Multiple locations' : 'All locations',
          vendor: vendors.length === 1 ? vendors[0] : vendors.length > 1 ? 'Multiple vendors' : 'Contract prices',
          documentType: file.kind === 'INVOICE' ? 'Invoice CSV' : 'Contract price list',
          detail: `${file.rowCount} row(s) parsed`,
        };
      }),
  };
}
