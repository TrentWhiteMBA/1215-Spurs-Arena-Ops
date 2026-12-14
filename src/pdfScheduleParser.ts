import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { CrewProfile, CrewShiftCode, SeasonGame } from './spursPulseTypesAndData';
import { ShiftBriefDoc } from './firebaseOpsSync';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

function findPdfHeaderOffset(bytes: Uint8Array): number {
  const limit = Math.min(bytes.length - 5, 4096);
  for (let i = 0; i <= limit; i++) {
    if (
      bytes[i] === 0x25 && // %
      bytes[i + 1] === 0x50 && // P
      bytes[i + 2] === 0x44 && // D
      bytes[i + 3] === 0x46 && // F
      bytes[i + 4] === 0x2d // -
    ) {
      return i;
    }
  }
  return -1;
}

function formatPdfError(err: unknown): Error {
  if (err && typeof err === 'object') {
    const name = 'name' in err ? String((err as { name?: unknown }).name || '') : '';
    const message = 'message' in err ? String((err as { message?: unknown }).message || '') : '';
    if (name === 'PasswordException') {
      return new Error('This PDF is password-protected. Please unlock or export an unencrypted PDF.');
    }
    if (name === 'InvalidPDFException' || /invalid pdf/i.test(message)) {
      return new Error('Invalid or corrupted PDF structure. Try re-exporting or printing to PDF.');
    }
    if (message) {
      return new Error(message);
    }
  }
  return new Error('Could not read PDF file. Check that it is a valid text-based PDF.');
}

async function openPdfDocumentWithFallback(pdfBytes: Uint8Array) {
  const loadParams = (bytesCopy: Uint8Array) => ({
    data: bytesCopy,
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0,
  });

  try {
    return await pdfjsLib.getDocument(loadParams(pdfBytes.slice())).promise;
  } catch (primaryErr) {
    const errName =
      primaryErr && typeof primaryErr === 'object' && 'name' in primaryErr
        ? String((primaryErr as { name?: unknown }).name || '')
        : '';
    // Only skip worker fallback for genuine document-level errors
    if (errName === 'PasswordException' || errName === 'InvalidPDFException') {
      throw formatPdfError(primaryErr);
    }

    try {
      const globalTarget = globalThis as Record<string, unknown>;
      if (!globalTarget.pdfjsWorker) {
        // @ts-expect-error pdfjs-dist legacy worker bundle does not ship a .d.mts file
        const workerMod = await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs');
        globalTarget.pdfjsWorker = workerMod;
      }
      return await pdfjsLib.getDocument(loadParams(pdfBytes.slice())).promise;
    } catch (fallbackErr) {
      throw formatPdfError(fallbackErr || primaryErr);
    }
  }
}

export interface PdfDateShiftAssignment {
  shift: CrewShiftCode;
  callTime: string;
  isCallInOut?: boolean;
}

export interface ParsedWeeklyPdfOptions {
  targetWeekMode?: 'AUTO' | 'WEEK_1' | 'WEEK_2';
  fallbackDatesForWeek?: string[]; // ISO dates 'YYYY-MM-DD'
}

export interface ParsedWeeklyPdfResult {
  brief: ShiftBriefDoc;
  importedGames: SeasonGame[];
  updatedRoster: CrewProfile[];
  matchedCrewCount: number;
  rawText: string;
  dateAssignmentsByIso: Record<string, Record<string, PdfDateShiftAssignment>>;
  weekModeByIso: Record<string, 'WEEK 1: FINAL' | 'WEEK 2: DRAFT'>;
  week1Dates: string[];
  week2Dates: string[];
  detectedWeekModes: Array<'WEEK 1: FINAL' | 'WEEK 2: DRAFT'>;
  parsedAssignmentCount: number;
}

const MONTH_INDEX_MAP: Record<string, number> = {
  JAN: 1,
  JANUARY: 1,
  FEB: 2,
  FEBRUARY: 2,
  MAR: 3,
  MARCH: 3,
  APR: 4,
  APRIL: 4,
  MAY: 5,
  JUN: 6,
  JUNE: 6,
  JUL: 7,
  JULY: 7,
  AUG: 8,
  AUGUST: 8,
  SEP: 9,
  SEPT: 9,
  SEPTEMBER: 9,
  OCT: 10,
  OCTOBER: 10,
  NOV: 11,
  NOVEMBER: 11,
  DEC: 12,
  DECEMBER: 12,
};

const SHORT_MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

const DEFAULT_CALL_TIMES_BY_SHIFT: Record<CrewShiftCode, string> = {
  AM: '3:30 AM - 12:00 PM',
  MID: '11:00 AM - 7:00 PM',
  EVENT: '5:00 PM - 12:30 AM',
  OFF: 'OFF TODAY',
  'CALL-IN': 'CALL-IN OUT TODAY',
};

function resolveYearForMonthNum(monNum: number, referenceYear: number): number {
  if (!monNum) return referenceYear;
  // Spurs season spans Oct-Dec (year N) and Jan-Jun (year N+1)
  return monNum >= 9 ? Math.min(referenceYear, 2026) : Math.max(referenceYear, 2027);
}

function resolveYearForMonth(monthAbbr: string, referenceYear: number): number {
  const mIdx = MONTH_INDEX_MAP[monthAbbr.toUpperCase()];
  if (!mIdx) return referenceYear;
  return resolveYearForMonthNum(mIdx, referenceYear);
}

function expandIsoWeekDates(startIso: string, count = 7): string[] {
  const [y, m, d] = startIso.split('-').map(n => parseInt(n, 10));
  if (!y || !m || !d) return [];
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    const dt = new Date(y, m - 1, d + i);
    out.push(
      `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`
    );
  }
  return out;
}

