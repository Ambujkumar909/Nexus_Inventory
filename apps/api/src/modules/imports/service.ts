import {
  ASSET_CATEGORIES,
  IMPORT_HEADERS,
  localToday,
  parseCsv,
  parseFlexibleDate,
  type ImportReport,
  type ImportRejectedRow,
  type ImportSuccessRow,
} from '@nexus/shared';
import type { Db } from '../../db/database';
import type { Actor } from '../../platform/actor';
import { badRequest } from '../../platform/errors';
import * as assets from '../assets';

export const MAX_IMPORT_ROWS = 20_000;
const CHUNK = 1_000;

/**
 * Bulk import from the CSV template. Checks every row on the server, rejects
 * only the bad rows with a reason, and reports only what the database really
 * saved (issue H7). All saved rows go in one transaction.
 */
export async function importCsv(db: Db, actor: Actor, csv: string): Promise<ImportReport> {
  const rows = parseCsv(csv);
  if (rows.length < 2) throw badRequest('The file has no data rows.');
  const header = rows[0].cells.map((h) => h.toLowerCase());
  const headerOk = header.length === IMPORT_HEADERS.length && IMPORT_HEADERS.every((h, i) => header[i] === h);
  if (!headerOk) {
    throw badRequest(`The header row must be: ${IMPORT_HEADERS.join(', ')}. Found: ${rows[0].cells.join(', ')}`, {
      expected: IMPORT_HEADERS,
      found: rows[0].cells,
    });
  }
  const dataRows = rows.slice(1);
  if (dataRows.length > MAX_IMPORT_ROWS) throw badRequest(`Import at most ${MAX_IMPORT_ROWS} rows at a time.`);

  const rejected: ImportRejectedRow[] = [];
  const candidates: { row: number; asset: assets.NewAsset }[] = [];
  const today = localToday();
  const seenSerials = new Set<string>();
  const seenTags = new Set<string>();

  for (const { line, cells } of dataRows) {
    const [brand = '', model = '', categoryRaw = '', specs = '', serial = '', serviceId = '', rawDate = ''] = cells;
    const label = `${brand || 'Unknown'} ${model}`.trim();
    const reject = (reason: string) => rejected.push({ row: line, serial: serial || 'N/A', data: `${label} | Tag: ${serviceId || 'Unknown'}`, reason });

    if (cells.some((c) => c.includes('\u0000'))) {
      reject('The row contains a NUL character, which cannot be saved');
      continue;
    }
    if (cells.length < IMPORT_HEADERS.length) {
      reject(`Expected ${IMPORT_HEADERS.length} columns, found ${cells.length}`);
      continue;
    }
    const missing = [
      ['Brand', brand],
      ['Category', categoryRaw],
      ['Serial Number', serial],
      ['Service ID', serviceId],
    ]
      .filter(([, v]) => !v)
      .map(([k]) => k);
    if (missing.length) {
      reject(`Missing ${missing.join(', ')}`);
      continue;
    }
    const category = ASSET_CATEGORIES.find((c) => c.toLowerCase() === categoryRaw.toLowerCase());
    if (!category) {
      reject(`Unknown category '${categoryRaw}' (use ${ASSET_CATEGORIES.join(', ')})`);
      continue;
    }
    if ([brand, model, serial, serviceId].some((v) => v.length > 120) || specs.length > 500) {
      reject('A value is too long');
      continue;
    }
    let purchaseDate: string | null = null;
    if (rawDate) {
      const parsed = parseFlexibleDate(rawDate);
      if (!parsed.ok) {
        reject(parsed.reason);
        continue;
      }
      if (parsed.value > today) {
        reject('Purchase date is in the future');
        continue;
      }
      purchaseDate = parsed.value;
    }
    const ls = serial.toLowerCase();
    const lt = serviceId.toLowerCase();
    if (seenSerials.has(ls)) {
      reject('Serial number appears twice in this file');
      continue;
    }
    if (seenTags.has(lt)) {
      reject('Service ID appears twice in this file');
      continue;
    }
    seenSerials.add(ls);
    seenTags.add(lt);
    candidates.push({
      row: line,
      asset: { brand, model, category, specs, serial_number: serial, service_id: serviceId, purchase_date: purchaseDate },
    });
  }

  const successful: ImportSuccessRow[] = [];
  await db.transaction().execute(async (trx) => {
    for (let i = 0; i < candidates.length; i += CHUNK) {
      const chunk = candidates.slice(i, i + CHUNK);
      const existing = await assets.findExistingKeys(
        trx,
        chunk.map((c) => c.asset.serial_number),
        chunk.map((c) => c.asset.service_id),
      );
      const toInsert: typeof chunk = [];
      for (const c of chunk) {
        const a = c.asset;
        const reason = existing.serials.has(a.serial_number.toLowerCase())
          ? 'Serial number already in inventory'
          : existing.tags.has(a.service_id.toLowerCase())
            ? 'Service ID already in inventory'
            : null;
        if (reason) rejected.push({ row: c.row, serial: a.serial_number, data: `${a.brand} ${a.model} | Tag: ${a.service_id}`.trim(), reason });
        else toInsert.push(c);
      }
      const saved = await assets.insertAssetsSkippingDuplicates(trx, toInsert.map((c) => c.asset), actor);
      const savedSerials = new Set(saved.map((s) => s.serial_number.toLowerCase()));
      for (const c of toInsert) {
        const a = c.asset;
        if (savedSerials.has(a.serial_number.toLowerCase())) {
          successful.push({ row: c.row, brand: `[${a.category}] ${a.brand}`, model: a.model, serial: a.serial_number, tag: a.service_id });
        } else {
          rejected.push({ row: c.row, serial: a.serial_number, data: `${a.brand} ${a.model} | Tag: ${a.service_id}`.trim(), reason: 'Added by someone else during the import' });
        }
      }
    }
  });

  rejected.sort((a, b) => a.row - b.row);
  successful.sort((a, b) => a.row - b.row);
  return { total: dataRows.length, successCount: successful.length, rejected, successful };
}
