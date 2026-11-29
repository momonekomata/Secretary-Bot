import { afterEach, describe, expect, it, vi } from 'vitest';
import { Agent } from '../agent';
import { Briefings } from '../briefings';
import { Secretary } from '../channel';
import { runCommand, type Button } from '../commands';
import { Hermes, hermesCommand, isDeepResearch, withProposals, type HermesOptions } from '../hermes';
import type { HermesRun } from '../store';
import type { Provider, TurnRequest } from '../llm/types';
import { Store } from '../store';
import { Telegram } from '../telegram';
import { runTool, toolSpecs } from '../tools';
import { NOW, testConfig } from './helpers';

const URL_ = 'http://hermes.test:8642';
const KEY = 'test-key-0123456789abcdef';

interface Call {
  method: string;
  path: string;
  auth: string | null;
  body: unknown;
}

/**
 * A fake Hermes API server: POST /v1/runs starts a run, each GET returns the next scripted status (the last one
 * repeats), or what `statuses` returns when it's a function of the calls so far.
 */
function fakeHermes(statuses: unknown[] | ((calls: Call[]) => unknown), opts: { startStatus?: number } = {}) {
  const calls: Call[] = [];
  const next = () => (typeof statuses === 'function' ? statuses(calls) : statuses.length > 1 ? statuses.shift() : statuses[0]);
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const call: Call = {
      method: init?.method ?? 'GET',
      path: url.pathname,
      auth: new Headers(init?.headers).get('authorization'),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(call);
    if (call.method === 'POST' && call.path === '/v1/runs') {
      return opts.startStatus ? Response.json({ error: { message: 'nope' } }, { status: opts.startStatus }) : Response.json({ run_id: 'run_1', status: 'started' }, { status: 202 });
    }
    if (call.method === 'GET' && call.path === '/v1/runs/run_1') return Response.json(next());
    if (call.method === 'POST' && call.path.endsWith('/approval')) return Response.json({ status: 'resolved' });
    if (call.method === 'POST' && call.path.endsWith('/stop')) return Response.json({ status: 'stopping' });
    if (call.path === '/v1/models') return Response.json({ data: [] });
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
  return { fetchFn, calls };
}

function makeHermes(statuses: Parameters<typeof fakeHermes>[0], opts: { startStatus?: number; now?: () => number; saved?: HermesOptions['saved'] } = {}) {
  const api = fakeHermes(statuses, opts);
  const sent: { chatKey: string; text: string; buttons?: Button[][] }[] = [];
  const done: { chatKey: string; task: string; output: string }[] = [];
  // Checks run back to back, but yield to the test in between.
  const hermes = new Hermes({ url: URL_, key: KEY, fetch: api.fetchFn, wait: () => new Promise((r) => setTimeout(r, 0)), now: opts.now, saved: opts.saved });
  hermes.setSender(
    async (chatKey, text, buttons) => void sent.push({ chatKey, text, buttons }),
    (chatKey, task, output) => void done.push({ chatKey, task, output }),
  );
  return { hermes, sent, done, calls: api.calls };
}

const settle = (h: Hermes) => Promise.all([...h.watching]);

describe('Telegram relay', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('sends Bot API calls to TELEGRAM_API_URL when set, else to api.telegram.org', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', async (input: string | URL | Request) => {
      urls.push(String(input));
      return Response.json({ ok: true, result: {} });
    });
    await new Telegram({ ...testConfig().telegram, token: 't', apiUrl: 'http://relay.test:8081' }, {} as never, () => undefined).send('1', 'hi');
    await new Telegram({ ...testConfig().telegram, token: 't', apiUrl: '' }, {} as never, () => undefined).send('1', 'hi');
    expect(urls).toEqual(['http://relay.test:8081/bott/sendMessage', 'https://api.telegram.org/bott/sendMessage']);
  });

  it("retries a send when the relay answers with an HTML error page instead of Telegram's JSON", async () => {
    const answers = [new Response('<html>502 Bad Gateway</html>', { status: 502, statusText: 'Bad Gateway' }), Response.json({ ok: true, result: {} })];
    let calls = 0;
    vi.stubGlobal('fetch', async () => (calls++, answers.shift()!));
    const logs: string[] = [];
    const tg = new Telegram({ ...testConfig().telegram, token: 't', apiUrl: 'http://relay.test:8081' }, {} as never, (...a) => logs.push(a.join(' ')));
    tg.retryMs = [0, 0, 0];
    await tg.send('1', 'hi');
    expect(calls).toBe(2);
    expect(logs).toEqual(['Telegram sendMessage failed (Telegram sendMessage: HTTP 502 Bad Gateway), retrying in 0 s']);
  });

  it('gives up after the retries with a readable error, and does not retry what Telegram refused', async () => {
    let calls = 0;
    vi.stubGlobal('fetch', async () => (calls++, new Response('<html>502</html>', { status: 502, statusText: 'Bad Gateway' })));
    const tg = new Telegram({ ...testConfig().telegram, token: 't', apiUrl: '' }, {} as never, () => undefined);
    tg.retryMs = [0, 0];
    await expect(tg.send('1', 'hi')).rejects.toThrow('Telegram sendMessage: HTTP 502 Bad Gateway');
    expect(calls).toBe(3);
    calls = 0;
    vi.stubGlobal('fetch', async () => (calls++, Response.json({ ok: false, description: 'Bad Request: chat not found' }, { status: 400 })));
    await expect(tg.send('1', 'hi')).rejects.toThrow('Telegram sendMessage: Bad Request: chat not found');
    expect(calls).toBe(1);
  });
});