function getSundayWeekDatesForIso(isoKey: string): string[] {
  const [y, m, d] = isoKey.split('-').map(n => parseInt(n, 10));
  if (!y || !m || !d) return [];
  const dt = new Date(y, m - 1, d);
  const sunday = new Date(y, m - 1, d - dt.getDay());
  return Array.from({ length: 7 }, (_, i) => {
    const cur = new Date(sunday.getFullYear(), sunday.getMonth(), sunday.getDate() + i);
    return `${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, '0')}-${String(cur.getDate()).padStart(2, '0')}`;
  });
}

function expandToFullWeekCluster(dates: string[]): string[] {
  const unique = Array.from(new Set(dates)).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
  if (unique.length === 0) return [];

  // Cluster dates within 6 days of each other so a single PDF week expands cleanly to all 7 days
  const clusters: string[][] = [];
  for (const iso of unique) {
    const ms = new Date(`${iso}T00:00:00`).getTime();
    const lastCluster = clusters[clusters.length - 1];
    if (!lastCluster) {
      clusters.push([iso]);
    } else {
      const startMs = new Date(`${lastCluster[0]}T00:00:00`).getTime();
      const diffDays = Math.round((ms - startMs) / 86400000);
      if (diffDays <= 6) {
        lastCluster.push(iso);
      } else {
        clusters.push([iso]);
      }
    }
  }

  const out = new Set<string>();
  for (const cluster of clusters) {
    if (cluster.length >= 7) {
      cluster.slice(0, 7).forEach(iso => out.add(iso));
    } else {
      // If cluster starts on Monday or Sunday with >= 2 days spanning toward a 7-day range, anchor Sunday-Saturday when single/midweek or expand 7 days from start when Monday
      const firstDt = new Date(`${cluster[0]}T00:00:00`);
      const lastDt = new Date(`${cluster[cluster.length - 1]}T00:00:00`);
      const spanDays = Math.round((lastDt.getTime() - firstDt.getTime()) / 86400000);
      if (firstDt.getDay() === 1 && spanDays >= 5) {
        expandIsoWeekDates(cluster[0], 7).forEach(iso => out.add(iso));
      } else {
        getSundayWeekDatesForIso(cluster[0]).forEach(iso => out.add(iso));
        cluster.forEach(iso => out.add(iso));
      }
    }
  }
  return Array.from(out).sort();
}

function inferShiftFromStartTime(raw: string): CrewShiftCode | null {
  const timeMatch = raw.toUpperCase().match(/\b(\d{1,2})(?::(\d{2}))?\s*(AM|PM|A|P)\b/);
  if (!timeMatch) return null;
  let hour = parseInt(timeMatch[1], 10);
  const ampm = timeMatch[3];
  if (ampm.startsWith('P') && hour < 12) hour += 12;
  if (ampm.startsWith('A') && hour === 12) hour = 0;
  if (hour < 10) return 'AM';
  if (hour < 16) return 'MID';
  return 'EVENT';
}

function normalizeToShiftCode(raw: string): CrewShiftCode | null {
  const upper = raw.toUpperCase().trim();
  if (!upper || upper === '-' || upper === '—' || upper === '--') return null;
  if (upper.includes('CALL-IN') || upper.includes('CALLED IN') || upper.includes('CALL OUT') || upper === 'OUT') {
    return 'CALL-IN';
  }
  if (
    /\bOFF\b/.test(upper) ||
    /\bPTO\b/.test(upper) ||
    /\bREQ\b/.test(upper) ||
    /\bUNAVAIL\b/.test(upper) ||
    upper === 'X' ||
    upper === 'N/A'
  ) {
    return 'OFF';
  }
  if (/\bAM\b|\bMORNING\b|\bEARLY\b/.test(upper) && !/\bPM\b/.test(upper)) {
    return 'AM';
  }
  if (/\bMID\b|\bMID-DAY\b|\bMIDDAY\b/.test(upper)) {
    return 'MID';
  }
  if (/\bEVENT\b|\bEVT\b|\bNIGHT\b|\bEOC\b/.test(upper) && !/\d{1,2}(?::\d{2})?\s*A/.test(upper)) {
    // Check if there is an explicit start time like 11A-EOC -> MID vs 5P-EOC -> EVENT
    const byStart = inferShiftFromStartTime(upper);
    return byStart || 'EVENT';
  }
  const byTime = inferShiftFromStartTime(upper);
  if (byTime) return byTime;
  if (/3:30\s*A|4:00\s*A|5:00\s*A|6:00\s*A|7:00\s*A|8:00\s*A|9:00\s*A/.test(upper)) return 'AM';
  if (/10:00\s*A|11:00\s*A|12:00\s*P|1:00\s*P|2:00\s*P|3:00\s*P/.test(upper)) return 'MID';
  if (/4:00\s*P|5:00\s*P|6:00\s*P|7:00\s*P/.test(upper)) return 'EVENT';
  return null;
}

