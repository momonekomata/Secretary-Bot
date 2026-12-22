import { describe, expect, it } from 'vitest';
import { Agent } from '../agent';
import { Briefings } from '../briefings';
import { runCommand } from '../commands';
import { Store } from '../store';
import { runTool } from '../tools';
import { cleanPresets, DEFAULT_PRESETS, drinkWater, parseAmount, waterSummary } from '../water';
import { match, type Route } from '../webapp';
import { apiRoutes } from '../webapi';
import { echoProvider, NOW, testConfig } from './helpers';

/** NOW is 2026-11-07 17:00 in Bangkok. */
const chat = 'telegram:1';

describe('water amounts', () => {
  it('reads millilitres, litres and the user\'s named sizes', () => {
    const p = DEFAULT_PRESETS;
    expect(parseAmount('250', p)).toEqual({ ml: 250 });
    expect(parseAmount('330 ml', p)).toEqual({ ml: 330 });
    expect(parseAmount('1.5 l', p)).toEqual({ ml: 1500 });
    expect(parseAmount('a bottle', p)).toEqual({ ml: 600, label: 'bottle' });
    expect(parseAmount('2 glasses', p)).toEqual({ ml: 500, label: 'glass' });
    expect(parseAmount('half a big bottle', p)).toEqual({ ml: 750, label: 'big bottle' });
    expect(parseAmount('big bottle', p)).toEqual({ ml: 1500, label: 'big bottle' });
    expect(parseAmount('a bucket', p)).toBeNull();
    expect(cleanPresets([{ label: 'tumbler', ml: 500, icon: '🥤' }])).toEqual([{ label: 'tumbler', ml: 500, icon: '🥤' }]);
    expect(cleanPresets([{ label: '', ml: 500 }])).toBeNull();
    expect(cleanPresets([{ label: 'x', ml: 9000 }])).toBeNull();
    expect(waterSummary([{ id: 1, ts: '', day: '', ml: 1100 }], 2000)).toBe('💧 1.1 L of 2 L today (55%), 1 drink(s). 900 ml to go.');
  });
});

describe('logging water', () => {
  it('the AI logs drinks with the user\'s sizes, sees the total, and can remove one', async () => {
    const store = new Store(null);
    const tool = (name: string, input: unknown) => runTool(name, input, { chatKey: chat, store, cfg: testConfig(), google: null, now: () => NOW });
    expect((await tool('water_log', { amount: 'a bottle' })).content).toBe('Logged 600 ml. 💧 600 ml of 2 L today (30%), 1 drink(s). 1.4 L to go.');
    expect((await tool('water_log', { amount: 'a bucket' })).isError).toBe(true);
    expect((await tool('water_log', { amount: '9000 ml' })).isError).toBe(true);
    const id = store.water(chat)[0].id;
    expect((await tool('water_status', {})).content).toContain(`#${id} 17:00 600 ml`);
    expect((await tool('water_remove', { id })).content).toMatch(new RegExp(`^Removed drink #${id}\\. \\(It can be brought back`));
    expect(store.water(chat)).toEqual([]);
  });

  it('/water logs with buttons, undoes, and sets the goal', async () => {
    const store = new Store(null);
    const cfg = testConfig();
    const agent = new Agent(cfg, store, { gemini: echoProvider().provider }, null, () => NOW);
    const ctx = { chatKey: chat, userId: '1', agent, store, cfg, briefings: new Briefings(cfg, store, agent, () => NOW), status: async () => '', now: () => NOW };
    const shown = (await runCommand('/water', ctx))!;
    expect(shown.text).toMatch(/^💧 0 ml of 2 L today/);
    expect(shown.buttons![0]).toEqual([
      { label: '🥛 glass 250 ml', command: '/water glass' },
      { label: '🧴 bottle 600 ml', command: '/water bottle' },
    ]);
    expect((await runCommand('/water glass', ctx))!.text).toMatch(/^✅ \+250 ml\n💧 250 ml/);
    expect((await runCommand('/water 2 glasses', ctx))!.text).toMatch(/💧 750 ml/);
    expect((await runCommand('/water undo', ctx))!.text).toMatch(/^↩️ Removed 500 ml\.\n💧 250 ml/);
    expect((await runCommand('/water goal 2.5 l', ctx))!.text).toMatch(/^🎯 Daily goal: 2.5 L\.\n💧 250 ml of 2.5 L/);
    expect((await runCommand('/water goal 99', ctx))!.text).toMatch(/between 500 ml and 6 L/);
  });

  it('the app adds drinks, edits the sizes and goal, and shows 14 days', async () => {
    const store = new Store(null);
    const routes = apiRoutes({ cfg: { timezone: 'Asia/Bangkok', wanikaniToken: '', weather: { defaultCity: 'Bangkok', aqiAlert: null } }, store, botName: () => 'Runa', now: () => NOW, fetchWeather: async () => null, fetchWaniKani: async () => null, fetchEvents: async () => null });
    const call = async (method: Route['method'], path: string, body: Record<string, unknown> = {}, q = '') => {
      for (const r of routes) {
        const params = r.method === method ? match(r.path, path) : null;
        if (params) {
          try {
            return { status: 200, ...(await r.run({ user: { userId: '1', chatKey: chat }, params, body, query: new URLSearchParams(q) })) };
          } catch (e) {
            return { status: (e as { status: number }).status, json: null };
          }
        }
      }
      throw new Error('no route');
    };
    store.addWater(chat, { ts: '2026-11-06T05:00:00Z', day: '2026-11-06', ml: 1800 });
    const added = await call('POST', '/water', { ml: 600, label: 'bottle' });
    expect(added.json).toMatchObject({ ml: 600, goal: 2000 });
    expect((await call('POST', '/water', { ml: 0 })).status).toBe(400);
    const w = (await call('GET', '/water')).json as { days: { day: string; ml: number }[]; drinks: unknown[] };
    expect(w.days).toHaveLength(14);
    expect(w.days.slice(-2)).toEqual([{ day: '2026-11-06', ml: 1800 }, { day: '2026-11-07', ml: 600 }]);
    expect(w.drinks).toEqual([expect.objectContaining({ ml: 600, label: 'bottle' })]);
    await call('PUT', '/water/settings', { goalMl: 2500, presets: [{ label: 'tumbler', ml: 500 }] });
    expect(store.settings()).toMatchObject({ waterGoalMl: 2500, waterPresets: [{ label: 'tumbler', ml: 500 }] });
    expect((await call('PUT', '/water/settings', { presets: [{ label: '', ml: 5 }] })).status).toBe(400);
    expect(((await call('GET', '/today')).json as { water: unknown }).water).toEqual({ ml: 600, goal: 2500, presets: [{ label: 'tumbler', ml: 500 }] });
  });
});

