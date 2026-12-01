import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer, type RequestListener, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AlertsResponseSchema,
  DashboardSummarySchema,
  IngestionQueueResponseSchema,
  MarginDrilldownSchema,
  MarginGapResponseSchema,
} from '../shared/contracts/analytics';
import { FindingSchema } from '../shared/contracts/findings';
import { createApp } from '../server/app';
import { parseCsv } from '../server/engine/csv';
import { findContractPrice, reconcileInvoiceLine } from '../server/engine/engine';
import { parseContractCsv, parseInvoiceCsv } from '../server/engine/records';
import { validateInvoiceUpload } from '../server/invoices/uploadGuard';

// Synthetic test-only records. They never load into a running app.
const CONTRACT_CSV = [
  'vendor,sku,description,contract_pack_price,pack_quantity,unit_quantity,unit,effective_from,effective_to',
  'Test Foods,MOZZ-01,Mozzarella 6/5lb,90.00,6,5,lb,2026-01-01,',
  'Test Foods,OIL-01,"Fryer oil, 35lb",42.00,1,35,lb,2026-01-01,2026-06-30',
  'Test Foods,OIL-01,"Fryer oil, 35lb",45.50,1,35,lb,2026-07-01,',
].join('\n');

const INVOICE_CSV = [
  'vendor,invoice_number,invoice_date,location,category,sku,description,pack_quantity,unit_quantity,unit,packs,paid_pack_price',
  'Test Foods,INV-100,2026-09-14,Kitchen A,Dairy,MOZZ-01,Mozzarella 6/5lb,6,5,lb,2,"$96.00"',
  'Test Foods,INV-100,2026-09-14,Kitchen A,Dry goods,OIL-01,"Fryer oil, 35lb",1,35,lb,3,45.50',
  'Test Foods,INV-101,2026-09-21,Kitchen A,Produce,LEM-01,Lemons 115ct,1,115,ea,1,38.00',
].join('\r\n');

const servers: Server[] = [];
const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hostgraph-engine-'));
  dirs.push(dir);
  return dir;
}

async function listen(listener: RequestListener) {
  const server = createServer(listener);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No test server address');
  return `http://127.0.0.1:${address.port}`;
}

async function upload(host: string, route: string, text: string, name: string, mime = 'text/csv') {
  const form = new FormData();
  form.append('file', new Blob([text], { type: mime }), name);
  return fetch(`${host}${route}`, { method: 'POST', body: form });
}

describe('local margin engine: parsing', () => {
  it('reads quoted fields, escaped quotes and CRLF line endings', () => {
    expect(parseCsv('a,"b, c","d ""e"""\r\n1,2,3')).toEqual([
      ['a', 'b, c', 'd "e"'],
      ['1', '2', '3'],
    ]);
  });

  it('rejects an invoice file with bad rows and names them', () => {
    const bad = INVOICE_CSV.replace('2026-09-21', '09/21/2026').replace('"$96.00"', 'ninety');
    expect(() => parseInvoiceCsv(bad, 'inv-x')).toThrow(/row 2: paid_pack_price.*row 4: invoice_date/);
  });

  it('upload guard accepts quoted fields that contain commas', () => {
    expect(validateInvoiceUpload(Buffer.from(CONTRACT_CSV), 'contract.csv', 'text/csv').mimeType).toBe('text/csv');
    expect(() => validateInvoiceUpload(Buffer.from('a,b\n"1,2'), 'x.csv', 'text/csv')).toThrow(/quote/);
  });

  it('rejects a file missing required columns', () => {
    expect(() => parseContractCsv('vendor,sku\nA,B', 'ctr-x')).toThrow(/Missing required column/);
  });
});