function parseShiftCell(cell: string): PdfDateShiftAssignment | null {
  const trimmed = cell.replace(/\s+/g, ' ').trim();
  if (!trimmed) return null;
  const upper = trimmed.toUpperCase();

  // Ignore pure date cells or role tags when parsing shift cells
  if (/^(MON|TUE|WED|THU|FRI|SAT|SUN|LEAD|CREW|MGMT|MANAGEMENT|RIGGING|FURNITURE)$/i.test(upper)) {
    return null;
  }

  const timeRangeMatch = upper.match(
    /(\d{1,2}(?::\d{2})?\s*[AP]M?\s*[-–/]\s*(?:\d{1,2}(?::\d{2})?\s*[AP]M?|EOC)|\d{1,2}(?::\d{2})?\s*(?:AM|PM)(?:\s*-\s*EOC)?)/i
  );
  const shift = normalizeToShiftCode(upper);
  if (!shift) return null;

  if (shift === 'OFF') {
    return { shift: 'OFF', callTime: upper === 'OFF' || upper === 'X' ? 'OFF TODAY' : upper };
  }
  if (shift === 'CALL-IN') {
    return {
      shift: 'CALL-IN',
      callTime: upper.includes('CALL') ? upper : 'CALL-IN OUT TODAY',
      isCallInOut: true,
    };
  }

  const cleanTime = timeRangeMatch
    ? timeRangeMatch[1].replace(/\s+/g, ' ').trim()
    : DEFAULT_CALL_TIMES_BY_SHIFT[shift];

  return {
    shift,
    callTime: cleanTime,
    isCallInOut: false,
  };
}

function inferIsoKeyFromDateLabel(dateLabel: string, fallbackYear: number): string | null {
  const upper = dateLabel.toUpperCase().trim();

  // 14-DEC / 14 DEC / 14-DECEMBER
  const dmMatch = upper.match(
    /\b(\d{1,2})[-/\s]+(JAN|JANUARY|FEB|FEBRUARY|MAR|MARCH|APR|APRIL|MAY|JUN|JUNE|JUL|JULY|AUG|AUGUST|SEP|SEPT|SEPTEMBER|OCT|OCTOBER|NOV|NOVEMBER|DEC|DECEMBER)(?:\s*,?\s*(202\d))?\b/
  );
  if (dmMatch) {
    const dayNum = parseInt(dmMatch[1], 10);
    const monNum = MONTH_INDEX_MAP[dmMatch[2]];
    const explicitYear = dmMatch[3] ? parseInt(dmMatch[3], 10) : null;
    if (monNum && dayNum >= 1 && dayNum <= 31) {
      const year = explicitYear || resolveYearForMonthNum(monNum, fallbackYear);
      return `${year}-${String(monNum).padStart(2, '0')}-${String(dayNum).padStart(2, '0')}`;
    }
  }

  // DEC 14 / DEC. 14 / DECEMBER 14, 2026
  const mdMatch = upper.match(
    /\b(JAN|JANUARY|FEB|FEBRUARY|MAR|MARCH|APR|APRIL|MAY|JUN|JUNE|JUL|JULY|AUG|AUGUST|SEP|SEPT|SEPTEMBER|OCT|OCTOBER|NOV|NOVEMBER|DEC|DECEMBER)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s*,?\s*(202\d))?\b/
  );
  if (mdMatch) {
    const monNum = MONTH_INDEX_MAP[mdMatch[1]];
    const dayNum = parseInt(mdMatch[2], 10);
    const explicitYear = mdMatch[3] ? parseInt(mdMatch[3], 10) : null;
    if (monNum && dayNum >= 1 && dayNum <= 31) {
      const year = explicitYear || resolveYearForMonthNum(monNum, fallbackYear);
      return `${year}-${String(monNum).padStart(2, '0')}-${String(dayNum).padStart(2, '0')}`;
    }
  }

  // 12/14 or 12/14/2026 or 12-14-26
  const numericMatch = upper.match(/\b(1[0-2]|0?[1-9])[-/](\d{1,2})(?:[-/](202\d|\d{2}))?\b/);
  if (numericMatch) {
    const monNum = parseInt(numericMatch[1], 10);
    const dayNum = parseInt(numericMatch[2], 10);
    let explicitYear: number | null = null;
    if (numericMatch[3]) {
      const rawY = parseInt(numericMatch[3], 10);
      explicitYear = rawY < 100 ? 2000 + rawY : rawY;
    }
    if (monNum >= 1 && monNum <= 12 && dayNum >= 1 && dayNum <= 31) {
      const year = explicitYear || resolveYearForMonthNum(monNum, fallbackYear);
      return `${year}-${String(monNum).padStart(2, '0')}-${String(dayNum).padStart(2, '0')}`;
    }
  }

  return null;
}

function extractDateTokensFromText(text: string, baseYear: number): Array<{ token: string; isoKey: string }> {
  const regex =
    /\b(\d{1,2}[-/\s]+(?:JAN|JANUARY|FEB|FEBRUARY|MAR|MARCH|APR|APRIL|MAY|JUN|JUNE|JUL|JULY|AUG|AUGUST|SEP|SEPT|SEPTEMBER|OCT|OCTOBER|NOV|NOVEMBER|DEC|DECEMBER)|(?:JAN|JANUARY|FEB|FEBRUARY|MAR|MARCH|APR|APRIL|MAY|JUN|JUNE|JUL|JULY|AUG|AUGUST|SEP|SEPT|SEPTEMBER|OCT|OCTOBER|NOV|NOVEMBER|DEC|DECEMBER)\.?\s+\d{1,2}(?:st|nd|rd|th)?|(?:1[0-2]|0?[1-9])[-/]\d{1,2}(?:[-/](?:202\d|\d{2}))?)\b/gi;
  const out: Array<{ token: string; isoKey: string }> = [];
  for (const m of text.matchAll(regex)) {
    const token = m[1].toUpperCase().trim();
    const isoKey = inferIsoKeyFromDateLabel(token, baseYear);
    if (isoKey) {
      out.push({ token, isoKey });
    }
  }
  return out;
}

