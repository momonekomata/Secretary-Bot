import { describe, expect, it } from 'vitest';
import { Agent } from '../agent';
import { Briefings } from '../briefings';
import { Secretary, type IncomingMessage } from '../channel';
import { cleanMood, moodInstruction, splitMood } from '../moods';
import { Pictures } from '../pictures';
import { Store } from '../store';
import { runTool } from '../tools';
import { match, type Route } from '../webapp';
import { moreRoutes } from '../webapi-more';
import { echoProvider, NOW, testConfig } from './helpers';

/** Made-up pictures only (a PNG header stands in for a photo). */
const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
const photo = { mediaType: 'image/png' as const, data: PNG.toString('base64') };
const chat = 'telegram:1';

function pictures(store: Store) {
  return new Pictures({ generate: null, listModels: async () => [], store, dataDir: '', priceUsd: 0, guard: () => undefined, onUsage: () => undefined });
}

describe('mood tags', () => {
  it('are taken off the reply, keeping the mood', () => {
    expect(splitMood('Yay, done! 🎉\n[mood: happy]')).toEqual({ text: 'Yay, done! 🎉', mood: 'happy' });
    expect(splitMood('Hmm [MOOD:Thinking] let me see')).toEqual({ text: 'Hmm  let me see', mood: 'thinking' });
    expect(splitMood('No tag here')).toEqual({ text: 'No tag here', mood: null });
    expect(cleanMood('  Very Sulky! ')).toBe('very-sulky');
    expect(moodInstruction([])).toBe('');
    expect(moodInstruction(['happy', 'shy'])).toContain('[mood: happy]');
  });
});

describe('mood pictures in replies', () => {
  function bot(replyText: string) {
    const store = new Store(null);
    const cfg = testConfig();
    const echo = echoProvider(replyText);
    const agent = new Agent(cfg, store, { gemini: echo.provider }, null, () => NOW);
    const pics = pictures(store);
    agent.setPictures(pics);
    const happy = pics.addUpload(photo, 'happy');
    const shy = pics.addUpload(photo, 'shy');
    store.updateSettings({ moodPictures: { happy: happy.id, shy: shy.id } });
    const secretary = new Secretary(cfg, store, agent, new Briefings(cfg, store, agent, () => NOW), null, async () => '');
    const say = (text: string) => secretary.handle({ platform: 'telegram', chatKey: chat, userId: '1', text } as IncomingMessage);
    return { store, echo, say };
  }

  it('asks the AI for a tag only when moods have pictures, and keeps the tag out of the reply and history', async () => {
    const { store, echo, say } = bot('Of course! [mood: happy]');
    const r = (await say('can you help?'))!;
    expect(echo.requests[0].system).toContain('You have a picture for each of these moods: happy, shy.');
    expect(r.text).toBe('Of course!');
    expect(r.pictures).toEqual([expect.objectContaining({ mimeType: 'image/png' })]);
    expect(store.history(chat).at(-1)).toEqual({ role: 'assistant', text: 'Of course!', mood: 'happy' });
  });

  it('sends the picture when the mood changes (by default), always, or never', async () => {
    const { store, say } = bot('Sure! [mood: happy]');
    expect((await say('a'))!.pictures).toHaveLength(1);
    expect((await say('b'))!.pictures).toBeUndefined(); // same mood: no picture again
    store.updateSettings({ moodPhotos: 'always' });
    expect((await say('c'))!.pictures).toHaveLength(1);
    store.updateSettings({ moodPhotos: 'off' });
    expect((await say('d'))!.pictures).toBeUndefined();
    store.updateSettings({ moodPhotos: undefined, moodPictures: undefined });
    expect((await say('e'))!.pictures).toBeUndefined(); // no mood pictures at all
  });
});

