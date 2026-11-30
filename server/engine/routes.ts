import { randomUUID } from 'node:crypto';
import express from 'express';
import { parseSingleFilePart } from '../invoices/uploadRoute';
import { InvoiceUploadValidationError, validateInvoiceUpload } from '../invoices/uploadGuard';
import { CsvFormatError } from './csv';
import { recomputeAll } from './engine';
import { parseContractCsv, parseInvoiceCsv, sha256Hex } from './records';
import { FileEngineStore, type UploadKind } from './store';
import { alertsView, dashboardView, ingestionQueueView, marginDrilldownView, marginGapView } from './views';

const MULTIPART = express.raw({ type: 'multipart/form-data', limit: 21 * 1024 * 1024 });

/** The existing upload panel posts every file to the invoice route; a contract price list is recognized by its header. */
function detectKind(text: string, requested: UploadKind | 'AUTO'): UploadKind {
  if (requested !== 'AUTO') return requested;
  const header = text.replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0].toLowerCase();
  return /(^|,)\s*"?contract_pack_price"?\s*(,|$)/.test(header) ? 'CONTRACT_PRICES' : 'INVOICE';
}

function noStore(res: express.Response) {
  res.setHeader('Cache-Control', 'no-store');
}

function queryString(value: unknown) {
  return typeof value === 'string' && value.length <= 200 ? value : undefined;
}

/**
 * Local margin engine: stores uploaded invoice and contract-price CSVs on disk and serves the
 * HostGraph read endpoints it can answer truthfully. Endpoints it cannot answer (inventory,
 * yield, vendor scorecards, benchmarks) are not mounted, so they stay unavailable.
 */
export function createLocalEngineRouter(dataDir: string) {
  const store = new FileEngineStore(dataDir);
  const router = express.Router();

  const uploadHandler = (requestedKind: UploadKind | 'AUTO'): express.RequestHandler => async (req, res) => {
    const correlationId = randomUUID();
    noStore(res);
    try {
      const contentType = req.headers['content-type'] ?? '';
      if (!contentType.toLowerCase().startsWith('multipart/form-data')) {
        res.status(415).json({ error: 'UNSUPPORTED_MEDIA_TYPE', correlationId });
        return;
      }
      if (!Buffer.isBuffer(req.body)) {
        res.status(400).json({ error: 'MALFORMED_MULTIPART', correlationId });
        return;
      }
      const part = parseSingleFilePart(req.body, contentType);
      const validated = validateInvoiceUpload(part.buffer, part.originalName, part.declaredMime);
      if (validated.extension !== '.csv') {
        res.status(422).json({
          error: 'LOCAL_ENGINE_CSV_ONLY',
          message: 'This HostGraph build reads CSV files only. PDF and photo invoices need a parser that is not connected yet.',
          correlationId,
          checksumSha256: validated.checksumSha256,
        });
        return;
      }

      const text = part.buffer.toString('utf8');
      const kind = detectKind(text, requestedKind);
      const fileId = `${kind === 'INVOICE' ? 'inv' : 'ctr'}-${sha256Hex(part.buffer).slice(0, 16)}`;
      const outcome = await store.update((state) => {
        const existing = state.files.find((file) => file.checksumSha256 === validated.checksumSha256);
        if (existing) return { duplicate: true, rows: existing.rowCount };
        const uploadedAt = new Date().toISOString();
        if (kind === 'INVOICE') {
          const lines = parseInvoiceCsv(text, fileId);
          state.invoiceLines.push(...lines);
          state.files.push({ id: fileId, kind, checksumSha256: validated.checksumSha256, originalFilename: validated.originalName, uploadedAt, rowCount: lines.length });
        } else {
          const prices = parseContractCsv(text, fileId);
          state.contractPrices.push(...prices);
          state.files.push({ id: fileId, kind, checksumSha256: validated.checksumSha256, originalFilename: validated.originalName, uploadedAt, rowCount: prices.length });
        }
        recomputeAll(state, uploadedAt);
        return { duplicate: false, rows: state.files[state.files.length - 1].rowCount, findings: state.findings.length };
      });

      res.status(outcome.duplicate ? 200 : 201).json({
        jobId: fileId,
        fileName: validated.originalName,
        documentType: kind === 'INVOICE' ? 'Invoice CSV' : 'Contract price list',
        status: 'completed',
        state: outcome.duplicate ? 'DUPLICATE' : 'INCLUDED_IN_ANALYSIS',
        message: outcome.duplicate
          ? 'This exact file was already uploaded; nothing changed.'
          : `${outcome.rows} row(s) parsed and compared. Findings are detected variances, not confirmed credits.`,
        rows: outcome.rows,
        totalFindings: 'findings' in outcome ? outcome.findings : undefined,
        checksumSha256: validated.checksumSha256,
        correlationId,
      });
    } catch (error) {
      if (error instanceof InvoiceUploadValidationError) {
        res.status(error.code === 'TOO_LARGE' ? 413 : 400).json({ error: error.code, correlationId });
        return;
      }
      if (error instanceof CsvFormatError) {
        res.status(422).json({ error: 'CSV_FORMAT', message: error.message, correlationId });
        return;
      }
      res.status(500).json({ error: 'LOCAL_ENGINE_FAILURE', correlationId });
    }
  };

  router.post('/api/v1/invoices/upload', MULTIPART, uploadHandler('AUTO'));
  router.post('/api/v1/contract-prices/upload', MULTIPART, uploadHandler('CONTRACT_PRICES'));

  router.get('/api/v1/dashboard/summary', (_req, res) => {
    noStore(res);
    res.json(dashboardView(store.read()));
  });
  router.get('/api/v1/margin-gap', (req, res) => {
    noStore(res);
    res.json(
      marginGapView(store.read(), {
        location: queryString(req.query.location),
        category: queryString(req.query.category),
        dateFrom: queryString(req.query.dateFrom),
        dateTo: queryString(req.query.dateTo),
      }),
    );
  });
  router.get('/api/v1/margin-gap/:ingredientId/drilldown', (req, res) => {
    noStore(res);
    const view = marginDrilldownView(store.read(), req.params.ingredientId);
    if (!view) {
      res.status(404).json({ error: 'NOT_FOUND' });
      return;
    }
    res.json(view);
  });
  router.get('/api/v1/alerts', (_req, res) => {
    noStore(res);
    res.json(alertsView(store.read()));
  });
  router.get('/api/v1/invoices/queue', (_req, res) => {
    noStore(res);
    res.json(ingestionQueueView(store.read()));
  });
  router.get('/api/v1/invoices/jobs/:jobId', (req, res) => {
    noStore(res);
    const item = ingestionQueueView(store.read()).items.find((entry) => entry.id === req.params.jobId);
    if (!item) {
      res.status(404).json({ error: 'NOT_FOUND' });
      return;
    }
    res.json(item);
  });

  return router;
}