function matchesCrewMemberLine(line: string, member: CrewProfile): boolean {
  const low = line.toLowerCase();
  const fullName = member.name.trim().toLowerCase();
  if (!fullName) return false;
  if (low.includes(fullName)) return true;

  const nameParts = fullName.split(/\s+/).filter(Boolean);
  const first = nameParts[0] || '';
  const last = nameParts.length > 1 ? nameParts[nameParts.length - 1] : '';
  if (first && last && low.includes(`${first} ${last[0]}`) && low.includes(last.slice(0, 3))) return true;
  if (last.length >= 4 && first.length >= 3 && low.includes(last) && low.includes(first.slice(0, 3))) return true;
  return false;
}

export async function extractPdfTextFromFile(file: File): Promise<string> {
  if (file.type === 'text/plain' || /\.(txt|csv)$/i.test(file.name)) {
    return (await file.text()).trim();
  }

  const buffer = await file.arrayBuffer();
  if (buffer.byteLength === 0) {
    throw new Error('The selected PDF file is empty.');
  }

  let bytes = new Uint8Array(buffer);
  const headerOffset = findPdfHeaderOffset(bytes);
  if (headerOffset < 0) {
    throw new Error('Selected file is not a valid PDF (missing %PDF- header).');
  }
  if (headerOffset > 0) {
    bytes = bytes.slice(headerOffset);
  }

  const pdf = await openPdfDocumentWithFallback(bytes);
  const pages: string[] = [];

  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const content = await page.getTextContent();

    // Group PDF text items roughly by Y coordinate so table rows remain intact on one line
    const rows: { y: number; items: { x: number; str: string }[] }[] = [];
    for (const item of content.items) {
      if (!('str' in item) || !item.str.trim()) continue;
      const transform = 'transform' in item && Array.isArray(item.transform) ? item.transform : [1, 0, 0, 1, 0, 0];
      const x = Number(transform[4] || 0);
      const y = Number(transform[5] || 0);
      const existingRow = rows.find(r => Math.abs(r.y - y) <= 4);
      if (existingRow) {
        existingRow.items.push({ x, str: item.str });
      } else {
        rows.push({ y, items: [{ x, str: item.str }] });
      }
    }

    rows.sort((a, b) => b.y - a.y);
    const pageLines = rows.map(r =>
      r.items
        .sort((a, b) => a.x - b.x)
        .map(it => it.str.trim())
        .filter(Boolean)
        .join(' | ')
    );
    pages.push(pageLines.join('\n'));
  }

  return pages.join('\n').trim();
}