describe('local margin engine: reconciliation math', () => {
  const contracts = parseContractCsv(CONTRACT_CSV, 'ctr-1');
  const lines = parseInvoiceCsv(INVOICE_CSV, 'inv-1');
  const files = [
    { id: 'ctr-1', kind: 'CONTRACT_PRICES' as const, checksumSha256: 'a'.repeat(64), originalFilename: 'contract.csv', uploadedAt: '2026-09-30T00:00:00.000Z', rowCount: 3 },
    { id: 'inv-1', kind: 'INVOICE' as const, checksumSha256: 'b'.repeat(64), originalFilename: 'invoice.csv', uploadedAt: '2026-09-30T00:00:00.000Z', rowCount: 3 },
  ];

  it('flags a line billed above contract with the extended overcharge', () => {
    const { result, finding } = reconcileInvoiceLine(lines[0], contracts, files, '2026-09-30T00:00:00.000Z');
    // Contract $90 / 30 lb = $3.00/lb; paid $96 / 30 lb = $3.20/lb; 60 lb bought => $12.00 over.
    expect(result.status).toBe('OVER_CONTRACT');
    expect(result.normalizedContractUnitPrice).toBeCloseTo(3);
    expect(result.normalizedPaidUnitPrice).toBeCloseTo(3.2);
    expect(result.paidExtended).toBe(192);
    expect(result.contractExtended).toBe(180);
    expect(result.overchargeExtended).toBe(12);
    expect(FindingSchema.parse(finding).evidenceState).toBe('DETECTED');
    expect(finding?.provenance.map((entry) => entry.locator)).toEqual(['invoice.csv#row2', 'contract.csv#row2']);
  });

  it('uses the contract price effective on the invoice date', () => {
    expect(findContractPrice(lines[1], contracts)?.contractPackPrice).toBe(45.5);
    const { result, finding } = reconcileInvoiceLine(lines[1], contracts, files, '2026-09-30T00:00:00.000Z');
    expect(result.status).toBe('AT_CONTRACT');
    expect(finding).toBeNull();
  });

  it('never invents a price for an item with no contract', () => {
    const { result, finding } = reconcileInvoiceLine(lines[2], contracts, files, '2026-09-30T00:00:00.000Z');
    expect(result.status).toBe('NO_CONTRACT_PRICE');
    expect(result.contractExtended).toBeNull();
    expect(finding).toBeNull();
  });

  it('refuses to compare different units', () => {
    const kgContract = parseContractCsv(CONTRACT_CSV.replace('6,5,lb,2026-01-01,', '6,5,kg,2026-01-01,'), 'ctr-2');
    expect(reconcileInvoiceLine(lines[0], kgContract, files, '2026-09-30T00:00:00.000Z').result.status).toBe('INCOMPATIBLE_UNIT_BASIS');
  });
});

