import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { prepareZXingModule, writeBarcode } from 'zxing-wasm/writer';
import { findSlipQr } from '../barcode';
import { crc16, makeSlipQr, parseSlipQr, slipQrNote } from '../slipqr';
import { Store } from '../store';
import { runTool, type ToolContext } from '../tools';
import { NOW, testConfig } from './helpers';

/** Made-up references only. */
const REF_A = '2026110512345678ABCDE';
const REF_B = '2026110599999999ZZZZZ';

async function qrPng(text: string): Promise<Buffer> {
  const wasm = readFileSync(createRequire(import.meta.url).resolve('zxing-wasm/writer/zxing_writer.wasm'));
  await prepareZXingModule({ overrides: { wasmBinary: wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) as ArrayBuffer }, fireImmediately: true });
  const out = await writeBarcode(text, { format: 'QRCode', scale: 4 });
  return Buffer.from(await out.image!.arrayBuffer());
}

describe('reading the QR code on a bank slip', () => {
  it('uses the EMVCo checksum', () => {
    expect(crc16('123456789')).toBe('29B1'); // the CRC-16/CCITT-FALSE check value
  });

  it('reads the bank and the transaction ref', () => {
    expect(parseSlipQr(makeSlipQr('004', REF_A))).toEqual({ bankCode: '004', bank: 'KBank', ref: REF_A });
    expect(parseSlipQr(makeSlipQr('014', REF_B))?.bank).toBe('SCB');
    expect(parseSlipQr(makeSlipQr('999', REF_B))?.bank).toBe('bank 999');
  });

  it('ignores other QR codes and damaged ones', () => {
    const good = makeSlipQr('004', REF_A);
    const edited = good.replace('12345678', '12345679'); // one digit changed: checksum no longer matches
    expect(parseSlipQr(edited)).toBeNull();
    expect(parseSlipQr('https://example.com/pay')).toBeNull();
    // A PromptPay payment code: tag 00 is the format version "01", not a slip.
    expect(parseSlipQr('000201010211292700160000000000000000011300668123456785802TH530376463041234')).toBeNull();
  });

  it('finds the slip QR in a photo, on the NAS', async () => {
    expect(await findSlipQr(await qrPng(makeSlipQr('006', REF_A)))).toEqual({ bankCode: '006', bank: 'Krungthai', ref: REF_A });
    expect(await findSlipQr(await qrPng('https://example.com'))).toBeNull();
    expect(await findSlipQr(Buffer.from('not an image'))).toBeNull();
  });

  it('tells the AI when the slip was already logged', () => {
    const qr = parseSlipQr(makeSlipQr('004', REF_A))!;
    expect(slipQrNote([{ photo: 1, qr }], [])).toMatch(/KBank, transaction ref .*used as the entry's ref/);
    const note = slipQrNote([{ photo: 2, qr }], [{ id: 12, day: '2026-11-05', amount: 350, payee: 'Made-up Cafe', ref: REF_A }]);
    expect(note).toMatch(/in photo 2/);
    expect(note).toMatch(/ALREADY LOGGED as #12 \(2026-11-05, 350 THB, Made-up Cafe\)/);
  });
});

describe('logging a slip with a QR code', () => {
  it('keeps the QR ref, so another screenshot of the same slip is found as a copy', async () => {
    const store = new Store(null);
    const chat = 'telegram:1';
    const tool = (input: unknown, extra: Partial<ToolContext>) => runTool('money_log', input, { chatKey: chat, store, cfg: testConfig(), google: null, now: () => NOW, ...extra });
    const png = await qrPng(makeSlipQr('004', REF_A));
    const photo = { mediaType: 'image/png' as const, data: png.toString('base64') };
    const item = { date: '2026-11-05', time: '12:00', amount: 350, currency: 'THB', category: 'food', payee: 'Made-up Cafe', account: '', ref: 'printed-123', note: '', discount: 0, paid_with: 'bank', card: '', loan: '', interest: 0, from_file: 1 };
    await tool({ source: 'slip', items: [item] }, { turnImages: [photo] });
    expect(store.money(chat)).toHaveLength(1);
    expect(store.money(chat)[0].ref).toBe(REF_A);
    // The same transfer again, a different copy, read a little differently by the AI (no time, another printed ref).
    const again = await tool({ source: 'slip', items: [{ ...item, time: '', ref: 'other' }] }, { turnImages: [{ mediaType: 'image/png', data: Buffer.concat([png, Buffer.from([0])]).toString('base64') }] });
    expect(store.money(chat)).toHaveLength(1);
    expect(JSON.stringify(again)).toMatch(/already|copy|duplicate|skipp/i);
  });
});