export function parseOperationsSchedulePdfText<T extends CrewProfile>(
  rawText: string,
  fileName: string,
  existingRoster: T[],
  options?: ParsedWeeklyPdfOptions
): ParsedWeeklyPdfResult {
  const normalized = rawText.replace(/\r/g, '');
  const lines = normalized
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean);

  const yearMatch = normalized.match(/\b(202[5-9])\b/);
  const baseYear = yearMatch ? parseInt(yearMatch[1], 10) : 2026;
  const targetMode = options?.targetWeekMode || 'AUTO';

  // Detect default week mode from filename / header text when targetMode === 'AUTO'
  const upperAll = `${fileName} ${normalized}`.toUpperCase();
  const hasExplicitWeek1 = /\bWEEK\s*1\b|\bWK\s*1\b|\bFINAL\s+SCHEDULE\b/.test(upperAll);
  const hasExplicitWeek2 = /\bWEEK\s*2\b|\bWK\s*2\b|\bDRAFT\s+SCHEDULE\b|\bNEXT\s+WEEK\b/.test(upperAll);
  const initialAutoWeekMode: 'WEEK 1: FINAL' | 'WEEK 2: DRAFT' =
    targetMode === 'WEEK_1'
      ? 'WEEK 1: FINAL'
      : targetMode === 'WEEK_2'
      ? 'WEEK 2: DRAFT'
      : hasExplicitWeek2 && !hasExplicitWeek1
      ? 'WEEK 2: DRAFT'
      : 'WEEK 1: FINAL';

  // 1) Week label
  const weekMatch = normalized.match(/week\s+of\s+([A-Za-z0-9\s\-–/,]+)/i);
  const weekLabel = weekMatch
    ? `WEEK OF ${weekMatch[1].replace(/\|/g, ' ').trim().toUpperCase().slice(0, 60)}`
    : fileName.replace(/\.pdf$/i, '').toUpperCase() || 'WEEKLY OPS SCHEDULE';

  // 2) MOD / Manager on Duty
  const modMatch = normalized.match(/\bMOD\b[:|\-\s]*([^\n]+)/i);
  const mod = modMatch
    ? modMatch[1].replace(/\|/g, ' ').trim().slice(0, 80)
    : 'See Schedule PDF';

  // 3) Extract all date tokens & build games / events
  const allDateTokens = extractDateTokensFromText(normalized, baseYear);
  const uniqueDocDates = Array.from(new Set(allDateTokens.map(d => d.isoKey)));

  // If "WEEK OF <date>" is present and fewer than 7 dates were listed, expand the 7-day week
  let expandedWeekOfDates: string[] = [];
  if (weekMatch) {
    const wkTokens = extractDateTokensFromText(weekMatch[1], baseYear);
    if (wkTokens.length > 0) {
      expandedWeekOfDates = expandIsoWeekDates(wkTokens[0].isoKey, 7);
    }
  }

  const eventSnippets: string[] = [];
  const importedGames: SeasonGame[] = [];
  const seenKeys = new Set<string>();
  const weekModeByIso: Record<string, 'WEEK 1: FINAL' | 'WEEK 2: DRAFT'> = {};

  let runningSectionWeekMode: 'WEEK 1: FINAL' | 'WEEK 2: DRAFT' = initialAutoWeekMode;

  for (const line of lines) {
    const upperLine = line.toUpperCase();
    if (targetMode === 'AUTO') {
      if (/\bWEEK\s*2\b|\bWK\s*2\b|\bDRAFT\s+SCHEDULE\b|\bNEXT\s+WEEK\b/.test(upperLine)) {
        runningSectionWeekMode = 'WEEK 2: DRAFT';
      } else if (/\bWEEK\s*1\b|\bWK\s*1\b|\bFINAL\s+SCHEDULE\b/.test(upperLine)) {
        runningSectionWeekMode = 'WEEK 1: FINAL';
      }
    }

    if (
      /SPURS|VS\.?|@|CONCERT|LOVB|RODEO|DISNEY|WRESTLING|HOCKEY|MONSTER|EXPO|TSO|TRANS-SIBERIAN|CIRQUE|UFC/i.test(line) &&
      !/^(DATE|DAY|NAME|CREW|SHIFT|NOTE|TOTAL)\b/i.test(line)
    ) {
      const cleanLine = line.replace(/\s*\|\s*/g, ' • ').trim();
      if (!eventSnippets.includes(cleanLine)) {
        eventSnippets.push(cleanLine);
      }

      const lineDateTokens = extractDateTokensFromText(line, baseYear);
      const fallbackToken = allDateTokens[importedGames.length];
      const dateToken = lineDateTokens[0]?.token || fallbackToken?.token || '';
      const isoKey = lineDateTokens[0]?.isoKey || fallbackToken?.isoKey || null;
      const dedupeKey = isoKey || `pdf-${importedGames.length}-${cleanLine.slice(0, 20)}`;

      if (isoKey) {
        weekModeByIso[isoKey] = runningSectionWeekMode;
      }

      if (!seenKeys.has(dedupeKey)) {
        seenKeys.add(dedupeKey);
        let monAbbr = 'DEC';
        let yr = baseYear;
        if (isoKey) {
          const [yPart, mPart] = isoKey.split('-').map(n => parseInt(n, 10));
          if (mPart >= 1 && mPart <= 12) monAbbr = SHORT_MONTHS[mPart - 1];
          if (yPart) yr = yPart;
        } else {
          const monthAbbrMatch = dateToken.match(/(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)/i);
          if (monthAbbrMatch) {
            monAbbr = monthAbbrMatch[1].toUpperCase();
            yr = resolveYearForMonth(monAbbr, baseYear);
          }
        }

        const timeMatch = line.match(/\b(\d{1,2}(?::\d{2})?\s*(?:AM|PM)(?:\s*CT)?)\b/i);
        const cleanMatchup = cleanLine
          .replace(lineDateTokens[0]?.token || '', '')
          .replace(/•+/g, ' ')
          .trim()
          .toUpperCase();

        importedGames.push({
          key: isoKey || `pdf-${Date.now()}-${importedGames.length}`,
          dateLabel: dateToken || `${monAbbr} EVENT`,
          monthLabel: `${monAbbr} ${yr}`,
          matchup: cleanMatchup || cleanLine.toUpperCase(),
          time: timeMatch ? timeMatch[1].toUpperCase() : 'TBD',
          venue: 'Frost Bank Center',
          isHome: !/\bAT\b|@/.test(cleanLine.toUpperCase()),
          status: 'UPCOMING',
          weekMode: runningSectionWeekMode,
        });
      }
    }
  }

  // Fallback if dates exist without recognized event lines
  if (importedGames.length === 0 && allDateTokens.length > 0) {
    const seenFallback = new Set<string>();
    allDateTokens.slice(0, 14).forEach((entry, idx) => {
      if (seenFallback.has(entry.isoKey)) return;
      seenFallback.add(entry.isoKey);
      const [yPart, mPart, dPart] = entry.isoKey.split('-').map(n => parseInt(n, 10));
      const monAbbr = mPart >= 1 && mPart <= 12 ? SHORT_MONTHS[mPart - 1] : 'DEC';
      const yr = yPart || baseYear;
      const mode = weekModeByIso[entry.isoKey] || initialAutoWeekMode;
      weekModeByIso[entry.isoKey] = mode;

      importedGames.push({
        key: entry.isoKey || `pdf-day-${Date.now()}-${idx}`,
        dateLabel: entry.token || `${monAbbr} ${dPart}`,
        monthLabel: `${monAbbr} ${yr}`,
        matchup: `ARENA OPERATIONS • ${entry.token || `${monAbbr} ${dPart}`}`,
        time: 'SEE PDF',
        venue: 'Frost Bank Center',
        isHome: true,
        status: 'UPCOMING',
        weekMode: mode,
      });
    });
  }

  // 4) Walk lines top-to-bottom to parse per-date & per-week crew shift assignments
  const dateAssignmentsByIso: Record<string, Record<string, PdfDateShiftAssignment>> = {};
  const latestMemberAssignment: Record<string, PdfDateShiftAssignment> = {};
  const matchedCrewIds = new Set<string>();
  let parsedAssignmentCount = 0;

  let activeSectionWeekMode: 'WEEK 1: FINAL' | 'WEEK 2: DRAFT' = initialAutoWeekMode;
  let activeSectionDateIsos: string[] =
    expandedWeekOfDates.length > 0
      ? expandedWeekOfDates
      : uniqueDocDates.length > 0 && uniqueDocDates.length <= 7
      ? expandToFullWeekCluster(uniqueDocDates)
      : options?.fallbackDatesForWeek || [];
  let headerBlockIndex = 0;
  let blockDeclaredWeek1 = false;

  const recordAssignment = (
    isoKey: string,
    memberId: string,
    assignment: PdfDateShiftAssignment,
    weekMode: 'WEEK 1: FINAL' | 'WEEK 2: DRAFT'
  ) => {
    if (!dateAssignmentsByIso[isoKey]) dateAssignmentsByIso[isoKey] = {};
    dateAssignmentsByIso[isoKey][memberId] = assignment;
    weekModeByIso[isoKey] = weekMode;
    latestMemberAssignment[memberId] = assignment;
    matchedCrewIds.add(memberId);
    parsedAssignmentCount += 1;
  };

  for (const line of lines) {
    const upperLine = line.toUpperCase();

    // Switch section week mode only when AUTO (so manual WEEK_1 / WEEK_2 target overrides stale PDF labels)
    if (targetMode === 'AUTO') {
      if (/\bWEEK\s*2\b|\bWK\s*2\b|\bDRAFT\s+SCHEDULE\b|\bNEXT\s+WEEK\b/.test(upperLine)) {
        activeSectionWeekMode = 'WEEK 2: DRAFT';
        blockDeclaredWeek1 = false;
      } else if (/\bWEEK\s*1\b|\bWK\s*1\b|\bFINAL\s+SCHEDULE\b/.test(upperLine)) {
        activeSectionWeekMode = 'WEEK 1: FINAL';
        blockDeclaredWeek1 = true;
      }
    }

    // Check for "WEEK OF <date>" or "<date> - <date>" header inside section
    const inlineWeekOf = line.match(/week\s+of\s+([A-Za-z0-9\s\-–/,]+)/i);
    const rowDateTokens = extractDateTokensFromText(line, baseYear);
    const isCrewRow = existingRoster.some(m => matchesCrewMemberLine(line, m));

    if (inlineWeekOf) {
      const wkTokens = extractDateTokensFromText(inlineWeekOf[1], baseYear);
      if (wkTokens.length > 0) {
        activeSectionDateIsos = expandIsoWeekDates(wkTokens[0].isoKey, 7);
        if (targetMode === 'AUTO' && headerBlockIndex >= 1 && !blockDeclaredWeek1) {
          activeSectionWeekMode = 'WEEK 2: DRAFT';
        }
        headerBlockIndex += 1;
        blockDeclaredWeek1 = false;
        activeSectionDateIsos.forEach(iso => {
          weekModeByIso[iso] = activeSectionWeekMode;
        });
      }
    } else if (
      !isCrewRow &&
      rowDateTokens.length === 2 &&
      /(?:-|–|\bTO\b|\bTHROUGH\b|\bTHRU\b)/i.test(line)
    ) {
      const d1 = new Date(`${rowDateTokens[0].isoKey}T00:00:00`).getTime();
      const d2 = new Date(`${rowDateTokens[1].isoKey}T00:00:00`).getTime();
      const diffDays = Math.round((d2 - d1) / 86400000);
      if (diffDays >= 4 && diffDays <= 7) {
        activeSectionDateIsos = expandIsoWeekDates(rowDateTokens[0].isoKey, Math.max(7, diffDays + 1)).slice(0, 7);
        if (targetMode === 'AUTO' && headerBlockIndex >= 1 && !blockDeclaredWeek1) {
          activeSectionWeekMode = 'WEEK 2: DRAFT';
        }
        headerBlockIndex += 1;
        blockDeclaredWeek1 = false;
        activeSectionDateIsos.forEach(iso => {
          weekModeByIso[iso] = activeSectionWeekMode;
        });
        continue;
      }
    }

    // Check if this line is a multi-column date header row (2+ date tokens, not a crew line)
    if (!isCrewRow && rowDateTokens.length >= 2) {
      const rawIsos = rowDateTokens.map(d => d.isoKey);
      activeSectionDateIsos = rawIsos.length >= 7 ? rawIsos : expandToFullWeekCluster(rawIsos);
      // If a multi-week PDF has two separate table blocks in AUTO mode, treat block #2+ as WEEK 2: DRAFT unless explicitly labeled WEEK 1
      if (targetMode === 'AUTO' && headerBlockIndex >= 1 && !blockDeclaredWeek1) {
        activeSectionWeekMode = 'WEEK 2: DRAFT';
      }
      headerBlockIndex += 1;
      blockDeclaredWeek1 = false;
      activeSectionDateIsos.forEach(iso => {
        weekModeByIso[iso] = activeSectionWeekMode;
      });
      continue;
    }

    if (!isCrewRow) continue;

    // Match each crew member found on this line
    for (const member of existingRoster) {
      if (!matchesCrewMemberLine(line, member)) continue;

      const cells = line.split('|').map(c => c.trim()).filter(Boolean);
      const nameColIdx = cells.findIndex(c => matchesCrewMemberLine(c, member));

      let shiftCells: string[] = [];
      if (nameColIdx >= 0 && cells.length > nameColIdx + 1) {
        shiftCells = cells.slice(nameColIdx + 1);
      } else {
        const colonIdx = line.indexOf(':');
        if (colonIdx !== -1) {
          shiftCells = [line.slice(colonIdx + 1).trim()];
        } else {
          shiftCells = [line];
        }
      }

      // Case A: Multi-day column row matching header dates (e.g., Mon..Sun)
      if (shiftCells.length >= 2 && activeSectionDateIsos.length >= 2) {
        const pairCount = Math.min(shiftCells.length, activeSectionDateIsos.length);
        let mappedAnyColumn = false;
        for (let colIdx = 0; colIdx < pairCount; colIdx++) {
          const parsedCell = parseShiftCell(shiftCells[colIdx]);
          if (parsedCell) {
            recordAssignment(activeSectionDateIsos[colIdx], member.id, parsedCell, activeSectionWeekMode);
            mappedAnyColumn = true;
          }
        }
        if (mappedAnyColumn) continue;
      }

      // Case B: Inline date + shift pairs on the same line (e.g. "14-DEC: 3:30A-12P | 15-DEC: OFF")
      if (rowDateTokens.length >= 1 && shiftCells.length >= 1) {
        let mappedInline = false;
        for (const cell of shiftCells) {
          const cellDates = extractDateTokensFromText(cell, baseYear);
          const parsedCell = parseShiftCell(cell);
          if (cellDates.length > 0 && parsedCell) {
            cellDates.forEach(cd => {
              recordAssignment(cd.isoKey, member.id, parsedCell, activeSectionWeekMode);
            });
            mappedInline = true;
          }
        }
        if (mappedInline) continue;
      }

      // Case C: Single shift/call-time entry for this crew member across the active week dates
      const combinedShiftText = shiftCells.join(' ');
      const singleParsed = parseShiftCell(combinedShiftText) || parseShiftCell(line);
      if (singleParsed) {
        const targetDates =
          activeSectionDateIsos.length > 0
            ? activeSectionDateIsos
            : options?.fallbackDatesForWeek && options.fallbackDatesForWeek.length > 0
            ? options.fallbackDatesForWeek
            : [];

        if (targetDates.length > 0) {
          targetDates.forEach(iso => {
            recordAssignment(iso, member.id, singleParsed, activeSectionWeekMode);
          });
        } else {
          latestMemberAssignment[member.id] = singleParsed;
          matchedCrewIds.add(member.id);
          parsedAssignmentCount += 1;
        }
      }
    }
  }

  // Ensure all fallback week dates get the weekMode tag if assignments or games targeted them
  Object.keys(dateAssignmentsByIso).forEach(iso => {
    if (!weekModeByIso[iso]) {
      weekModeByIso[iso] = initialAutoWeekMode;
    }
  });

  // Group all detected dates into distinct 7-day week clusters so multi-week PDFs automatically set earliest = Final and latest = Draft
  const allDetectedIsos = Array.from(
    new Set([
      ...Object.keys(weekModeByIso),
      ...Object.keys(dateAssignmentsByIso),
      ...importedGames.map(g => g.key),
    ])
  )
    .filter(iso => /^\d{4}-\d{2}-\d{2}$/.test(iso))
    .sort();

  const weekClusters: string[][] = [];
  for (const iso of allDetectedIsos) {
    const ms = new Date(`${iso}T00:00:00`).getTime();
    const lastCluster = weekClusters[weekClusters.length - 1];
    if (!lastCluster) {
      weekClusters.push([iso]);
    } else {
      const startMs = new Date(`${lastCluster[0]}T00:00:00`).getTime();
      const diffDays = Math.round((ms - startMs) / 86400000);
      if (diffDays <= 6) {
        lastCluster.push(iso);
      } else {
        weekClusters.push([iso]);
      }
    }
  }

  if (targetMode === 'AUTO' && weekClusters.length >= 2) {
    // Chronological rule: earlier week(s) = WEEK 1: FINAL, latest week = WEEK 2: DRAFT
    const earlierClusters = weekClusters.slice(0, -1);
    const latestCluster = weekClusters[weekClusters.length - 1];
    const expandedEarlier = expandToFullWeekCluster(earlierClusters.flat());
    const expandedLatest = expandToFullWeekCluster(latestCluster).filter(
      iso => !expandedEarlier.includes(iso)
    );

    expandedEarlier.forEach(iso => {
      weekModeByIso[iso] = 'WEEK 1: FINAL';
    });
    expandedLatest.forEach(iso => {
      weekModeByIso[iso] = 'WEEK 2: DRAFT';
    });
  } else {
    // Single-week PDF (or manual WEEK_1 / WEEK_2 target)
    const rawWeek1Seed = Object.entries(weekModeByIso)
      .filter(([, m]) => m === 'WEEK 1: FINAL')
      .map(([iso]) => iso);
    const rawWeek2Seed = Object.entries(weekModeByIso)
      .filter(([, m]) => m === 'WEEK 2: DRAFT')
      .map(([iso]) => iso);

    if (rawWeek1Seed.length === 0 && rawWeek2Seed.length === 0 && options?.fallbackDatesForWeek?.length) {
      if (initialAutoWeekMode === 'WEEK 2: DRAFT') {
        rawWeek2Seed.push(...options.fallbackDatesForWeek);
      } else {
        rawWeek1Seed.push(...options.fallbackDatesForWeek);
      }
    }

    const expandedWeek1Dates = expandToFullWeekCluster(rawWeek1Seed);
    const expandedWeek2Dates = expandToFullWeekCluster(rawWeek2Seed);

    expandedWeek1Dates.forEach(iso => {
      if (!rawWeek2Seed.includes(iso)) {
        weekModeByIso[iso] = 'WEEK 1: FINAL';
      }
    });
    expandedWeek2Dates.forEach(iso => {
      if (!rawWeek1Seed.includes(iso)) {
        weekModeByIso[iso] = 'WEEK 2: DRAFT';
      }
    });
  }

  const week1Dates = Object.entries(weekModeByIso)
    .filter(([, m]) => m === 'WEEK 1: FINAL')
    .map(([iso]) => iso)
    .sort();
  const week2Dates = Object.entries(weekModeByIso)
    .filter(([, m]) => m === 'WEEK 2: DRAFT')
    .map(([iso]) => iso)
    .sort();

  // Keep importedGames weekMode synchronized with their full-week classification
  const syncedImportedGames = importedGames.map(g => ({
    ...g,
    weekMode: weekModeByIso[g.key] || g.weekMode,
  }));

  const detectedWeekModes = Array.from(
    new Set(
      Object.values(weekModeByIso).length > 0
        ? Object.values(weekModeByIso)
        : [initialAutoWeekMode]
    )
  );

  const matchedCrewCount = matchedCrewIds.size;
  const updatedRoster: CrewProfile[] = existingRoster.map(member => {
    const latest = latestMemberAssignment[member.id];
    if (!latest) return member;
    return {
      ...member,
      shift: latest.shift,
      callTime: latest.callTime,
      isCallInOut: latest.isCallInOut ?? (latest.shift === 'CALL-IN' ? true : member.isCallInOut),
    };
  });

  const summarySource =
    eventSnippets.slice(0, 6).join(' • ') ||
    syncedImportedGames.map(g => `${g.dateLabel}: ${g.matchup}`).slice(0, 4).join(' • ');

  const brief: ShiftBriefDoc = {
    weekLabel,
    eventSummary:
      summarySource || `${fileName} (${syncedImportedGames.length} dates, ${matchedCrewCount} crew matched)`,
    mod,
    notes: normalized.slice(0, 4000),
  };

  return {
    brief,
    importedGames: syncedImportedGames,
    updatedRoster,
    matchedCrewCount,
    rawText: normalized,
    dateAssignmentsByIso,
    weekModeByIso,
    week1Dates,
    week2Dates,
    detectedWeekModes,
    parsedAssignmentCount,
  };
}

