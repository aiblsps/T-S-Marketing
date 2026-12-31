import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { cleanAccountName } from './bamelco';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker;

export interface ParsedPdfAccount {
  slNo: number;
  accountNo: string;
  accountName: string;
  mobileNo: string;
  openDate: string;
  status: string;
  productName: string;
}

export interface PdfParseResult {
  accounts: ParsedPdfAccount[];
  pageCount: number;
  products: string[];
  pdfInternalDuplicates: number;
}

interface TextItemPos {
  x: number;
  y: number;
  str: string;
}

interface ColumnBounds {
  slMaxX: number;
  accMinX: number;
  accMaxX: number;
  nameMinX: number;
  nameMaxX: number | null;
  mobileMinX: number;
  mobileMaxX: number;
  dateMinX: number;
  dateMaxX: number;
  statusMinX: number;
}

const DEFAULT_COLUMNS: ColumnBounds = {
  slMaxX: 55,
  accMinX: 50,
  accMaxX: 130,
  nameMinX: 120,
  nameMaxX: null,
  mobileMinX: 295,
  mobileMaxX: 375,
  dateMinX: 355,
  dateMaxX: 455,
  statusMinX: 520,
};

const DATE_TOKEN_RE =
  /^(?:\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{1,2}[-\s/](?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|SEPT|OCT|NOV|DEC)[A-Z]*[-\s/]\d{2,4})$/i;

const DURATION_CELL_RE =
  /^(?:\d+\s*(?:DAY|DAYS|MONTH|MONTHS|MON|MOS|YEAR|YEARS|YR|YRS|D|M|Y)\b\.?(?:\s*\(S\))?|MONTHLY|QUARTERLY|YEARLY|WEEKLY|DAILY|\d{1,3}(?:,\d{3})*(?:\.\d{2})?)$/i;

function groupIntoRows(items: TextItemPos[], tolerance = 5): TextItemPos[][] {
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: { y: number; items: TextItemPos[] }[] = [];

  for (const item of sorted) {
    const existing = rows.find((r) => Math.abs(r.y - item.y) <= tolerance);
    if (existing) {
      existing.items.push(item);
    } else {
      rows.push({ y: item.y, items: [item] });
    }
  }

  return rows.map((r) => r.items.sort((a, b) => a.x - b.x));
}

function detectColumnsFromHeader(row: TextItemPos[]): ColumnBounds | null {
  const sorted = [...row].sort((a, b) => a.x - b.x);
  const accHdr =
    sorted.find((i) => /account\s*no/i.test(i.str)) ||
    sorted.find((i, idx) => /^account$/i.test(i.str) && /^no\.?$/i.test(sorted[idx + 1]?.str || ''));
  const nameHdr =
    sorted.find((i) => /account\s*name/i.test(i.str)) ||
    sorted.find((i, idx) => /^account$/i.test(i.str) && /^name$/i.test(sorted[idx + 1]?.str || '')) ||
    sorted.find((i) => /^name$/i.test(i.str) && accHdr && i.x > accHdr.x);
  const mobileHdr = sorted.find((i) => /mobile|phone|cell|contact/i.test(i.str));
  const dateHdr = sorted.find((i) => /open\s*date|^date$/i.test(i.str));
  const balanceHdr = sorted.find((i) => /balance|amount|principal|install?ment|inst\.?/i.test(i.str));
  const statusHdr = sorted.find((i) => /status/i.test(i.str));

  if (!accHdr || !nameHdr) return null;

  // Find the first distinct column header strictly to the right of Account Name
  const nameHdrEndIdx = sorted.indexOf(nameHdr);
  const nextHdrAfterName = sorted.find((item, idx) => {
    if (idx <= nameHdrEndIdx) return false;
    if (item.x <= nameHdr.x + 12) return false;
    if (/^(name|title|\(a\/c\))$/i.test(item.str)) return false;
    return true;
  });

  // If there is an extra column between Account Name and Mobile/Open Date (e.g. Term/Tenor/Month/Product),
  // cap nameMaxX strictly before that column so its text is never glued onto accountName.
  const hasIntermediateColumn =
    nextHdrAfterName &&
    nextHdrAfterName !== mobileHdr &&
    nextHdrAfterName !== dateHdr &&
    (!mobileHdr || nextHdrAfterName.x < mobileHdr.x - 5) &&
    (!dateHdr || nextHdrAfterName.x < dateHdr.x - 5);

  const nameMaxX = hasIntermediateColumn
    ? nextHdrAfterName.x - 8
    : mobileHdr
    ? mobileHdr.x - 2
    : dateHdr
    ? dateHdr.x - 2
    : null;

  return {
    slMaxX: Math.max(40, accHdr.x - 10),
    accMinX: Math.max(35, accHdr.x - 20),
    accMaxX: Math.max(accHdr.x + 40, nameHdr.x - 5),
    nameMinX: accHdr.x + 50,
    nameMaxX,
    mobileMinX: mobileHdr ? mobileHdr.x - 20 : DEFAULT_COLUMNS.mobileMinX,
    mobileMaxX: dateHdr ? dateHdr.x - 5 : DEFAULT_COLUMNS.mobileMaxX,
    dateMinX: dateHdr ? dateHdr.x - 25 : DEFAULT_COLUMNS.dateMinX,
    dateMaxX: balanceHdr ? balanceHdr.x - 5 : DEFAULT_COLUMNS.dateMaxX,
    statusMinX: statusHdr ? statusHdr.x - 25 : DEFAULT_COLUMNS.statusMinX,
  };
}

