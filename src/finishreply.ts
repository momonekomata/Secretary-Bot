import type { Agent } from './agent';
import type { CommandReply } from './commands';
import { withProposals } from './hermes';
import { t } from './i18n';
import type { Store } from './store';
import { undoButtons, type withActions } from './undo';

/** The picture for `mood` when one is set and the moodPhotos setting says to send it now. */
function moodPicture(agent: Agent, store: Store, chatKey: string, mood: string) {
  const s = store.settings();
  const id = s.moodPictures?.[mood];
  const mode = s.moodPhotos ?? 'change';
  if (!id || mode === 'off') return null;
  if (mode === 'change' && agent.lastMood.get(chatKey) === mood) return null;
  const pic = agent.pictures?.galleryImage(id) ?? null;
  if (pic) agent.lastMood.set(chatKey, mood);
  return pic;
}

/** Adds what was gathered while a reply was written (see withActions): its pictures, mood picture and buttons. */
export function finishReply(agent: Agent, store: Store, chatKey: string, done: Awaited<ReturnType<typeof withActions<CommandReply | null>>>): CommandReply | null {
  const { deleted, calendar: cal, pictures: drawn, mood, hermes: proposed } = done;
  let reply = done.result;
  // Pictures the AI drew during this reply go out with it.
  store.notePictures(chatKey, drawn.flatMap((p) => (p.id ? [p.id] : [])));
  if (drawn.length) {
    const base = reply ?? { text: '' };
    reply = { ...base, pictures: [...(base.pictures ?? []), ...drawn], buttons: base.buttons ?? [[{ label: t('⭐ Use as my look', '⭐ ใช้เป็นลุคของฉัน'), command: '/draw look' }]] };
  } else if (reply && mood) {
    // The picture for the reply's mood, when one is set (and the setting says to send it now).
    const pic = moodPicture(agent, store, chatKey, mood);
    if (pic) reply = { ...reply, pictures: [...(reply.pictures ?? []), pic] };
  }
  // What the AI deleted can be undone for a day; a calendar event it wants to delete waits for a tap.
  if (deleted.length || cal.lines.length) {
    const base = reply ?? { text: '' };
    reply = { ...base, text: [base.text, ...cal.lines].filter(Boolean).join('\n\n'), buttons: [...(base.buttons ?? []), ...cal.buttons, ...undoButtons(deleted)] };
  }
  // Tasks the AI prepared for Hermes wait for the user's tap.
  return proposed.length ? withProposals(reply ?? { text: '' }, proposed) : reply;
}