function getAllResultIsoDates(res: ParsedWeeklyPdfResult): string[] {
  return Array.from(
    new Set([
      ...res.week1Dates,
      ...res.week2Dates,
      ...Object.keys(res.weekModeByIso),
      ...Object.keys(res.dateAssignmentsByIso),
      ...res.importedGames.map(g => g.key),
    ])
  )
    .filter(iso => /^\d{4}-\d{2}-\d{2}$/.test(iso))
    .sort();
}

export function reclassifyParsedPdfWeekMode(
  res: ParsedWeeklyPdfResult,
  targetMode: 'WEEK 1: FINAL' | 'WEEK 2: DRAFT'
): ParsedWeeklyPdfResult {
  const allIsos = expandToFullWeekCluster(getAllResultIsoDates(res));
  const nextWeekModeByIso: Record<string, 'WEEK 1: FINAL' | 'WEEK 2: DRAFT'> = {};
  allIsos.forEach(iso => {
    nextWeekModeByIso[iso] = targetMode;
  });
  return {
    ...res,
    weekModeByIso: nextWeekModeByIso,
    week1Dates: targetMode === 'WEEK 1: FINAL' ? allIsos : [],
    week2Dates: targetMode === 'WEEK 2: DRAFT' ? allIsos : [],
    importedGames: res.importedGames.map(g => ({ ...g, weekMode: targetMode })),
    detectedWeekModes: [targetMode],
  };
}

