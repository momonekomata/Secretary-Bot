import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IncomingMessage } from '../channel';
import { pageSource, Telegram } from '../telegram';
import { testConfig } from './helpers';

/** A relay that answers getFile, and the file download as `files` says (per file: a list of statuses, the last repeating). */
function relay(files: Record<string, number[]>) {
  const tried: string[] = [];
  vi.stubGlobal('fetch', async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith('/getFile')) return Response.json({ ok: true, result: { file_path: 'photos/x.jpg' } });
    if (url.includes('/sendMessage') || url.includes('/sendChatAction')) return Response.json({ ok: true, result: {} });
    const id = Object.keys(files).find((k) => url.includes(k)) ?? '';
    tried.push(id);
    const statuses = files[id];
    const status = statuses.length > 1 ? statuses.shift()! : statuses[0];
    return status === 200 ? new Response(Buffer.from('jpeg-bytes')) : new Response('<html>Bad Gateway</html>', { status });
  });
  return tried;
}

const photo = (id: string) => [{ file_id: id, file_size: 1000 }];

describe('Telegram file downloads through the relay', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('retries a download that gets a 502, and gives up on a 404 at once', async () => {
    const logs: string[] = [];
    const tg = new Telegram({ ...testConfig().telegram, token: 't', apiUrl: '' }, {} as never, (...a) => logs.push(a.join(' ')));
    tg.retryMs = [0, 0];
    // One getFile per download, so the file path is the same: tell the files apart by call order.
    const tried = relay({ '': [502, 200] });
    const download = (tg as unknown as { download: (id: string) => Promise<Buffer> }).download.bind(tg);
    expect((await download('a')).toString()).toBe('jpeg-bytes');
    expect(tried).toHaveLength(2);
    expect(logs[0]).toContain('Telegram file download failed (Telegram file download 502), retrying');
    relay({ '': [404] });
    await expect(download('b')).rejects.toThrow('Telegram file download 404');
  });

  it('answers an album with the photos that came through, naming the one that did not', async () => {
    let got: IncomingMessage | undefined;
    const secretary = { isSlow: () => false, handle: async (m: IncomingMessage) => ((got = m), null) };
    const tg = new Telegram({ ...testConfig().telegram, token: 't', apiUrl: '' }, secretary as never, () => undefined);
    tg.retryMs = [0];
    tg.albumWaitMs = 5;
    // The second photo's download keeps failing.
    let n = 0;
    vi.stubGlobal('fetch', async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('/getFile')) return Response.json({ ok: true, result: { file_path: `photos/${++n}.jpg` } });
      if (url.includes('/photos/2.jpg') || url.includes('/photos/4.jpg')) return new Response('bad', { status: 502 });
      return new Response(Buffer.from('jpeg'));
    });
    const msg = (id: number, caption?: string) => ({ update_id: id, message: { message_id: id, chat: { id: 1 }, from: { id: 1, first_name: 'U' }, media_group_id: 'g', photo: photo(`p${id}`), ...(caption ? { caption } : {}) } });
    await Promise.all([tg.handleUpdate(msg(1, 'lunch') as never), tg.handleUpdate(msg(2) as never), tg.handleUpdate(msg(3) as never)]);
    expect(got?.images).toHaveLength(2);
    expect(got?.text).toMatch(/^lunch\n\[Photo\(s\) \d of the 3 sent couldn't be downloaded from Telegram/);
  });
});

describe('which server wrote a 502 page', () => {
  afterEach(() => vi.unstubAllGlobals());
  const nginxPage = (v: string) => `<html>\r\n<head><title>502 Bad Gateway</title></head>\r\n<body>\r\n<center><h1>502 Bad Gateway</h1></center>\r\n<hr><center>${v}</center>\r\n</body>\r\n</html>\r\n`;

  it('reads the signature at the foot of an error page, and nothing else', () => {
    expect(pageSource(nginxPage('nginx/1.31.10'))).toBe(' (page from nginx/1.31.10)');
    expect(pageSource(nginxPage('nginx'))).toBe(' (page from nginx)');
    expect(pageSource('<html>502 Bad Gateway</html>')).toBe('');
    expect(pageSource('')).toBe('');
  });

  it('puts it in the log line of a failed call and of a failed download', async () => {
    const logs: string[] = [];
    const tg = new Telegram({ ...testConfig().telegram, token: 't', apiUrl: '' }, {} as never, (...a) => logs.push(a.join(' ')));
    tg.retryMs = [0];
    let calls = 0;
    vi.stubGlobal('fetch', async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('/getFile')) return Response.json({ ok: true, result: { file_path: 'photos/1.jpg' } });
      if (url.includes('/photos/')) return new Response(nginxPage('nginx/1.31.10'), { status: 502, statusText: 'Bad Gateway' });
      return calls++ === 0 ? new Response(nginxPage('nginx/1.18.0'), { status: 502, statusText: 'Bad Gateway' }) : Response.json({ ok: true, result: {} });
    });
    await tg.send('1', 'hi');
    expect(logs[0]).toBe('Telegram sendMessage failed (Telegram sendMessage: HTTP 502 Bad Gateway (page from nginx/1.18.0)), retrying in 0 s');
    const download = (tg as unknown as { download: (id: string) => Promise<Buffer> }).download.bind(tg);
    await expect(download('x')).rejects.toThrow('Telegram file download 502 (page from nginx/1.31.10)');
  });
});
