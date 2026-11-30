import fs from 'node:fs';
import path from 'node:path';
import type { Finding } from '../../shared/contracts/findings';
import type { ContractPrice, InvoiceLine } from './records';

export type UploadKind = 'INVOICE' | 'CONTRACT_PRICES';

export interface UploadedFileRecord {
  id: string;
  kind: UploadKind;
  checksumSha256: string;
  originalFilename: string;
  uploadedAt: string;
  rowCount: number;
}

export type LineStatus =
  | 'AT_CONTRACT'
  | 'OVER_CONTRACT'
  | 'UNDER_CONTRACT'
  | 'NO_CONTRACT_PRICE'
  | 'INCOMPATIBLE_UNIT_BASIS';

export interface LineResult {
  lineId: string;
  status: LineStatus;
  contractPriceId: string | null;
  normalizedContractUnitPrice: number | null;
  normalizedPaidUnitPrice: number | null;
  unitVariance: number | null;
  paidExtended: number;
  contractExtended: number | null;
  overchargeExtended: number | null;
  findingId: string | null;
}

export interface EngineState {
  version: 1;
  files: UploadedFileRecord[];
  invoiceLines: InvoiceLine[];
  contractPrices: ContractPrice[];
  lineResults: LineResult[];
  findings: Finding[];
  recomputedAt: string | null;
}

export function emptyState(): EngineState {
  return { version: 1, files: [], invoiceLines: [], contractPrices: [], lineResults: [], findings: [], recomputedAt: null };
}

/**
 * Single-tenant JSON file store. Writes are atomic (temp file + rename) and serialized
 * in-process. Suitable for one pilot customer per deployment; replace with a database
 * before serving more than one customer.
 */
export class FileEngineStore {
  private readonly filePath: string;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.filePath = path.join(dataDir, 'hostgraph-local-engine.json');
  }

  read(): EngineState {
    if (!fs.existsSync(this.filePath)) return emptyState();
    const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as EngineState;
    if (parsed.version !== 1) throw new Error('Unsupported local engine store version');
    return parsed;
  }

  /** Runs one read-modify-write at a time; the mutator's state is persisted only if it returns without throwing. */
  update<T>(mutator: (state: EngineState) => T): Promise<T> {
    const run = this.queue.then(() => {
      const state = this.read();
      const result = mutator(state);
      const tmp = `${this.filePath}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(state));
      fs.renameSync(tmp, this.filePath);
      return result;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }
}