describe('setting mood pictures', () => {
  it('from chat: a photo the user sends, the last picture, or none; deleting a picture frees its mood', async () => {
    const store = new Store(null);
    const pics = pictures(store);
    const tool = (input: unknown, turnImages?: (typeof photo)[]) => runTool('picture_mood_set', input, { chatKey: chat, store, cfg: testConfig(), google: null, now: () => NOW, pictures: pics, turnImages });
    expect((await tool({ mood: 'shy', source: 'user_photo' })).isError).toBe(true);
    expect((await tool({ mood: 'Shy', source: 'user_photo' }, [photo])).content).toMatch(/^The shy mood now has its picture/);
    const shyId = store.settings().moodPictures!.shy;
    pics.addUpload(photo, 'another');
    await tool({ mood: 'happy', source: 'last_picture' });
    expect(store.settings().moodPictures!.happy).toBe(pics.gallery()[0].id);
    await tool({ mood: 'happy', source: 'clear' });
    expect(Object.keys(store.settings().moodPictures!)).toEqual(['shy']);
    pics.removeFromGallery(shyId);
    expect(store.settings().moodPictures).toBeUndefined();
  });

  it('from the app: upload as her look or for a mood, pick a picture, and choose when Telegram sends them', async () => {
    const store = new Store(null);
    const pics = pictures(store);
    const routes = moreRoutes({
      cfg: { timezone: 'Asia/Bangkok', defaultModel: 'gemini-3.8-flash', defaultEffort: 'medium', schedule: {} as never, news: { defaultTopics: [] } as never, anthropicKey: '', geminiKey: '', botName: 'Runa' },
      store,
      botName: () => 'Runa',
      agent: { spentToday: () => 0, limits: () => ({}) as never },
      pictures: pics,
      now: () => NOW,
    });
    const call = async (method: Route['method'], path: string, body: Record<string, unknown> = {}) => {
      for (const r of routes) {
        const params = r.method === method ? match(r.path, path) : null;
        if (params) {
          try {
            return { status: 200, ...(await r.run({ user: { userId: '1', chatKey: chat }, params, body, query: new URLSearchParams() })) };
          } catch (e) {
            return { status: (e as { status: number }).status, json: null };
          }
        }
      }
      throw new Error('no route');
    };
    expect((await call('POST', '/pictures/upload', { image: { mediaType: 'text/html', data: 'PGI+' } })).status).toBe(400);
    const look = await call('POST', '/pictures/upload', { image: photo, setLook: true });
    expect(look.status).toBe(201);
    expect(pics.hasReference).toBe(true); // works without a Gemini key
    await call('POST', '/pictures/upload', { image: photo, mood: 'Sad' });
    expect(store.settings().moodPictures).toEqual({ sad: pics.gallery()[0].id });
    const id = (look.json as { item: { id: string } }).item.id;
    await call('PUT', '/moods/sulky', { pictureId: id });
    expect(store.settings().moodPictures!.sulky).toBe(id);
    expect((await call('PUT', '/moods/happy', { pictureId: 'nope' })).status).toBe(404);
    await call('PUT', '/moods/sad', { pictureId: null });
    expect(Object.keys(store.settings().moodPictures!)).toEqual(['sulky']);
    expect((await call('PUT', '/mood-photos', { mode: 'sometimes' })).status).toBe(400);
    await call('PUT', '/mood-photos', { mode: 'always' });
    const runa = (await call('GET', '/runa')).json as { moods: { mode: string; list: { name: string; pictureId: string | null }[] } };
    expect(runa.moods.mode).toBe('always');
    expect(runa.moods.list.find((m) => m.name === 'sulky')).toMatchObject({ pictureId: id });
    expect(runa.moods.list.find((m) => m.name === 'happy')).toMatchObject({ pictureId: null });
  });
});

describe('the app chat after switching screens', () => {
  it('keeps each reply\'s mood and drawn pictures with the conversation (the AI still gets just the text)', async () => {
    const store = new Store(null);
    const cfg = testConfig();
    const echo = echoProvider('Here you go! [mood: happy]');
    const agent = new Agent(cfg, store, { gemini: echo.provider }, null, () => NOW);
    const pics = pictures(store);
    agent.setPictures(pics);
    const happy = pics.addUpload(photo, 'happy');
    const drawn = pics.addUpload(photo, 'beach');
    store.updateSettings({ moodPictures: { happy: happy.id } });
    await agent.reply({ chatKey: chat, text: 'draw yourself' });
    store.notePictures(chat, [drawn.id]);
    expect(store.history(chat).at(-1)).toEqual({ role: 'assistant', text: 'Here you go!', mood: 'happy', pictures: [drawn.id] });

    const routes = moreRoutes({ cfg: { timezone: 'Asia/Bangkok', defaultModel: 'x', defaultEffort: 'medium', schedule: {} as never, news: { defaultTopics: [] } as never, anthropicKey: '', geminiKey: '', botName: 'Runa' }, store, botName: () => 'Runa', agent: { spentToday: () => 0, limits: () => ({}) as never }, pictures: pics });
    const history = routes.find((r) => r.path === '/chat/history')!;
    const turns = async () => ((await history.run({ user: { userId: '1', chatKey: chat }, params: {}, body: {}, query: new URLSearchParams() })).json as { turns: unknown[] }).turns;
    expect((await turns()).at(-1)).toEqual({ role: 'assistant', text: 'Here you go!', mood: { name: 'happy', pictureId: happy.id }, pictures: [drawn.id] });
    pics.removeFromGallery(drawn.id); // a deleted picture is left out
    expect((await turns()).at(-1)).toEqual({ role: 'assistant', text: 'Here you go!', mood: { name: 'happy', pictureId: happy.id }, pictures: [] });

    await agent.reply({ chatKey: chat, text: 'thanks' });
    expect(echo.requests.at(-1)!.history.at(-1)).toMatchObject({ role: 'assistant', text: 'Here you go!' });
  });
});
