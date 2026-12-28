import { AsyncLocalStorage } from 'node:async_hooks';
import type { HermesJob } from './hermes';
import type { Picture } from './pictures';
import type { Trashed } from './store';

/** What goes out with one reply besides its text, gathered while it is written. */
export interface ReplyActions {
  /** What the AI deleted (for the Undo buttons). */
  deleted: Trashed[];
  /** The codes of the calendar deletions it prepared. */
  codes: string[];
  /** Pictures it drew. */
  pictures: Picture[];
  /** Tasks it prepared for Hermes. */
  hermes: HermesJob[];
  /** The mood it tagged the reply with. */
  mood: string | null;
}

const storage = new AsyncLocalStorage<ReplyActions>();

/**
 * The reply being written, or undefined outside one. It follows that reply's own calls, so another message in the same
 * chat (a quick /help while the AI is still writing) can't take its pictures or buttons.
 */
export const currentReply = () => storage.getStore();

/** Runs `reply` and returns its result with what it gathered. */
export async function collectActions<T>(reply: () => Promise<T>): Promise<{ result: T; actions: ReplyActions }> {
  const actions: ReplyActions = { deleted: [], codes: [], pictures: [], hermes: [], mood: null };
  return { result: await storage.run(actions, reply), actions };
}
