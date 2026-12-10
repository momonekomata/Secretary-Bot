/**
 * The small QR code on Thai bank transfer slips ("mini QR" for slip verification). It holds the sending bank and the
 * transaction reference, but not the amount: one transfer always has the same reference, however the slip was saved
 * (a screenshot, the bank's saved image, a forwarded copy), so it finds the same slip sent twice.
 *
 * Layout (EMVCo-style tag, length, value): 00 = { 00 API id "000001", 01 sending bank code, 02 transaction ref },
 * 51 = country "TH", 91 = CRC-16 of everything before its value.
 */

export interface SlipQr {
  /** Bank of Thailand code of the sending bank, e.g. "004". */
  bankCode: string;
  /** Bank name, or the code when unknown. */
  bank: string;
  /** Transaction reference: unique for each transfer. */
  ref: string;
}

/** Bank of Thailand bank codes. */
export const THAI_BANKS: Record<string, string> = {
  '002': 'Bangkok Bank',
  '004': 'KBank',
  '006': 'Krungthai',
  '011': 'ttb',
  '014': 'SCB',
  '017': 'Citibank',
  '018': 'SMBC',
  '020': 'Standard Chartered',
  '022': 'CIMB Thai',
  '024': 'UOB',
  '025': 'Krungsri',
  '030': 'GSB',
  '033': 'GH Bank',
  '034': 'BAAC',
  '039': 'Mizuho',
  '066': 'Islamic Bank',
  '067': 'Tisco',
  '069': 'Kiatnakin Phatra',
  '070': 'ICBC Thai',
  '071': 'Thai Credit',
  '073': 'LH Bank',
};

/** Tag-length-value fields (2-digit tag, 2-digit length). Null when the text doesn't split cleanly. */
export function tlv(s: string): Map<string, string> | null {
  const out = new Map<string, string>();
  let i = 0;
  while (i < s.length) {
    const tag = s.slice(i, i + 2);
    const len = Number(s.slice(i + 2, i + 4));
    if (!/^\d\d$/.test(tag) || !/^\d\d$/.test(s.slice(i + 2, i + 4)) || i + 4 + len > s.length) return null;
    out.set(tag, s.slice(i + 4, i + 4 + len));
    i += 4 + len;
  }
  return out;
}

/** CRC-16/CCITT-FALSE, as hex (the checksum EMVCo QR codes end with). */
export function crc16(s: string): string {
  let crc = 0xffff;
  for (const b of Buffer.from(s, 'utf8')) {
    crc ^= b << 8;
    for (let k = 0; k < 8; k++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

/** Reads a slip QR's text; null for any other QR (a PromptPay payment code, a link...). */
export function parseSlipQr(text: string): SlipQr | null {
  const s = text.trim();
  const top = tlv(s);
  const inner = top?.get('00') ? tlv(top.get('00')!) : null;
  if (!top || !inner) return null;
  const ref = inner.get('02') ?? '';
  const bankCode = inner.get('01') ?? '';
  if (inner.get('00') !== '000001' || !/^[A-Za-z0-9]{6,40}$/.test(ref) || !/^\d{3}$/.test(bankCode)) return null;
  if (top.has('51') && top.get('51') !== 'TH') return null;
  // When the checksum is there, it must match: a damaged or edited code is not trusted.
  const crc = top.get('91');
  if (crc !== undefined && crc.toUpperCase() !== crc16(s.slice(0, s.length - crc.length))) return null;
  return { bankCode, bank: THAI_BANKS[bankCode] ?? `bank ${bankCode}`, ref };
}

/** A slip QR's text for tests and examples: the same layout, with a correct checksum. */
export function makeSlipQr(bankCode: string, ref: string): string {
  const inner = `0006000001` + `01${String(bankCode.length).padStart(2, '0')}${bankCode}` + `02${String(ref.length).padStart(2, '0')}${ref}`;
  const body = `00${String(inner.length).padStart(2, '0')}${inner}5102TH9104`;
  return body + crc16(body);
}

/** What the AI is told about the slip QR codes in a message's photos (English: it's for the AI). */
export function slipQrNote(found: { photo: number; qr: SlipQr }[], logged: { id: number; day: string; amount: number; payee: string; ref?: string }[]): string {
  const clean = (r?: string) => (r ?? '').replace(/\s+/g, '');
  return found
    .map(({ photo, qr }) => {
      const same = logged.find((x) => clean(x.ref) === qr.ref);
      const where = found.length > 1 || photo > 1 ? ` in photo ${photo}` : '';
      return same
        ? `[Bank slip QR${where}: ${qr.bank}, transaction ref ${qr.ref}. This slip is ALREADY LOGGED as #${same.id} (${same.day}, ${same.amount} THB, ${same.payee}): don't log it again; tell the user.]`
        : `[Bank slip QR${where}: ${qr.bank}, transaction ref ${qr.ref} (read from the slip's QR code; it is used as the entry's ref).]`;
    })
    .join('\n');
}
