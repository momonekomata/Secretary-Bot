import { pdfLocked, type DocumentInput } from './documents';
import { hasQpdf, learnedFormats, maskPassword, parseBirthDate, stillLocked, unlockPdf, type PdfSecrets } from './pdfunlock';
import type { Limit } from './agent';
import { CHARACTER_SECTIONS, editCharacter, findSection, type CharacterEdit } from './character';
import type { Config, Effort } from './config';
import { TTS_VOICES, findVoice } from './audio';
import { lang, t } from './i18n';
import { cleanMood, MOODS } from './moods';
import { MODELS } from './models';
import { findPersona, PERSONAS } from './personas';
import type { Pictures } from './pictures';
import type { LimitScope, Store } from './store';
import { localClock } from './time';
import { geocode } from './weather';
import { HttpError, type Route, type WebUser } from './webapp';
import type { ChatReply } from './webapi';
import { replyId, sharedReplies, type Replies } from './webreplies';

/**
 * The web app's Runa page (character, personality, voice, preferences, memories, pictures), Settings (model, limits,
 * costs, news, city, status, export, signed-in devices, Hermes tasks) and the chat history.
 */
export interface MoreDeps {
  cfg: Pick<Config, 'timezone' | 'defaultModel' | 'defaultEffort' | 'schedule' | 'news' | 'anthropicKey' | 'geminiKey' | 'botName'>;
  store: Store;
  botName: () => string;
  agent: { spentToday(provider?: 'gemini' | 'claude'): number; limits(): Record<LimitScope, Limit> };
  pictures?: Pictures | null;
  status?: () => Promise<string>;
  /** The real Google Cloud bill as text (when Gemini goes through Vertex AI). */
  bill?: () => Promise<string>;
  exportZip?: (chatKey: string) => { name: string; data: Buffer };
  sessions?: { list(user: WebUser): unknown[]; signOut(user: WebUser, id: string): void };
  /** A chat turn with photos (see ApiDeps.chat). */
  chat?: (chatKey: string, text: string, forAi?: string, images?: { mediaType: string; data: string }[], documents?: DocumentInput[]) => Promise<ChatReply>;
  /** Replies the app can collect by id if its request was lost (shared with the /chat route). */
  replies?: Replies;
  now?: () => Date;
}

const EFFORTS: Effort[] = ['low', 'medium', 'high'];
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