/**
 * When 2 (or more) schedule PDFs are uploaded at a time, automatically decipher
 * Final (Week 1) vs Drafted (Week 2): the drafted schedule is ALWAYS the latest week.
 */
export function reconcileScheduleBatchChronology(
  results: ParsedWeeklyPdfResult[]
): ParsedWeeklyPdfResult[] {
  if (results.length <= 1) return results;

  const meta = results.map((res, idx) => {
    const isos = getAllResultIsoDates(res);
    const earliestIso = isos[0] || '';
    const latestIso = isos[isos.length - 1] || '';
    const earliestMs = earliestIso ? new Date(`${earliestIso}T00:00:00`).getTime() : NaN;
    const latestMs = latestIso ? new Date(`${latestIso}T00:00:00`).getTime() : NaN;
    const upperDoc = `${res.brief.weekLabel} ${res.rawText}`.toUpperCase();
    const hasDraftKeyword = /\bDRAFT\b|\bWEEK\s*2\b|\bWK\s*2\b|\bNEXT\s+WEEK\b/.test(upperDoc);
    const hasFinalKeyword = /\bFINAL\b|\bWEEK\s*1\b|\bWK\s*1\b/.test(upperDoc);
    return { res, idx, isos, earliestMs, latestMs, hasDraftKeyword, hasFinalKeyword };
  });

  const dated = meta.filter(m => Number.isFinite(m.latestMs));
  if (dated.length >= 2) {
    const maxLatestMs = Math.max(...dated.map(m => m.latestMs));
    const minEarliestMs = Math.min(...dated.map(m => m.earliestMs));

    // Only apply chronological split if the schedules actually span different dates/weeks
    if (maxLatestMs - minEarliestMs >= 3 * 86400000) {
      // Latest week is ALWAYS the drafted one (WEEK 2: DRAFT); earlier week(s) are WEEK 1: FINAL
      const maxStartMs = Math.max(...dated.map(m => m.earliestMs));
      return meta.map(m => {
        if (!Number.isFinite(m.earliestMs)) {
          return reclassifyParsedPdfWeekMode(
            m.res,
            m.hasDraftKeyword && !m.hasFinalKeyword ? 'WEEK 2: DRAFT' : 'WEEK 1: FINAL'
          );
        }
        const isLatestWeek =
          m.earliestMs === maxStartMs || m.latestMs >= maxLatestMs - 2 * 86400000;
        return reclassifyParsedPdfWeekMode(
          m.res,
          isLatestWeek ? 'WEEK 2: DRAFT' : 'WEEK 1: FINAL'
        );
      });
    }
  }

  // Fallback when dates are missing or identical: use explicit Draft/Final keywords, else last file = Draft
  const explicitDraftExists = meta.some(m => m.hasDraftKeyword && !m.hasFinalKeyword);
  return meta.map((m, i) => {
    const isDraft = explicitDraftExists
      ? m.hasDraftKeyword && !m.hasFinalKeyword
      : i === meta.length - 1;
    return reclassifyParsedPdfWeekMode(m.res, isDraft ? 'WEEK 2: DRAFT' : 'WEEK 1: FINAL');
  });
}

