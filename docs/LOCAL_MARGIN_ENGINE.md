# Local margin engine

The local margin engine lets one HostGraph deployment turn a customer's own invoice CSVs and contract price list into margin-gap findings, without the external analytics API.

## Turn it on

Set `HOSTGRAPH_LOCAL_ENGINE_DIR` to a writable directory and leave `HOSTGRAPH_UPSTREAM_API` unset. When an upstream API is configured, the local engine stays off.

## Files it reads

Both files go through the existing upload panel (`POST /api/v1/invoices/upload`). A file whose header has a `contract_pack_price` column is treated as a contract price list; any other CSV is treated as an invoice. `POST /api/v1/contract-prices/upload` also accepts contract price lists directly.

**Contract price list** columns: `vendor, sku, contract_pack_price, pack_quantity, unit_quantity, unit, effective_from` (YYYY-MM-DD), optional `effective_to`, `description`.

**Invoice** columns: `vendor, invoice_number, invoice_date` (YYYY-MM-DD), `location, sku, description, pack_quantity, unit_quantity, unit, packs, paid_pack_price`, optional `category`.

A file with any bad row is rejected whole, and the response names the rows. An exact duplicate file is ignored. PDF and photo invoices are rejected with `LOCAL_ENGINE_CSV_ONLY` until a parser is connected.

## What it calculates

For each invoice line it finds the contract price for the same vendor and SKU that was in effect on the invoice date, converts both to a per-unit price (pack quantity x unit quantity, same unit only), and multiplies the difference by the units bought. A line more than half a cent per unit above contract becomes a finding with evidence state `DETECTED`, reviewer state `UNREVIEWED`, and provenance pointing at both files and row numbers. Lines with no contract price, or with a different unit, are counted but never priced.

The per-unit formula is shared with vendor-API reconciliation (`server/engine/unitPriceVariance.ts`).

## Endpoints it serves

`/api/v1/dashboard/summary`, `/api/v1/margin-gap` (with location, category, dateFrom, dateTo filters; "All ..." means no filter), `/api/v1/margin-gap/:id/drilldown`, `/api/v1/alerts`, `/api/v1/invoices/queue`, `/api/v1/invoices/jobs/:id`. Inventory, shrinkage, vendor scorecard, price trends, benchmarks and supplier opportunities stay unavailable (503) because no source for them exists. `benchmarkPct` is always 0 and `benchmarkOverlay` is empty for the same reason.

## Limits

- Single tenant: one customer per deployment. Data is a JSON file written atomically; replace it with a database before serving a second customer.
- Findings are detected variances from the customer's own files, not confirmed credits or savings.
- No authentication is added by this change; keep the deployment private.

## Samples

`docs/samples/SAMPLE-contract-prices.csv` and `docs/samples/SAMPLE-invoice.csv` are made-up files for a dry run. Upload the contract list and the invoice; the dashboard should show $62.95 detected across 3 lines. Never upload them to a customer deployment.