describe('drinks logged with their calories', () => {
  it('also log their water, tied to the food entry (removing the drink removes both)', async () => {
    const store = new Store(null);
    const tool = (name: string, input: unknown) => runTool(name, input, { chatKey: chat, store, cfg: testConfig(), google: null, now: () => NOW });
    const r = await tool('food_log_add', {
      meal: 'snack',
      eaten_at: '',
      items: [
        { name: 'Iced yuzu americano, venti', portion: '20 oz', kcal: 150, protein_g: 0, carbs_g: 38, fat_g: 0, food_db_id: 0, water_ml: 591 },
        { name: 'Butter croissant', portion: '1 piece', kcal: 270, protein_g: 5, carbs_g: 30, fat_g: 14, food_db_id: 0, water_ml: 0 },
      ],
    });
    expect(r.content).toMatch(/Iced yuzu americano, venti 150 kcal \(\+591 ml water\), #\d+ Butter croissant 270 kcal\./);
    expect(r.content).toContain('Water: 💧 591 ml of 2 L today');
    const [drink] = store.water(chat, '2026-11-07');
    const food = store.food(chat, '2026-11-07');
    expect(drink).toMatchObject({ ml: 591, label: 'Iced yuzu americano, venti', foodId: food[0].id });
    expect(store.water(chat)).toHaveLength(1); // the croissant has no water
    await tool('food_log_remove', { id: food[1].id });
    expect(store.water(chat)).toHaveLength(1);
    expect((await tool('food_log_remove', { id: food[0].id })).content).toMatch(/^Removed Iced yuzu americano, venti \(150 kcal, and its 591 ml of water\)\. \(It can be/);
    expect(store.water(chat)).toEqual([]);
    // Alcohol: what's left after the extra urine it causes, never below 0.
    await tool('food_log_add', { meal: 'dinner', eaten_at: '', items: [{ name: 'Beer', kcal: 140, water_ml: 330, alcohol_pct: 5 }, { name: 'Red wine', kcal: 125, water_ml: 150, alcohol_pct: 12 }] });
    expect(store.water(chat).map((w) => [w.label, w.ml])).toEqual([['Beer', 183]]);
    expect(drinkWater(45, 40)).toBe(0);
    expect(drinkWater(500, 0)).toBe(500);
    await tool('water_remove', { id: store.water(chat)[0].id });
    // A huge guess is capped like any drink.
    await tool('food_log_add', { meal: 'snack', eaten_at: '', items: [{ name: 'Bubble tea', kcal: 300, water_ml: 9000 }] });
    expect(store.water(chat)[0].ml).toBe(3000);
  });
});