export function moreRoutes(deps: MoreDeps): Route[] {
  const { store } = deps;
  const now = deps.now ?? (() => new Date());
  const tz = deps.cfg.timezone;
  const pics = deps.pictures ?? null;

  const runa = (user: WebUser) => {
    const s = store.settings();
    return {
      botName: deps.botName(),
      personaKey: s.personaKey ?? null,
      persona: s.persona ?? '',
      personas: PERSONAS.map((p) => ({ key: p.key, label: p.label, description: p.description })),
      character: s.character ?? {},
      sections: CHARACTER_SECTIONS,
      pictures: { available: !!pics?.available, stored: !!pics, reference: !!pics?.hasReference, style: s.pictureStyle ?? '', gallery: pics?.gallery() ?? [] },
      moods: {
        mode: s.moodPhotos ?? 'change',
        list: [
          ...MOODS.map(([name, emoji, en, th]) => ({ name, emoji, label: t(en, th), pictureId: s.moodPictures?.[name] ?? null })),
          ...Object.entries(s.moodPictures ?? {})
            .filter(([name]) => !MOODS.some(([n]) => n === name))
            .map(([name, id]) => ({ name, emoji: '✨', label: name, pictureId: id })),
        ],
      },
      voice: { replies: s.voiceReplies ?? null, style: s.speakingStyle ?? '', voice: s.ttsVoice ?? 'Kore', th: s.ttsVoiceByLang?.th ?? null, ja: s.ttsVoiceByLang?.ja ?? null, voices: TTS_VOICES },
      preferences: s.preferences ?? [],
      memories: store.memories(user.chatKey).map((m) => ({ id: m.id, text: m.text, createdAt: m.createdAt })),
    };
  };

  // Only whether a birth date is saved and masked passwords ever leave the NAS, never the values.
  const pdfView = () => {
    const s = store.settings().pdfSecrets ?? {};
    return { available: hasQpdf(), birthDate: !!s.birthDate, passwords: (s.passwords ?? []).map((p) => ({ label: p.label, hint: maskPassword(p.value) })), learned: learnedFormats(s) };
  };

  const settingsView = (user: WebUser) => {
    const s = store.settings();
    const since = localClock(new Date(now().getTime() - 29 * 864e5), tz).day;
    const rows = store.usage().filter((u) => localClock(new Date(u.ts), tz).day >= since);
    const byDay = new Map<string, number>();
    const byKind = new Map<string, { cost: number; count: number }>();
    const route = { vertex: 0, key: 0 };
    for (const u of rows) {
      if (u.via) route[u.via] += u.cost;
      const d = localClock(new Date(u.ts), tz).day;
      byDay.set(d, (byDay.get(d) ?? 0) + u.cost);
      const k = byKind.get(u.kind) ?? { cost: 0, count: 0 };
      byKind.set(u.kind, { cost: k.cost + u.cost, count: k.count + 1 });
    }
    const days: { day: string; cost: number }[] = [];
    for (let i = 29; i >= 0; i--) {
      const d = localClock(new Date(now().getTime() - i * 864e5), tz).day;
      days.push({ day: d, cost: Math.round((byDay.get(d) ?? 0) * 10000) / 10000 });
    }
    const limits = deps.agent.limits();
    return {
      model: s.model ?? deps.cfg.defaultModel,
      effort: s.effort ?? deps.cfg.defaultEffort,
      models: MODELS.map((m) => ({ id: m.id, label: m.label, note: m.note, available: m.provider === 'claude' ? !!deps.cfg.anthropicKey : !!deps.cfg.geminiKey })),
      efforts: EFFORTS,
      limits: (['all', 'gemini', 'claude'] as LimitScope[]).map((scope) => ({ scope, ...limits[scope], spent: Math.round(deps.agent.spentToday(scope === 'all' ? undefined : scope) * 10000) / 10000 })),
      usage: { routes: route.vertex ? { vertex: Math.round(route.vertex * 10000) / 10000, key: Math.round(route.key * 10000) / 10000 } : null, bill: !!deps.bill, days, byKind: [...byKind].map(([kind, v]) => ({ kind, cost: Math.round(v.cost * 10000) / 10000, count: v.count })).sort((a, b) => b.cost - a.cost) },
      topics: s.newsTopics ?? deps.cfg.news.defaultTopics,
      city: s.city ? `${s.city.name}${s.city.country ? `, ${s.city.country}` : ''}` : null,
      quizTime: s.quizTime ?? null,
      // Only Telegram can post a copy silently; LINE sign-ins don't get the switch.
      appChatCopies: user.chatKey.startsWith('telegram:') ? s.appChatCopies !== false : null,
      schedule: deps.cfg.schedule,
      sessions: deps.sessions?.list(user) ?? [],
      hermes: store.hermesRuns().filter((r) => r.chatKey === user.chatKey).map((r) => ({ task: r.task, started: new Date(r.started).toISOString(), deep: !!r.deep })),
      export: !!deps.exportZip,
      pdf: pdfView(),
      lang: lang(),
    };
  };

  return [
    // --- Runa ---
    { method: 'GET', path: '/runa', run: ({ user }) => ({ json: runa(user) }) },
    {
      method: 'PUT',
      path: '/character',
      run: ({ body }) => {
        const section = body.section === 'all' ? null : findSection(String(body.section ?? ''));
        const action = String(body.action ?? '');
        if (!section && !(action === 'clear' && body.section === 'all')) throw new HttpError(400, 'Unknown section');
        const edit: CharacterEdit | null =
          action === 'add' || action === 'set'
            ? { action, section: section!, text: String(body.text ?? '') }
            : action === 'remove'
              ? { action, section: section!, number: Number(body.number) }
              : action === 'clear'
                ? { action, section: section ?? 'all' }
                : null;
        if (!edit) throw new HttpError(400, 'Unknown action');
        const r = editCharacter(store.settings().character ?? {}, edit);
        if ('error' in r) throw new HttpError(400, r.error);
        store.updateSettings({ character: r.character });
        return { json: { character: r.character } };
      },
    },
    {
      method: 'PUT',
      path: '/persona',
      run: ({ body }) => {
        if (body.reset === true) store.updateSettings({ personaKey: undefined, persona: undefined, ttsVoice: undefined, speakingStyle: undefined });
        else if (typeof body.key === 'string' && findPersona(body.key)) {
          const p = findPersona(body.key)!;
          store.updateSettings({ personaKey: p.key, persona: p.description, ttsVoice: p.voice, speakingStyle: p.speakingStyle });
        } else if (typeof body.custom === 'string' && body.custom.trim().length >= 10) {
          store.updateSettings({ personaKey: 'custom', persona: body.custom.trim().slice(0, 1000), speakingStyle: undefined });
        } else throw new HttpError(400, 'Pick a personality or describe one (10+ characters)');
        return { json: { personaKey: store.settings().personaKey ?? null, persona: store.settings().persona ?? '' } };
      },
    },
    {
      method: 'PUT',
      path: '/name',
      run: ({ body }) => {
        const name = String(body.name ?? '').trim().slice(0, 40);
        if (!name) throw new HttpError(400, 'Empty name');
        store.updateSettings({ botName: name });
        return { json: { botName: name } };
      },
    },
    {
      method: 'PUT',
      path: '/voice',
      run: ({ body }) => {
        const patch: Parameters<Store['updateSettings']>[0] = {};
        if (body.replies !== undefined) {
          if (!['off', 'voice-notes', 'always'].includes(String(body.replies))) throw new HttpError(400, 'Unknown mode');
          patch.voiceReplies = body.replies as 'off' | 'voice-notes' | 'always';
        }
        if (body.style !== undefined) patch.speakingStyle = String(body.style).trim().slice(0, 300) || undefined;
        if (body.voice !== undefined) {
          const v = findVoice(String(body.voice));
          if (!v) throw new HttpError(400, 'Unknown voice');
          patch.ttsVoice = v;
        }
        if (body.th !== undefined || body.ja !== undefined) {
          const cur = { ...(store.settings().ttsVoiceByLang ?? {}) };
          for (const k of ['th', 'ja'] as const) {
            if (body[k] === undefined) continue;
            if (body[k] === null || body[k] === '') delete cur[k];
            else {
              const v = findVoice(String(body[k]));
              if (!v) throw new HttpError(400, 'Unknown voice');
              cur[k] = v;
            }
          }
          patch.ttsVoiceByLang = Object.keys(cur).length ? cur : undefined;
        }
        store.updateSettings(patch);
        return { json: runa({ userId: '', chatKey: '' }).voice };
      },
    },
    {
      method: 'POST',
      path: '/preferences',
      run: ({ body }) => {
        const text = String(body.text ?? '').trim().slice(0, 200);
        if (!text) throw new HttpError(400, 'Empty preference');
        const prefs = store.settings().preferences ?? [];
        if (!prefs.some((p) => p.toLowerCase() === text.toLowerCase())) store.updateSettings({ preferences: [...prefs, text].slice(-20) });
        return { status: 201, json: { preferences: store.settings().preferences ?? [] } };
      },
    },
    {
      method: 'DELETE',
      path: '/preferences/:n',
      run: ({ params }) => {
        const prefs = store.settings().preferences ?? [];
        const i = Number(params.n);
        if (!(i >= 0 && i < prefs.length)) throw new HttpError(404, 'No such preference');
        store.updateSettings({ preferences: prefs.filter((_, j) => j !== i) });
        return { json: { preferences: store.settings().preferences ?? [] } };
      },
    },
    {
      method: 'DELETE',
      path: '/memories/:id',
      run: ({ user, params }) => {
        if (!store.removeMemory(user.chatKey, Number(params.id))) throw new HttpError(404, 'No such memory');
        return { json: { ok: true } };
      },
    },
    // --- pictures ---
    {
      method: 'GET',
      path: '/pictures/:id',
      run: ({ params }) => {
        const p = pics?.galleryImage(params.id);
        if (!p) throw new HttpError(404, 'No such picture');
        return { file: { data: p.data, type: p.mimeType } };
      },
    },
    {
      method: 'POST',
      path: '/pictures',
      run: async ({ body }) => {
        if (!pics?.available) throw new HttpError(503, 'Pictures need a Gemini key');
        const scene = String(body.scene ?? '').trim().slice(0, 500);
        if (!scene) throw new HttpError(400, 'Describe the scene');
        try {
          const p = await pics.draw(scene, { botName: deps.botName(), character: store.settings().character, style: store.settings().pictureStyle });
          return { status: 201, json: { item: pics.gallery()[0], caption: p.caption } };
        } catch (e) {
          throw new HttpError(422, (e as Error).message);
        }
      },
    },
    {
      method: 'POST',
      path: '/pictures/:id/reference',
      run: ({ params }) => {
        if (!pics?.setReferenceFromGallery(params.id)) throw new HttpError(404, 'No such picture');
        return { json: { ok: true } };
      },
    },
    {
      method: 'DELETE',
      path: '/pictures/:id',
      run: ({ params }) => {
        if (!pics?.removeFromGallery(params.id)) throw new HttpError(404, 'No such picture');
        return { json: { ok: true } };
      },
    },
    {
      method: 'POST',
      path: '/pictures/upload',
      run: ({ body }) => {
        if (!pics) throw new HttpError(503, 'Pictures are not available');
        const img = body.image as { mediaType?: unknown; data?: unknown } | undefined;
        if (!img || !IMAGE_TYPES.includes(String(img.mediaType)) || typeof img.data !== 'string' || !/^[A-Za-z0-9+/=]+$/.test(img.data)) throw new HttpError(400, 'Not an image');
        const image = { mediaType: String(img.mediaType) as 'image/jpeg', data: img.data };
        const mood = body.mood ? cleanMood(String(body.mood)) : '';
        const item = pics.addUpload(image, mood ? `${mood} mood` : body.setLook === true ? 'profile picture' : 'uploaded photo');
        if (body.setLook === true) pics.setReferenceFromGallery(item.id);
        if (mood) store.updateSettings({ moodPictures: { ...(store.settings().moodPictures ?? {}), [mood]: item.id } });
        return { status: 201, json: { item } };
      },
    },
    {
      method: 'PUT',
      path: '/moods/:mood',
      run: ({ params, body }) => {
        const mood = cleanMood(params.mood);
        if (!mood) throw new HttpError(400, 'Name the mood');
        const moods = { ...(store.settings().moodPictures ?? {}) };
        if (body.pictureId === null) delete moods[mood];
        else {
          const id = String(body.pictureId ?? '');
          if (!pics?.galleryImage(id)) throw new HttpError(404, 'No such picture');
          moods[mood] = id;
        }
        store.updateSettings({ moodPictures: Object.keys(moods).length ? moods : undefined });
        return { json: { moods } };
      },
    },
    {
      method: 'PUT',
      path: '/mood-photos',
      run: ({ body }) => {
        if (!['off', 'change', 'always'].includes(String(body.mode))) throw new HttpError(400, 'off, change or always');
        store.updateSettings({ moodPhotos: body.mode as 'off' | 'change' | 'always' });
        return { json: { mode: body.mode } };
      },
    },
    {
      method: 'PUT',
      path: '/app-chat-copies',
      run: ({ body }) => {
        if (typeof body.on !== 'boolean') throw new HttpError(400, 'on: true or false');
        store.updateSettings({ appChatCopies: body.on ? undefined : false });
        return { json: { on: body.on } };
      },
    },
    {
      // PDF passwords: birthDate (YYYY-MM-DD, or null to forget), add { label, value }, or remove (a label).
      method: 'PUT',
      path: '/pdf-secrets',
      run: ({ body }) => {
        const s: PdfSecrets = { ...(store.settings().pdfSecrets ?? {}) };
        const dropFormats = (test: (id: string) => boolean) => (s.formats = Object.fromEntries(Object.entries(s.formats ?? {}).filter(([, id]) => !test(id))));
        if (body.birthDate !== undefined) {
          if (body.birthDate === null || body.birthDate === '') delete s.birthDate;
          else {
            const d = parseBirthDate(String(body.birthDate));
            if (!d) throw new HttpError(400, t('Give the date as YYYY-MM-DD', 'ใส่วันที่แบบ YYYY-MM-DD'));
            s.birthDate = d;
          }
          dropFormats((id) => id.startsWith('birth:'));
        }
        const add = body.add as { label?: unknown; value?: unknown } | undefined;
        if (add) {
          const value = String(add.value ?? '').trim().slice(0, 100);
          const label = String(add.label ?? '').trim().slice(0, 40) || t(`password ${(s.passwords?.length ?? 0) + 1}`, `รหัส ${(s.passwords?.length ?? 0) + 1}`);
          if (!value) throw new HttpError(400, t('Type the password', 'พิมพ์รหัสผ่าน'));
          s.passwords = [...(s.passwords ?? []).filter((p) => p.label.toLowerCase() !== label.toLowerCase()), { label, value }].slice(-20);
        }
        if (typeof body.remove === 'string') {
          const label = body.remove.toLowerCase();
          s.passwords = (s.passwords ?? []).filter((p) => p.label.toLowerCase() !== label);
          dropFormats((id) => id.toLowerCase() === `saved:${label}`);
        }
        store.updateSettings({ pdfSecrets: s });
        return { json: pdfView() };
      },
    },
    {
      method: 'PUT',
      path: '/picture-style',
      run: ({ body }) => {
        store.updateSettings({ pictureStyle: String(body.style ?? '').trim().slice(0, 300) || undefined });
        return { json: { style: store.settings().pictureStyle ?? '' } };
      },
    },
    // --- settings ---
    { method: 'GET', path: '/settings', run: ({ user }) => ({ json: settingsView(user) }) },
    {
      method: 'PUT',
      path: '/model',
      run: ({ body }) => {
        const m = MODELS.find((x) => x.id === body.model);
        if (!m) throw new HttpError(400, 'Unknown model');
        if (m.provider === 'claude' && !deps.cfg.anthropicKey) throw new HttpError(400, 'Claude needs ANTHROPIC_API_KEY');
        store.updateSettings({ model: m.id });
        return { json: { model: m.id } };
      },
    },
    {
      method: 'PUT',
      path: '/effort',
      run: ({ body }) => {
        if (!EFFORTS.includes(body.effort as Effort)) throw new HttpError(400, 'Unknown effort');
        store.updateSettings({ effort: body.effort as Effort });
        return { json: { effort: body.effort } };
      },
    },
    {
      method: 'PUT',
      path: '/limits/:scope',
      run: ({ params, body }) => {
        const scope = params.scope as LimitScope;
        if (!['all', 'gemini', 'claude'].includes(scope)) throw new HttpError(400, 'Unknown scope');
        const limits = { ...(store.settings().limits ?? {}) };
        // A number sets it, null turns it off, "env" goes back to the .env value.
        const val = (v: unknown): number | null | undefined => {
          if (v === 'env') return undefined;
          if (v === null) return null;
          const n = Number(v);
          if (!Number.isFinite(n) || n < 0 || n > 1000) throw new HttpError(400, 'Use a dollar amount, null (off) or "env"');
          return Math.round(n * 100) / 100;
        };
        const next = { ...(limits[scope] ?? {}) };
        for (const k of ['warnUsd', 'capUsd'] as const) {
          if (!(k in body)) continue;
          const v = val(body[k]);
          if (v === undefined) delete next[k];
          else next[k] = v;
        }
        if (Object.keys(next).length) limits[scope] = next;
        else delete limits[scope];
        store.updateSettings({ limits: Object.keys(limits).length ? limits : undefined });
        return { json: { limit: deps.agent.limits()[scope] } };
      },
    },
    {
      method: 'POST',
      path: '/topics',
      run: ({ body }) => {
        const topic = String(body.topic ?? '').trim().slice(0, 80);
        if (!topic) throw new HttpError(400, 'Empty topic');
        const cur = store.settings().newsTopics ?? deps.cfg.news.defaultTopics;
        if (!cur.some((x) => x.toLowerCase() === topic.toLowerCase())) store.updateSettings({ newsTopics: [...cur, topic].slice(0, 15) });
        return { status: 201, json: { topics: store.settings().newsTopics ?? cur } };
      },
    },
    {
      method: 'DELETE',
      path: '/topics/:n',
      run: ({ params }) => {
        const cur = store.settings().newsTopics ?? deps.cfg.news.defaultTopics;
        const i = Number(params.n);
        if (!(i >= 0 && i < cur.length)) throw new HttpError(404, 'No such topic');
        store.updateSettings({ newsTopics: cur.filter((_, j) => j !== i) });
        return { json: { topics: store.settings().newsTopics } };
      },
    },
    {
      method: 'PUT',
      path: '/city',
      run: async ({ body }) => {
        const name = String(body.name ?? '').trim().slice(0, 80);
        if (!name) throw new HttpError(400, 'Empty city');
        const city = await geocode(name).catch(() => null);
        if (!city) throw new HttpError(404, `Couldn't find "${name}"`);
        store.updateSettings({ city });
        return { json: { city: `${city.name}${city.country ? `, ${city.country}` : ''}` } };
      },
    },
    {
      method: 'GET',
      path: '/bill',
      run: async () => {
        if (!deps.bill) throw new HttpError(404, t('Gemini is not going through Vertex AI, so there is no Google Cloud bill.', 'Gemini ไม่ได้ใช้ผ่าน Vertex AI เลยไม่มีบิล Google Cloud'));
        return { json: { text: await deps.bill() } };
      },
    },
    {
      method: 'GET',
      path: '/status',
      run: async () => {
        if (!deps.status) throw new HttpError(503, 'Not available');
        return { json: { text: await deps.status() } };
      },
    },
    {
      method: 'GET',
      path: '/export',
      run: ({ user }) => {
        if (!deps.exportZip) throw new HttpError(503, 'Not available');
        const z = deps.exportZip(user.chatKey);
        return { file: { data: z.data, type: 'application/zip' } };
      },
    },
    {
      method: 'DELETE',
      path: '/sessions/:id',
      run: ({ user, params }) => {
        deps.sessions?.signOut(user, params.id);
        return { json: { ok: true } };
      },
    },
    // --- chat ---
    {
      method: 'GET',
      path: '/chat/history',
      run: ({ user }) => {
        // Each reply with its mood's current picture and the pictures drawn with it, so the chat looks as it did.
        const moods = store.settings().moodPictures ?? {};
        const gallery = new Set((pics?.gallery() ?? []).map((g) => g.id));
        return {
          json: {
            turns: store
              .history(user.chatKey)
              .slice(-60)
              .map((h) => ({
                role: h.role,
                text: h.text,
                ...(h.mood && moods[h.mood] ? { mood: { name: h.mood, pictureId: moods[h.mood] } } : {}),
                ...(h.pictures?.length ? { pictures: h.pictures.filter((id) => gallery.has(id)) } : {}),
              })),
          },
        };
      },
    },
    {
      method: 'POST',
      path: '/chat/photo',
      run: async ({ user, body }) => {
        if (!deps.chat) throw new HttpError(503, 'Chat is not available');
        const raw = Array.isArray(body.images) ? (body.images as { mediaType?: unknown; data?: unknown }[]) : [];
        const images = raw
          .slice(0, 4)
          .filter((i) => IMAGE_TYPES.includes(String(i.mediaType)) && typeof i.data === 'string' && /^[A-Za-z0-9+/=]+$/.test(i.data))
          .map((i) => ({ mediaType: String(i.mediaType), data: String(i.data) }));
        // PDFs too (a card statement, a bill), read by the AI like a file sent in Telegram.
        const documents: DocumentInput[] = [];
        for (const d of (Array.isArray(body.documents) ? (body.documents as { name?: unknown; data?: unknown }[]) : []).slice(0, 2)) {
          if (typeof d.data !== 'string' || !/^[A-Za-z0-9+/=]+$/.test(d.data)) continue;
          const name = String(d.name ?? 'document.pdf').replace(/[^\p{L}\p{N} ._()-]/gu, '').slice(0, 100) || 'document.pdf';
          const buf = Buffer.from(d.data, 'base64');
          if (buf.subarray(0, 5).toString('latin1') !== '%PDF-') throw new HttpError(400, 'Only PDF files');
          let data = d.data;
          if (pdfLocked(buf)) {
            // Opened on the NAS with the saved birth date or passwords; the AI never sees them.
            const u = hasQpdf() ? await unlockPdf(store, name, buf) : null;
            if (!u) throw new HttpError(400, stillLocked(name, 'app'));
            data = u.data.toString('base64');
          }
          documents.push({ name, mediaType: 'application/pdf', data });
        }
        if (!images.length && !documents.length) throw new HttpError(400, 'No photo');
        const chat = deps.chat;
        return {
          json: await (deps.replies ?? sharedReplies).keep(user.chatKey, replyId(body.id), () =>
            documents.length ? chat(user.chatKey, String(body.text ?? '').slice(0, 4000), undefined, images, documents) : chat(user.chatKey, String(body.text ?? '').slice(0, 4000), undefined, images),
          ),
        };
      },
    },
  ];
}