describe('local margin engine: HTTP routes', () => {
  it('turns an uploaded invoice into a margin finding the UI schemas accept', async () => {
    const dataDir = tempDir();
    const host = await listen(createApp({ localEngineDataDir: dataDir, staticPath: tempDir() }));

    // Invoice first, contract second: the engine must recompute when prices arrive.
    const invoiceResponse = await upload(host, '/api/v1/invoices/upload', INVOICE_CSV, 'invoice-sept.csv');
    expect(invoiceResponse.status).toBe(201);
    const contractResponse = await upload(host, '/api/v1/contract-prices/upload', CONTRACT_CSV, 'contract-2026.csv');
    expect(contractResponse.status).toBe(201);
    expect(await contractResponse.json()).toMatchObject({ rows: 3, totalFindings: 1 });

    const gap = MarginGapResponseSchema.parse(
      await (await fetch(`${host}/api/v1/margin-gap?location=All%20Boston%20locations&category=All%20categories&dateFrom=2026-09-01&dateTo=2026-09-30`)).json(),
    );
    expect(gap.rows).toHaveLength(2);
    expect(gap.rows[0]).toMatchObject({ ingredient: 'Mozzarella 6/5lb', actualCost: 192, theoreticalCost: 180, gapPct: 6.7, vendor: 'Test Foods' });
    expect(gap.benchmarkOverlay).toEqual([]);

    const filtered = MarginGapResponseSchema.parse(await (await fetch(`${host}/api/v1/margin-gap?category=Dairy&dateFrom=2026-10-01`)).json());
    expect(filtered.rows).toHaveLength(0);

    const drill = MarginDrilldownSchema.parse(await (await fetch(`${host}/api/v1/margin-gap/${gap.rows[0].ingredientId}/drilldown`)).json());
    expect(drill.events).toEqual([{ label: 'INV-100 · 2026-09-14', value: 12 }]);

    const dashboard = DashboardSummarySchema.parse(await (await fetch(`${host}/api/v1/dashboard/summary`)).json());
    expect(dashboard.kpis[0]).toMatchObject({ title: 'Detected over-contract spend', value: '$12.00' });
    expect(dashboard.kpis[1].delta).toBe('1 without a contract price');
    expect(dashboard.narrative).toMatch(/not confirmed savings/);

    const alerts = AlertsResponseSchema.parse(await (await fetch(`${host}/api/v1/alerts`)).json());
    expect(alerts.alerts).toHaveLength(1);
    expect(alerts.alerts[0].severity).toBe('info');

    const queue = IngestionQueueResponseSchema.parse(await (await fetch(`${host}/api/v1/invoices/queue`)).json());
    expect(queue.items.map((item) => item.documentType).sort()).toEqual(['Contract price list', 'Invoice CSV']);
  });

  it('recognizes a contract price list sent through the invoice upload panel', async () => {
    const host = await listen(createApp({ localEngineDataDir: tempDir(), staticPath: tempDir() }));
    const response = await upload(host, '/api/v1/invoices/upload', CONTRACT_CSV, 'prices.csv');
    expect(await response.json()).toMatchObject({ documentType: 'Contract price list', rows: 3 });
  });

  it('ignores an exact duplicate file and persists across restarts', async () => {
    const dataDir = tempDir();
    const first = await listen(createApp({ localEngineDataDir: dataDir, staticPath: tempDir() }));
    await upload(first, '/api/v1/contract-prices/upload', CONTRACT_CSV, 'contract.csv');
    await upload(first, '/api/v1/invoices/upload', INVOICE_CSV, 'invoice.csv');
    const again = await upload(first, '/api/v1/invoices/upload', INVOICE_CSV, 'invoice-copy.csv');
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ state: 'DUPLICATE' });

    const second = await listen(createApp({ localEngineDataDir: dataDir, staticPath: tempDir() }));
    const dashboard = DashboardSummarySchema.parse(await (await fetch(`${second}/api/v1/dashboard/summary`)).json());
    expect(dashboard.kpis[0].value).toBe('$12.00');
    expect(dashboard.kpis[2].value).toBe('2');
  });

  it('saves nothing from a malformed file and reports why', async () => {
    const dataDir = tempDir();
    const host = await listen(createApp({ localEngineDataDir: dataDir, staticPath: tempDir() }));
    const response = await upload(host, '/api/v1/invoices/upload', 'vendor,sku\nA,B', 'bad.csv');
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ error: 'CSV_FORMAT' });
    const queue = IngestionQueueResponseSchema.parse(await (await fetch(`${host}/api/v1/invoices/queue`)).json());
    expect(queue.items).toHaveLength(0);
  });

  it('says plainly that PDF invoices are not parsed yet', async () => {
    const host = await listen(createApp({ localEngineDataDir: tempDir(), staticPath: tempDir() }));
    const response = await upload(host, '/api/v1/invoices/upload', '%PDF-1.7\n1 0 obj\n<<>>\nendobj\n', 'invoice.pdf', 'application/pdf');
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ error: 'LOCAL_ENGINE_CSV_ONLY' });
  });

  it('leaves endpoints it cannot answer unavailable instead of inventing data', async () => {
    const host = await listen(createApp({ localEngineDataDir: tempDir(), staticPath: tempDir() }));
    for (const route of ['/api/v1/inventory/levels', '/api/v1/shrinkage-report', '/api/v1/vendors/scorecard', '/api/v1/benchmarks']) {
      expect((await fetch(`${host}${route}`)).status).toBe(503);
    }
  });

  it('stays out of the way when an upstream API is configured', async () => {
    const upstream = await listen((_req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ from: 'upstream' }));
    });
    const host = await listen(createApp({ upstreamApiBaseUrl: upstream, localEngineDataDir: tempDir(), staticPath: tempDir() }));
    expect(await (await fetch(`${host}/api/v1/dashboard/summary`)).json()).toEqual({ from: 'upstream' });
  });
});