describe('Hermes', () => {
  it('is off without a URL and key: no tool, and /hermes says how to connect it', async () => {
    expect(new Hermes({ url: '', key: '' }).available).toBe(false);
    expect(toolSpecs({ wanikani: false, google: null, maps: false }).some((t) => t.name === 'ask_hermes')).toBe(false);
    expect(toolSpecs({ wanikani: false, google: null, maps: false, hermes: true }).some((t) => t.name === 'ask_hermes')).toBe(true);
    expect((await hermesCommand(null, 'telegram:1', 'check disk')).text).toMatch(/HERMES_URL/);
  });

  it('the AI only prepares a task: nothing reaches Hermes until the user taps Send', async () => {
    const { hermes, calls } = makeHermes([{ status: 'completed', output: 'ok' }]);
    const r = await runTool('ask_hermes', { task: 'Check free disk space' }, { chatKey: 'telegram:1', store: new Store(null), cfg: testConfig(), google: null, hermes });
    expect(r.isError).toBeFalsy();
    expect(r.content).toMatch(/nothing has run yet/);
    expect(calls).toEqual([]);
    const [job] = hermes.take('telegram:1');
    expect(job).toMatchObject({ id: 1, task: 'Check free disk space', state: 'proposed' });
    expect(hermes.take('telegram:1')).toEqual([]);
  });

  it('shows prepared tasks under the reply with Send and Cancel buttons', () => {
    const h = new Hermes({ url: URL_, key: KEY });
    const job = h.propose('telegram:1', 'Restart the uptime container')!;
    const reply = withProposals({ text: "I've prepared it.", buttons: [[{ label: 'x', command: '/x' }]] }, [job]);
    expect(reply.text).toContain('Task for Hermes (#1): Restart the uptime container');
    expect(reply.text).toContain('Nothing runs until you tap Send.');
    expect(reply.buttons).toEqual([
      [{ label: 'x', command: '/x' }],
      [
        { label: '▶️ Send #1 to Hermes', command: '/hermes go 1' },
        { label: '✖️ Cancel', command: '/hermes cancel 1' },
      ],
    ]);
  });

  it('sends a task with the key, then messages the answer and records it', async () => {
    const { hermes, sent, done, calls } = makeHermes([{ status: 'running', session_id: 's1' }, { status: 'completed', output: 'Disk is 12% full.', session_id: 's1' }]);
    const job = hermes.propose('telegram:1', 'Check free disk space')!;
    hermes.take('telegram:1');
    expect(await hermes.start('telegram:1', job.id)).toMatch(/Sent to Hermes \(#1\)/);
    await settle(hermes);
    const start = calls[0];
    expect(start).toMatchObject({ method: 'POST', path: '/v1/runs', auth: `Bearer ${KEY}` });
    expect((start.body as { input: string }).input).toMatch(/^Check free disk space\n\n\(Sent from the user's Secretary Bot chat/);
    expect(sent).toEqual([{ chatKey: 'telegram:1', text: '🛠️ Hermes finished #1:\n\nDisk is 12% full.', buttons: undefined }]);
    expect(done).toEqual([{ chatKey: 'telegram:1', task: 'Check free disk space', output: 'Disk is 12% full.' }]);
    // A second task soon after continues the same Hermes conversation.
    await hermes.start('telegram:1', 'And the memory?');
    await settle(hermes);
    expect(calls.filter((c) => c.method === 'POST' && c.path === '/v1/runs')[1].body).toMatchObject({ session_id: 's1' });
  });

  it('cannot send a task twice, after Cancel, or from another chat', async () => {
    const { hermes } = makeHermes([{ status: 'completed', output: 'ok' }]);
    const a = hermes.propose('telegram:1', 'one')!;
    const b = hermes.propose('telegram:1', 'two')!;
    expect(await hermes.start('telegram:2', a.id)).toMatch(/no Hermes task #1/);
    expect(hermes.cancel('telegram:1', b.id)).toMatch(/Not sent/);
    expect(await hermes.start('telegram:1', b.id)).toMatch(/was cancelled/);
    await hermes.start('telegram:1', a.id);
    expect(await hermes.start('telegram:1', a.id)).toMatch(/already sent/);
    await settle(hermes);
  });

  it("an old prepared task can't be sent any more", async () => {
    let now = NOW.getTime();
    const { hermes, calls } = makeHermes([{ status: 'completed', output: 'ok' }], { now: () => now });
    const job = hermes.propose('telegram:1', 'old task')!;
    now += 31 * 60_000;
    expect(await hermes.start('telegram:1', job.id)).toMatch(/too old/);
    expect(calls).toEqual([]);
  });

  it('a risky command comes back as Allow / Deny buttons, and the answer goes to Hermes', async () => {
    const waiting = {
      status: 'waiting_for_approval',
      pending_controls: [{ kind: 'approval', prompt_id: 'p1', execution_generation: 1, command: 'sudo systemctl restart docker', description: 'service restart', choices: ['once', 'deny'] }],
    };
    // Hermes waits until the approval is answered, then finishes.
    let checksAfter = 0;
    const { hermes, sent, calls } = makeHermes((cs) => {
      if (!cs.some((c) => c.path.endsWith('/approval'))) return waiting;
      return ++checksAfter === 1 ? { status: 'running' } : { status: 'completed', output: 'Restarted.' };
    });
    await hermes.start('telegram:1', 'Restart Docker');
    // Let the watcher reach the approval, then answer it like a tap on "Allow once".
    while (!sent.length) await new Promise((r) => setTimeout(r, 0));
    expect(sent[0].text).toContain('Hermes wants to run this for task #1 (service restart):\nsudo systemctl restart docker');
    expect(sent[0].buttons).toEqual([[{ label: '✅ Allow once', command: '/hermes ok 1' }, { label: '⛔ Deny', command: '/hermes deny 1' }]]);
    expect((await hermesCommand(hermes, 'telegram:1', 'ok 1')).text).toBe('✅ Allowed once (#1): sudo systemctl restart docker');
    await settle(hermes);
    expect(calls.find((c) => c.path === '/v1/runs/run_1/approval')?.body).toEqual({ request_id: 'p1', execution_generation: 1, choice: 'once' });
    expect(sent.filter((s) => s.text.includes('Hermes wants to run'))).toHaveLength(1); // asked once, not on every check
    expect(sent.at(-1)?.text).toBe('🛠️ Hermes finished #1:\n\nRestarted.');
  });

  it('keeps trying to deliver the answer when the chat app is briefly unreachable', async () => {
    const api = fakeHermes([{ status: 'completed', output: 'Done.' }]);
    const waits: number[] = [];
    const hermes = new Hermes({ url: URL_, key: KEY, fetch: api.fetchFn, wait: (ms) => (waits.push(ms), new Promise((r) => setTimeout(r, 0))) });
    let tries = 0;
    const sent: string[] = [];
    hermes.setSender(async (_c, text) => {
      if (++tries < 3) throw new Error('fetch failed');
      sent.push(text);
    });
    await hermes.start('telegram:1', 'x');
    await settle(hermes);
    expect(tries).toBe(3);
    expect(sent).toEqual(['🛠️ Hermes finished #1:\n\nDone.']);
    expect(waits.filter((ms) => ms >= 5000)).toEqual([5000, 15000]);
  });

  it('reports a failed run and an unreachable Hermes', async () => {
    const failed = makeHermes([{ status: 'failed', error: 'model error' }]);
    await failed.hermes.start('telegram:1', 'x');
    await settle(failed.hermes);
    expect(failed.sent[0].text).toBe('❌ Hermes task #1 failed: model error');
    expect(failed.done).toEqual([]);
    const down = makeHermes([], { startStatus: 401 });
    expect(await down.hermes.start('telegram:1', 'x')).toBe("🛠️ I couldn't reach Hermes: Hermes 401: nope");
  });

  it('/hermes go and cancel are only for the allowed user; strangers get no reply', async () => {
    const store = new Store(null);
    const cfg = testConfig();
    const asked: TurnRequest[] = [];
    // A model that prepares a Hermes task, then replies.
    const provider: Provider = {
      async run(req) {
        asked.push(req);
        await req.runTool('ask_hermes', { task: 'List running Docker containers' });
        return { text: "I've prepared that for Hermes." };
      },
    };
    const agent = new Agent(cfg, store, { gemini: provider }, null, () => NOW);
    const { hermes, calls } = makeHermes([{ status: 'completed', output: 'uptime-kuma' }]);
    agent.setHermes(hermes);
    const s = new Secretary(cfg, store, agent, new Briefings(cfg, store, agent), null, async () => '');
    expect(asked).toEqual([]);
    const reply = await s.handle({ platform: 'telegram', chatKey: 'telegram:1', userId: '1', text: 'what containers are running on my server?' });
    expect(asked[0].tools.some((t) => t.name === 'ask_hermes')).toBe(true);
    expect(reply?.text).toContain("I've prepared that for Hermes.\n\n🛠️ Task for Hermes (#1): List running Docker containers");
    expect(reply?.buttons?.at(-1)?.[0].command).toBe('/hermes go 1');
    expect(await s.handle({ platform: 'telegram', chatKey: 'telegram:9', userId: '9', text: '/hermes go 1' })).toBeNull();
    expect(calls).toEqual([]);
    const go = await runCommand('/hermes go 1', { chatKey: 'telegram:1', userId: '1', agent, store, cfg, briefings: new Briefings(cfg, store, agent), status: async () => '' });
    expect(go?.text).toMatch(/Sent to Hermes \(#1\): List running Docker containers/);
    await settle(hermes);
    expect(calls[0].path).toBe('/v1/runs');
  });

  it('/hermes lists waiting and running tasks with a Stop button', async () => {
    const statuses: unknown[] = [{ status: 'running' }];
    const { hermes, calls } = makeHermes(statuses);
    hermes.propose('telegram:1', 'prepared one');
    await hermes.start('telegram:1', 'long research');
    const r = await hermesCommand(hermes, 'telegram:1', '');
    expect(r.text).toContain('#1 (waiting for you to send): prepared one');
    expect(r.text).toContain('#2 (running): long research');
    expect(r.buttons).toEqual([[{ label: '⏹️ Stop #2', command: '/hermes stop 2' }]]);
    expect((await hermesCommand(hermes, 'telegram:1', 'stop 2')).text).toBe('⏹️ Stopping Hermes task #2.');
    expect(calls.some((c) => c.path === '/v1/runs/run_1/stop')).toBe(true);
    statuses[0] = { status: 'cancelled' };
    await settle(hermes);
    expect(hermes.active('telegram:1').map((j) => j.id)).toEqual([1]);
  });
});

describe('Hermes deep research mode', () => {
  it('recognises a request for deep research in English and Thai', () => {
    for (const s of ['deep research: EV prices in Thailand', 'Do a Deep-Research on solar panels', 'ค้นคว้าเชิงลึกเรื่องรถไฟฟ้า', 'ช่วยวิจัยแบบเชิงลึกเรื่องนี้', 'ดีพรีเสิร์ช เรื่องกล้อง']) expect(isDeepResearch(s), s).toBe(true);
    for (const s of ['research the best router', 'check disk space', 'ค้นหาข้อมูลร้านอาหาร', 'deep learning basics']) expect(isDeepResearch(s), s).toBe(false);
  });

  it('the AI can prepare a deep research task: marked under the reply, and Hermes is told to use the skill', async () => {
    const report = `# Report\n${'Finding with a source. '.repeat(1000)}`; // longer than a normal answer's 12,000 limit
    const { hermes, sent, calls } = makeHermes([{ status: 'running', session_id: 's1' }, { status: 'completed', output: report, session_id: 's9' }]);
    const r = await runTool('ask_hermes', { task: 'Research Thai EV subsidies; report in Thai', deep_research: true }, { chatKey: 'telegram:1', store: new Store(null), cfg: testConfig(), google: null, hermes });
    expect(r.content).toMatch(/Prepared deep research Hermes task #1/);
    const jobs = hermes.take('telegram:1');
    expect(withProposals({ text: 'Ready.' }, jobs).text).toContain('🔬 Deep research for Hermes (#1): Research Thai EV subsidies; report in Thai');
    expect(await hermes.start('telegram:1', 1)).toMatch(/^🔬 Deep research sent to Hermes \(#1\).*\n.*up to 24 hours/);
    await settle(hermes);
    const body = calls[0].body as { input: string; session_id?: string };
    expect(body.input).toMatch(/gemini-deep-research skill/);
    expect(body.input).toMatch(/already done .* send the saved copy .* don't start a new, paid job/);
    expect(body.session_id).toBeUndefined();
    expect(sent).toEqual([{ chatKey: 'telegram:1', text: `🔬 Deep research #1 is done:\n\n${report.trim()}`, buttons: undefined }]);
  });

  it("sends only the report, without the thinking notes Hermes's model can put before it", async () => {
    const output = '**Planning**\n\nI am checking the sources.\n\n🔬 Deep research report (20 min)\nThe findings.\n\nSources:\n1. https://example.com';
    const { hermes, sent, done } = makeHermes([{ status: 'completed', output }]);
    await hermes.start('telegram:1', 'deep research savings rates');
    await settle(hermes);
    const report = '🔬 Deep research report (20 min)\nThe findings.\n\nSources:\n1. https://example.com';
    expect(sent[0].text).toBe(`🔬 Deep research #1 is done:\n\n${report}`);
    expect(done[0].output).toBe(report);
    // A normal task's answer is passed on as it is.
    const normal = makeHermes([{ status: 'completed', output }]);
    await normal.hermes.start('telegram:1', 'check disk');
    await settle(normal.hermes);
    expect(normal.sent[0].text).toBe(`🛠️ Hermes finished #1:\n\n${output}`);
  });

  it('a task typed with "deep research" is deep research too, and never reuses a normal task\'s conversation', async () => {
    const { hermes, calls } = makeHermes([{ status: 'completed', output: 'ok', session_id: 's1' }]);
    await hermes.start('telegram:1', 'check disk');
    await settle(hermes);
    expect((await hermesCommand(hermes, 'telegram:1', 'deep research the history of Thai rice exports')).text).toMatch(/^🔬 Deep research sent/);
    await settle(hermes);
    const runs = calls.filter((c) => c.method === 'POST' && c.path === '/v1/runs').map((c) => c.body as { input: string; session_id?: string });
    expect(runs[1].input).toMatch(/gemini-deep-research/);
    expect(runs[1].session_id).toBeUndefined();
  });

  it('waits up to 24 hours for deep research (a normal task stops after one)', async () => {
    let now = NOW.getTime();
    const statuses = (calls: { method: string }[]) => {
      now += 30 * 60_000; // each check is half an hour later
      return calls.filter((c) => c.method === 'GET').length > 4 ? { status: 'completed', output: 'Report' } : { status: 'running' };
    };
    const { hermes, sent } = makeHermes(statuses, { now: () => now });
    await hermes.start('telegram:1', 'deep research topic A');
    await settle(hermes);
    expect(sent.map((s) => s.text)).toEqual(['🔬 Deep research #1 is done:\n\nReport']);

    let later = NOW.getTime();
    const forever = () => ((later += 3 * 3600_000), { status: 'running' });
    const slow = makeHermes(forever, { now: () => later });
    await slow.hermes.start('telegram:1', 'deep research topic B');
    await settle(slow.hermes);
    expect(slow.sent.map((s) => s.text)).toEqual(['⏹️ Hermes task #1 was still running after 24 hours, so I stopped it.']);
    expect(slow.calls.some((c) => c.path === '/v1/runs/run_1/stop')).toBe(true);
  });

  it('keeps waiting for running tasks after a restart, and forgets them once done', async () => {
    let saved: HermesRun[] = [];
    const store = { load: () => saved, save: (runs: HermesRun[]) => void (saved = runs) };
    const first = makeHermes([{ status: 'running' }], { saved: store });
    await first.hermes.start('telegram:1', 'deep research topic C');
    expect(saved).toEqual([{ id: 1, chatKey: 'telegram:1', task: 'deep research topic C', runId: 'run_1', deep: true, started: expect.any(Number) }]);

    // A new bot process: no memory of the task except what was saved.
    const second = makeHermes([{ status: 'running' }, { status: 'completed', output: 'The report' }], { saved: store });
    second.hermes.resume();
    await settle(second.hermes);
    expect(second.sent.map((s) => s.text)).toEqual(['🔬 Deep research #1 is done:\n\nThe report']);
    expect(saved).toEqual([]);
    // New tasks don't reuse the resumed task's number.
    expect(second.hermes.propose('telegram:1', 'next')!.id).toBe(2);
  });
});
