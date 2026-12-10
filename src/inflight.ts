/**
 * Work that is still running (replies being written, scheduled jobs, web app requests), so that a stop
 * (Watchtower updating the container, a NAS restart) can let it finish instead of cutting it off.
 */
export interface Pending {
  label: string;
  started: number;
  /** Called when the stop can't wait any longer, e.g. to tell the user to send the message again. */
  abandon?: () => Promise<unknown>;
}

export class InFlight {
  private items = new Map<number, Pending>();
  private nextId = 0;
  private waiters: (() => void)[] = [];

  /** Follows `work` until it settles; returns it unchanged. */
  track<T>(label: string, work: Promise<T>, abandon?: () => Promise<unknown>): Promise<T> {
    const id = this.nextId++;
    this.items.set(id, { label, started: Date.now(), abandon });
    const done = () => {
      this.items.delete(id);
      if (!this.items.size) for (const w of this.waiters.splice(0)) w();
    };
    work.then(done, done);
    return work;
  }

  get size(): number {
    return this.items.size;
  }

  labels(): string[] {
    return [...this.items.values()].map((p) => p.label);
  }

  /** Waits until nothing is running, or `ms` has passed. True when everything finished. */
  async drain(ms: number): Promise<boolean> {
    if (!this.items.size) return true;
    let timer: NodeJS.Timeout | undefined;
    const finished = await Promise.race([
      new Promise<boolean>((r) => this.waiters.push(() => r(true))),
      new Promise<boolean>((r) => (timer = setTimeout(() => r(false), ms))),
    ]);
    clearTimeout(timer);
    return finished;
  }

  /** Runs the abandon callbacks of whatever is still running, giving them at most `ms` together. */
  async abandonAll(ms = 5000): Promise<void> {
    const calls = [...this.items.values()].flatMap((p) => (p.abandon ? [p.abandon().catch(() => undefined)] : []));
    if (!calls.length) return;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([Promise.all(calls), new Promise((r) => (timer = setTimeout(r, ms)))]);
    clearTimeout(timer);
  }
}

/** The one tracker the whole bot shares. */
export const inflight = new InFlight();
