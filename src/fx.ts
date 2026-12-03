// Exchange rates for charges in another currency: a card or bank account is charged in baht, so a "$4.50" purchase is
// logged as its baht amount at the day's reference rate (the original amount kept beside it). The bank's own rate and
// fees differ a little; the statement's real amount replaces the estimate later.

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

/** Two free, keyless sources, tried in order: the ECB's rates (Frankfurter), then open.er-api.com. */
const SOURCES: { url: (cur: string) => string; rate: (json: unknown) => unknown }[] = [
  { url: (c) => `https://api.frankfurter.dev/v1/latest?from=${c}&to=THB`, rate: (j) => (j as { rates?: { THB?: unknown } })?.rates?.THB },
  { url: (c) => `https://open.er-api.com/v6/latest/${c}`, rate: (j) => ((j as { result?: string })?.result === 'success' ? (j as { rates?: { THB?: unknown } }).rates?.THB : undefined) },
];

export class Fx {
  private readonly cache = new Map<string, { day: string; rate: number }>();

  constructor(
    private readonly fetchFn: FetchFn = (url, init) => fetch(url, init),
    private readonly today: () => string = () => new Date().toISOString().slice(0, 10),
  ) {}

  /** Baht per unit of `currency` (a 3-letter code), or null when no source answered. Cached for the day. */
  async rate(currency: string): Promise<number | null> {
    const cur = currency.trim().toUpperCase();
    if (cur === 'THB') return 1;
    if (!/^[A-Z]{3}$/.test(cur)) return null;
    const day = this.today();
    const hit = this.cache.get(cur);
    if (hit?.day === day) return hit.rate;
    for (const s of SOURCES) {
      try {
        const res = await this.fetchFn(s.url(cur), { signal: AbortSignal.timeout(5000) });
        if (!res.ok) continue;
        const rate = Number(s.rate(await res.json()));
        if (Number.isFinite(rate) && rate > 0) {
          this.cache.set(cur, { day, rate });
          return rate;
        }
      } catch {
        // Try the next source.
      }
    }
    return null;
  }
}

/** The bot's one exchange-rate cache. */
export const fx = new Fx();