export async function parseAccountOpeningPdf(
  file: File,
  onProgress?: (currentPage: number, totalPages: number) => void,
  category?: string
): Promise<PdfParseResult> {
  const arrayBuffer = await file.arrayBuffer();
  const data = new Uint8Array(arrayBuffer);
  const pdf = await pdfjsLib.getDocument({ data }).promise;

  let currentProduct = '';
  let columns: ColumnBounds = { ...DEFAULT_COLUMNS };
  const accounts: ParsedPdfAccount[] = [];
  const productSet = new Set<string>();
  const productSerialCounter = new Map<string, number>();
  const seenInPdf = new Set<string>();
  let pdfInternalDuplicates = 0;

  for (let p = 1; p <= pdf.numPages; p++) {
    onProgress?.(p, pdf.numPages);
    const page = await pdf.getPage(p);
    const content = await page.getTextContent();

    const textItems: TextItemPos[] = [];
    for (const raw of content.items) {
      if ('str' in raw && raw.str && raw.str.trim().length > 0 && 'transform' in raw) {
        textItems.push({
          x: raw.transform[4],
          y: raw.transform[5],
          str: raw.str.trim(),
        });
      }
    }

    const rows = groupIntoRows(textItems, 5);

    for (const row of rows) {
      const fullText = row.map((i) => i.str).join(' ').replace(/\s+/g, ' ').trim();

      // Track Product Name across pages (serial counter persists per product across pages)
      const prodMatch = fullText.match(/^Product\s*Name\s*:\s*(.+)$/i);
      if (prodMatch && prodMatch[1]) {
        currentProduct = prodMatch[1].trim();
        productSet.add(currentProduct);
        continue;
      }

      // Skip totals, footers, page markers
      if (
        /Product Total|Outlet Total|Agent Total|Grand Total|Prepared by|Developed by|Page \d+ of/i.test(
          fullText
        )
      ) {
        continue;
      }

      // Detect column header row dynamically if present
      if (/SL\s*No/i.test(fullText) && /Account\s*No/i.test(fullText)) {
        const detected = detectColumnsFromHeader(row);
        if (detected) columns = detected;
        continue;
      }

      // Locate Account No. (10-20 digits)
      const accItem =
        row.find(
          (i) => i.x >= columns.accMinX && i.x < columns.accMaxX && /^\d{10,20}$/.test(i.str)
        ) || row.find((i) => i.x >= 40 && i.x < 180 && /^\d{10,20}$/.test(i.str));

      if (!accItem) continue;

      const slItem = row.find((i) => i.x < Math.min(columns.slMaxX, accItem.x) && /^\d{1,6}$/.test(i.str));

      const mobileItem =
        row.find(
          (i) =>
            i.x >= columns.mobileMinX &&
            i.x < columns.mobileMaxX &&
            /^\+?0?\d{7,14}$/.test(i.str.replace(/[-\s]/g, ''))
        ) || row.find((i) => i.x > accItem.x && /^\+?(?:88)?01\d{9}$/.test(i.str.replace(/[-\s]/g, '')));

      const dateItem =
        row.find(
          (i) =>
            i.x >= columns.dateMinX &&
            i.x < columns.dateMaxX &&
            DATE_TOKEN_RE.test(i.str)
        ) || row.find((i) => DATE_TOKEN_RE.test(i.str));

      const statusItem =
        row.find(
          (i) =>
            i.x >= columns.statusMinX &&
            /^[A-Z][A-Z\s_-]*$/i.test(i.str)
        ) ||
        row.find((i) =>
          /^(ACTIVATED|ACTIVE|DORMANT|CLOSED|MATURED|INACTIVE|LOCKED|FREEZE|FROZEN)$/i.test(i.str)
        );

      const candidateUpperBounds = [
        mobileItem ? mobileItem.x - 1 : null,
        dateItem ? dateItem.x - 1 : null,
        columns.nameMaxX,
      ].filter((v): v is number => typeof v === 'number' && v > accItem.x + 20);
      const nameUpperBound =
        candidateUpperBounds.length > 0
          ? Math.min(...candidateUpperBounds)
          : DEFAULT_COLUMNS.mobileMinX + 10;

      const nameItems = row.filter(
        (i) =>
          i !== slItem &&
          i !== accItem &&
          i !== mobileItem &&
          i !== dateItem &&
          i !== statusItem &&
          i.x > accItem.x &&
          i.x < nameUpperBound &&
          !DURATION_CELL_RE.test(i.str)
      );

      const rawAccountName = nameItems.map((i) => i.str).join(' ').replace(/\s+/g, ' ').trim();
      const accountNo = accItem.str.trim();

      if (seenInPdf.has(accountNo)) {
        pdfInternalDuplicates++;
        continue;
      }
      seenInPdf.add(accountNo);

      const productName = currentProduct || 'UNKNOWN PRODUCT';
      if (productName) productSet.add(productName);

      const accountName = cleanAccountName(rawAccountName, category, productName);

      // Assign per-product serial starting at 1 (never uses PDF global SL No.)
      const productKey = productName.trim().toUpperCase();
      const nextSerial = (productSerialCounter.get(productKey) || 0) + 1;
      productSerialCounter.set(productKey, nextSerial);

      accounts.push({
        slNo: nextSerial,
        accountNo,
        accountName,
        mobileNo: mobileItem ? mobileItem.str.trim() : '',
        openDate: dateItem ? dateItem.str.replace(/-/g, '/') : '',
        status: statusItem ? statusItem.str.trim().toUpperCase() : 'ACTIVATED',
        productName,
      });
    }
  }

  return {
    accounts,
    pageCount: pdf.numPages,
    products: Array.from(productSet),
    pdfInternalDuplicates,
  };
}

export { getTodayIsoDate, isoToDisplayDate } from './dateUtils';
