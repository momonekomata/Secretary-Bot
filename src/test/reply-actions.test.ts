import { describe, expect, it } from 'vitest';
import { Agent } from '../agent';
import { Briefings } from '../briefings';
import { Channels, Secretary, type IncomingMessage } from '../channel';
import type { CommandReply } from '../commands';
import { Hermes } from '../hermes';
import type { Provider } from '../llm/types';
import { PeerApi } from '../peer';
import { Pictures } from '../pictures';
import { collectActions } from '../replyactions';
import { Scheduler } from '../scheduler';
import { Store } from '../store';
import { NOW, testConfig } from './helpers';

const chat = 'telegram:1';
/** Made-up pictures only (a PNG header stands in for a photo). */
const PNG = Buffer.from('89504e470d0a1a0a', 'hex');

/** A bot whose AI draws, prepares a Hermes task and tags a mood in every reply, then waits for `gate`. */
function bot(gate: Promise<void> = Promise.resolve(), firstFails = false) {
  const store = new Store(null);
  const cfg = testConfig();
  const pics = new Pictures({ generate: null, listModels: async () => [], store, dataDir: '', priceUsd: 0, guard: () => undefined, onUsage: () => undefined });
  const hermes = new Hermes({ url: 'http://hermes.test:1', key: 'made-up' });
  let started = () => {};
  const working = new Promise<void>((r) => (started = r));
  let n = 0;
  const provider: Provider = {
    async run(req) {
      const me = ++n;
      pics.queue({ data: PNG, mimeType: 'image/png', caption: `drawing ${me}` });
      await req.runTool('ask_hermes', { task: `task ${me}` });
      started();
      if (me === 1) await gate;
      if (me === 1 && firstFails) throw new Error('AI down');
      return { text: `Reply ${me}. [mood: ${me === 1 ? 'happy' : 'shy'}]` };
    },
  };
  const agent = new Agent(cfg, store, { gemini: provider }, null, () => NOW);
  agent.setPictures(pics);
  agent.setHermes(hermes);
  const secretary = new Secretary(cfg, store, agent, new Briefings(cfg, store, agent, () => NOW), null, async () => '');
  const say = (text: string) => secretary.handle({ platform: 'telegram', chatKey: chat, userId: '1', text } as IncomingMessage);
  return { store, agent, pics, hermes, say, working };
}

const captions = (r: Awaited<ReturnType<ReturnType<typeof bot>['say']>>) => (r!.pictures ?? []).map((p) => (p as { caption?: string }).caption);

describe('what goes out with a reply', () => {
  it("stays with the reply that made it, whatever else happens in the chat meanwhile", async () => {
    let release = () => {};
    const { say, working } = bot(new Promise<void>((r) => (release = r)));
    const first = say('draw and research');
    const second = say('once more'); // waits its turn
    await working;
    const help = (await say('/help'))!;
    expect(captions(help)).toEqual([]);
    expect(help.text).not.toContain('Task for Hermes');
    release();
    const [a, b] = [(await first)!, (await second)!];
    expect(captions(a)).toEqual(['drawing 1']);
    expect(a.text).toContain('Task for Hermes (#1): task 1');
    expect(a.text).not.toContain('task 2');
    expect(captions(b)).toEqual(['drawing 2']);
    expect(b.text).toContain('Task for Hermes (#2): task 2');
    expect(b.text).not.toContain('task 1');
  });

  it("a mood picture goes with its own reply, not with a command answered meanwhile or after a scheduled message", async () => {
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const store = new Store(null);
    const cfg = testConfig();
    let started = () => {};
    const working = new Promise<void>((r) => (started = r));
    const provider: Provider = { run: async () => (started(), await gate, { text: 'Yay! [mood: happy]' }) };
    const agent = new Agent(cfg, store, { gemini: provider }, null, () => NOW);
    const pics = new Pictures({ generate: null, listModels: async () => [], store, dataDir: '', priceUsd: 0, guard: () => undefined, onUsage: () => undefined });
    agent.setPictures(pics);
    store.updateSettings({ moodPhotos: 'always', moodPictures: { happy: pics.addUpload({ mediaType: 'image/png', data: PNG.toString('base64') }, 'happy').id } });
    const secretary = new Secretary(cfg, store, agent, new Briefings(cfg, store, agent, () => NOW), null, async () => '');
    const say = (text: string) => secretary.handle({ platform: 'telegram', chatKey: chat, userId: '1', text } as IncomingMessage);
    const first = say('hi');
    await working;
    expect((await say('/help'))!.pictures).toBeUndefined();
    release();
    expect((await first)!.pictures).toHaveLength(1);
    // The daily quiz and the like write outside a chat message.
    await agent.reply({ chatKey: chat, text: 'quiz time', kind: 'quiz' });
    expect((await say('/help'))!.pictures).toBeUndefined();
  });

  it('the scheduled daily quiz goes out with its own pictures and buttons', async () => {
    const { store, agent, say } = bot();
    const cfg = { ...testConfig(), notifyChats: [chat] };
    store.setLessons(chat, [{ id: 1, topic: 'Made-up word', subject: 'Made-up', asked: '', summary: 'x', points: [], examples: [], taught: ['2026-01-01'], stage: 0, due: '2026-01-02', quizzes: [] }]);
    store.updateSettings({ quizTime: '12:00' });
    const sent: CommandReply[] = [];
    const channels = new Channels();
    channels.add({ prefix: 'telegram', send: async (_id, text) => void sent.push({ text }), sendReply: async (_id, r) => void sent.push(r) });
    const quiz = new Scheduler(cfg, store, channels, new Briefings(cfg, store, agent, () => NOW), () => undefined).jobs.find((j) => j.key === 'quiz')!;
    await quiz.run();
    expect(sent).toHaveLength(1);
    expect(captions(sent[0])).toEqual(['drawing 1']);
    expect(sent[0].buttons!.flat().map((b) => b.command)).toContain('/hermes go 1');
    expect(captions(await say('/help'))).toEqual([]);
  });

  it('a question from Hermes leaves nothing for the next message', async () => {
    const { agent, say } = bot();
    const api = new PeerApi({ key: 'k'.repeat(32), agent, chatKey: chat, send: async () => undefined, remember: () => undefined } as never);
    await (api as unknown as { ask(m: string, show: boolean): Promise<unknown> }).ask('hello', false);
    const help = (await say('/help'))!;
    expect(captions(help)).toEqual([]);
    expect(help.text).not.toContain('Task for Hermes');
  });

  it('a reply that fails leaves nothing for the next message', async () => {
    const { say } = bot(undefined, true);
    await expect(say('draw')).rejects.toThrow('AI down');
    const help = (await say('/help'))!;
    expect(captions(help)).toEqual([]);
    expect(help.text).not.toContain('Task for Hermes');
    expect(captions(await say('again'))).toEqual(['drawing 2']);
  });

  it('a reply has at most 3 Hermes tasks and 4 pictures, counted per reply', async () => {
    const { hermes, pics } = bot();
    const make = () =>
      collectActions(async () => {
        for (let i = 1; i <= 5; i++) pics.queue({ data: PNG, mimeType: 'image/png', caption: `p${i}` });
        return [1, 2, 3, 4].map((i) => hermes.propose(chat, `t${i}`) !== null);
      });
    for (const { result, actions } of await Promise.all([make(), make()])) {
      expect(result).toEqual([true, true, true, false]);
      expect(actions.hermes.map((j) => j.task)).toEqual(['t1', 't2', 't3']);
      expect(actions.pictures.map((p) => p.caption)).toEqual(['p2', 'p3', 'p4', 'p5']);
    }
  });
});
