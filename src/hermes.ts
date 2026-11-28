import type { Button, CommandReply } from './commands';
import { t } from './i18n';

/**
 * Hermes Agent (Nous Research), running on another machine: the bot hands it tasks it can't do itself (shell
 * commands, Docker, code, long research on a server) through Hermes's API server (POST /v1/runs).
 *
 * Nothing reaches Hermes without the user: a task the AI prepares waits for a button tap, and a command Hermes
 * flags as risky comes back as Allow / Deny buttons. Jobs live in memory, so a restart forgets running ones.
 */

export interface HermesOptions {
  /** API server address, e.g. http://my-server:8642 */
  url: string;
  /** API_SERVER_KEY of the Hermes gateway. */
  key: string;
  fetch?: typeof fetch;
  wait?: (ms: number) => Promise<void>;
  now?: () => number;
  /** How often a running task is checked. */
  pollMs?: number;
  /** A task still running after this long is stopped. */
  maxMs?: number;
  log?: (...a: unknown[]) => void;
}

/** Sends a message to a chat (buttons where the platform has them). */
export type HermesSend = (chatKey: string, text: string, buttons?: Button[][]) => Promise<void>;
/** Called with each finished task, e.g. to keep the answer in the chat history. */
export type HermesDone = (chatKey: string, task: string, output: string) => void;

interface Approval {
  promptId: string;
  generation: number;
  command: string;
  description: string;
  choices: string[];
}

export interface HermesJob {
  id: number;
  chatKey: string;
  task: string;
  state: 'proposed' | 'running' | 'approval' | 'done' | 'cancelled';
  created: number;
  runId?: string;
  approval?: Approval;
}

interface PendingControl {
  kind?: string;
  prompt_id?: string;
  execution_generation?: number;
  command?: string;
  description?: string;
  question?: string;
  choices?: string[];
}

interface RunStatus {
  status?: string;
  output?: string;
  error?: string;
  session_id?: string;
  pending_controls?: PendingControl[];
}

const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'interrupted']);
/** A prepared task can be sent for this long. */
const PROPOSAL_TTL_MS = 30 * 60_000;
/** Follow-up tasks within this time continue the same Hermes conversation. */
const SESSION_TTL_MS = 3 * 3600_000;
/** At most this many prepared tasks per reply. */
const MAX_PROPOSALS = 3;
const OUTPUT_LIMIT = 12_000;

/** What Hermes is told besides the task itself. */
const TASK_NOTE =
  "(Sent from the user's Secretary Bot chat; the user confirmed this task. Don't ask clarifying questions: make sensible assumptions and say what you assumed. Reply in plain text that reads well in a chat message, and keep it short.)";

export class Hermes {
  private jobs = new Map<number, HermesJob>();
  private nextId = 1;
  private outbox = new Map<string, HermesJob[]>();
  private sessions = new Map<string, { id: string; at: number }>();
  private sendFn: HermesSend | null = null;
  private doneFn: HermesDone | null = null;
  private readonly fetchFn: typeof fetch;
  private readonly wait: (ms: number) => Promise<void>;
  private readonly now: () => number;
  /** Background watchers, so tests can wait for them. */
  readonly watching = new Set<Promise<void>>();

  constructor(private readonly opts: HermesOptions) {
    this.fetchFn = opts.fetch ?? ((...a) => fetch(...a));
    this.wait = opts.wait ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = opts.now ?? (() => Date.now());
  }

  get available(): boolean {
    return !!(this.opts.url && this.opts.key);
  }

  /** Where finished tasks and approval requests go (set once the channels exist). */
  setSender(send: HermesSend, done?: HermesDone) {
    this.sendFn = send;
    this.doneFn = done ?? null;
  }

  /** A task the AI prepared: it waits for the user's tap. Null when this reply already has the most. */
  propose(chatKey: string, task: string): HermesJob | null {
    const queued = this.outbox.get(chatKey) ?? [];
    if (queued.length >= MAX_PROPOSALS) return null;
    const job: HermesJob = { id: this.nextId++, chatKey, task, state: 'proposed', created: this.now() };
    this.jobs.set(job.id, job);
    this.outbox.set(chatKey, [...queued, job]);
    return job;
  }

  /** The tasks prepared during this reply, to show with Send / Cancel buttons. */
  take(chatKey: string): HermesJob[] {
    const out = this.outbox.get(chatKey) ?? [];
    this.outbox.delete(chatKey);
    return out;
  }

  /** Tasks in this chat that are waiting or running. */
  active(chatKey: string): HermesJob[] {
    return [...this.jobs.values()].filter((j) => j.chatKey === chatKey && (j.state === 'running' || j.state === 'approval' || (j.state === 'proposed' && !this.expired(j))));
  }

  private expired(j: HermesJob) {
    return this.now() - j.created > PROPOSAL_TTL_MS;
  }

  private find(chatKey: string, id: number): HermesJob | undefined {
    const j = this.jobs.get(id);
    return j && j.chatKey === chatKey ? j : undefined;
  }

  /** Is the API server reachable with the key? For /status. */
  async check(): Promise<void> {
    await this.api('GET', '/v1/models');
  }

  /** Sends a prepared task (by number) or a task the user typed. Returns the reply for the chat. */
  async start(chatKey: string, what: number | string): Promise<string> {
    let job: HermesJob;
    if (typeof what === 'number') {
      const found = this.find(chatKey, what);
      if (!found) return t(`There's no Hermes task #${what}.`, `ไม่มีงาน Hermes #${what}`);
      if (found.state === 'cancelled') return t(`Hermes task #${what} was cancelled.`, `งาน Hermes #${what} ถูกยกเลิกไปแล้ว`);
      if (found.state !== 'proposed') return t(`Hermes task #${what} was already sent.`, `งาน Hermes #${what} ส่งไปแล้ว`);
      if (this.expired(found)) {
        found.state = 'cancelled';
        return t(`Hermes task #${what} is too old to send now. Ask me again.`, `งาน Hermes #${what} เก่าเกินไปแล้ว ขอใหม่อีกครั้งนะ`);
      }
      job = found;
    } else {
      job = { id: this.nextId++, chatKey, task: what, state: 'proposed', created: this.now() };
      this.jobs.set(job.id, job);
    }
    const session = this.sessions.get(chatKey);
    const sessionId = session && this.now() - session.at < SESSION_TTL_MS ? session.id : undefined;
    try {
      const res = (await this.api('POST', '/v1/runs', { input: `${job.task}\n\n${TASK_NOTE}`, ...(sessionId ? { session_id: sessionId } : {}) })) as { run_id?: string };
      if (!res.run_id) throw new Error('no run id returned');
      job.runId = res.run_id;
    } catch (e) {
      job.state = 'cancelled';
      return t(`🛠️ I couldn't reach Hermes: ${String((e as Error).message).slice(0, 200)}`, `🛠️ ติดต่อ Hermes ไม่ได้: ${String((e as Error).message).slice(0, 200)}`);
    }
    job.state = 'running';
    const w = this.watch(job).catch((e) => this.opts.log?.('Hermes watch failed:', e));
    this.watching.add(w);
    void w.finally(() => this.watching.delete(w));
    return t(`🛠️ Sent to Hermes (#${job.id}): ${job.task}\nI'll message you when it's done.`, `🛠️ ส่งให้ Hermes แล้ว (#${job.id}): ${job.task}\nเสร็จแล้วจะส่งข้อความบอกนะ`);
  }

  cancel(chatKey: string, id: number): string {
    const j = this.find(chatKey, id);
    if (!j || j.state !== 'proposed') return t(`Hermes task #${id} isn't waiting to be sent.`, `งาน Hermes #${id} ไม่ได้รอส่งอยู่`);
    j.state = 'cancelled';
    return t(`✖️ Not sent: Hermes task #${id}.`, `✖️ ไม่ส่งงาน Hermes #${id}`);
  }

  /** The user's answer to a risky command Hermes wants to run. */
  async answer(chatKey: string, id: number, choice: 'once' | 'deny'): Promise<string> {
    const j = this.find(chatKey, id);
    const a = j?.approval;
    if (!j || j.state !== 'approval' || !a || !j.runId) return t(`Hermes task #${id} isn't waiting for an answer.`, `งาน Hermes #${id} ไม่ได้รอคำตอบอยู่`);
    try {
      await this.api('POST', `/v1/runs/${j.runId}/approval`, { request_id: a.promptId, execution_generation: a.generation, choice });
    } catch (e) {
      return t(`I couldn't pass that on to Hermes: ${String((e as Error).message).slice(0, 200)}`, `ส่งคำตอบให้ Hermes ไม่ได้: ${String((e as Error).message).slice(0, 200)}`);
    }
    j.state = 'running';
    j.approval = undefined;
    return choice === 'once'
      ? t(`✅ Allowed once (#${id}): ${a.command}`, `✅ อนุญาตครั้งนี้ (#${id}): ${a.command}`)
      : t(`⛔ Denied (#${id}): ${a.command}`, `⛔ ไม่อนุญาต (#${id}): ${a.command}`);
  }

  /** Stops a running task. */
  async stop(chatKey: string, id: number): Promise<string> {
    const j = this.find(chatKey, id);
    if (!j || !j.runId || (j.state !== 'running' && j.state !== 'approval')) return t(`Hermes task #${id} isn't running.`, `งาน Hermes #${id} ไม่ได้ทำงานอยู่`);
    try {
      await this.api('POST', `/v1/runs/${j.runId}/stop`, {});
    } catch (e) {
      return t(`I couldn't stop it: ${String((e as Error).message).slice(0, 200)}`, `หยุดงานไม่ได้: ${String((e as Error).message).slice(0, 200)}`);
    }
    return t(`⏹️ Stopping Hermes task #${id}.`, `⏹️ กำลังหยุดงาน Hermes #${id}`);
  }

  private async api(method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> {
    const res = await this.fetchFn(`${this.opts.url.replace(/\/$/, '')}${path}`, {
      method,
      headers: { Authorization: `Bearer ${this.opts.key}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(30_000),
    });
    const text = await res.text();
    if (!res.ok) {
      let msg = text.slice(0, 200);
      try {
        const j = JSON.parse(text) as { error?: { message?: string } | string };
        msg = (typeof j.error === 'string' ? j.error : j.error?.message) ?? msg;
      } catch {
        // not JSON: keep the text
      }
      throw new Error(`Hermes ${res.status}: ${msg}`);
    }
    return text ? JSON.parse(text) : {};
  }

  /** Waits between tries when a message to the chat fails (the chat app's API can be briefly unreachable). */
  static readonly RETRY_MS = [5_000, 15_000, 30_000, 60_000, 120_000];

  private async notify(chatKey: string, text: string, buttons?: Button[][]) {
    if (!this.sendFn) return;
    for (let attempt = 0; ; attempt++) {
      try {
        await this.sendFn(chatKey, text, buttons);
        return;
      } catch (e) {
        const delay = Hermes.RETRY_MS[attempt];
        this.opts.log?.(`Hermes message failed (try ${attempt + 1}):`, (e as Error).message);
        if (delay === undefined) return;
        await this.wait(delay);
      }
    }
  }

  /** Follows a run to the end: approval requests become buttons, the answer becomes a message. */
  private async watch(job: HermesJob): Promise<void> {
    const deadline = this.now() + (this.opts.maxMs ?? 60 * 60_000);
    const seen = new Set<string>();
    let failures = 0;
    for (;;) {
      await this.wait(this.opts.pollMs ?? 3000);
      let st: RunStatus;
      try {
        st = (await this.api('GET', `/v1/runs/${job.runId}`)) as RunStatus;
        failures = 0;
      } catch (e) {
        if (++failures < 10) continue;
        job.state = 'done';
        await this.notify(job.chatKey, t(`❌ Lost contact with Hermes for task #${job.id}: ${(e as Error).message.slice(0, 200)}`, `❌ ขาดการติดต่อกับ Hermes ระหว่างงาน #${job.id}: ${(e as Error).message.slice(0, 200)}`));
        return;
      }
      if (st.session_id) this.sessions.set(job.chatKey, { id: st.session_id, at: this.now() });
      const status = st.status ?? '';
      if (TERMINAL.has(status)) {
        job.state = 'done';
        job.approval = undefined;
        if (status === 'completed') {
          const output = (st.output ?? '').trim() || t('(Hermes finished without an answer.)', '(Hermes ทำเสร็จแต่ไม่มีคำตอบ)');
          const shown = output.length > OUTPUT_LIMIT ? `${output.slice(0, OUTPUT_LIMIT)}\n…` : output;
          await this.notify(job.chatKey, `${t(`🛠️ Hermes finished #${job.id}:`, `🛠️ Hermes ทำงาน #${job.id} เสร็จแล้ว:`)}\n\n${shown}`);
          this.doneFn?.(job.chatKey, job.task, output);
        } else {
          const why = st.error ? `: ${st.error.slice(0, 300)}` : '';
          await this.notify(job.chatKey, t(`❌ Hermes task #${job.id} ${status}${why}`, `❌ งาน Hermes #${job.id} ไม่สำเร็จ (${status})${why}`));
        }
        return;
      }
      const control = st.pending_controls?.find((p) => p.prompt_id && !seen.has(p.prompt_id));
      if (control?.prompt_id) {
        seen.add(control.prompt_id);
        if (control.kind === 'approval') {
          job.state = 'approval';
          job.approval = {
            promptId: control.prompt_id,
            generation: control.execution_generation ?? 1,
            command: control.command ?? '',
            description: control.description ?? '',
            choices: control.choices ?? ['once', 'deny'],
          };
          await this.notify(
            job.chatKey,
            t(
              `⚠️ Hermes wants to run this for task #${job.id}${control.description ? ` (${control.description})` : ''}:\n${control.command ?? ''}\n\nAllow it? (No answer in 5 minutes means no.)`,
              `⚠️ Hermes ต้องการรันคำสั่งนี้สำหรับงาน #${job.id}${control.description ? ` (${control.description})` : ''}:\n${control.command ?? ''}\n\nอนุญาตไหม? (ถ้าไม่ตอบใน 5 นาที ถือว่าไม่อนุญาต)`,
            ),
            [[
              { label: t('✅ Allow once', '✅ อนุญาตครั้งนี้'), command: `/hermes ok ${job.id}` },
              { label: t('⛔ Deny', '⛔ ไม่อนุญาต'), command: `/hermes deny ${job.id}` },
            ]],
          );
        } else {
          // A question back to the user: tasks are sent with "don't ask", so stop and let the user send a clearer one.
          await this.api('POST', `/v1/runs/${job.runId}/stop`, {}).catch(() => undefined);
          await this.notify(
            job.chatKey,
            t(
              `❓ Hermes stopped task #${job.id} to ask: ${control.question ?? control.description ?? '(no question text)'}\nSend the task again with that detail.`,
              `❓ Hermes หยุดงาน #${job.id} เพื่อถามว่า: ${control.question ?? control.description ?? '(ไม่มีข้อความคำถาม)'}\nส่งงานใหม่อีกครั้งพร้อมรายละเอียดนี้นะ`,
            ),
          );
        }
      } else if (job.state === 'approval' && status === 'running') {
        job.state = 'running';
        job.approval = undefined;
      }
      if (this.now() > deadline) {
        await this.api('POST', `/v1/runs/${job.runId}/stop`, {}).catch(() => undefined);
        job.state = 'done';
        await this.notify(job.chatKey, t(`⏹️ Hermes task #${job.id} took too long, so I stopped it.`, `⏹️ งาน Hermes #${job.id} ใช้เวลานานเกินไป จึงหยุดไว้`));
        return;
      }
    }
  }
}

/** Adds the tasks the AI prepared to its reply, with Send / Cancel buttons for each. */
export function withProposals(reply: CommandReply, jobs: HermesJob[]): CommandReply {
  if (!jobs.length) return reply;
  const lines = jobs.map((j) => t(`🛠️ Task for Hermes (#${j.id}): ${j.task}`, `🛠️ งานสำหรับ Hermes (#${j.id}): ${j.task}`));
  const ask = t('Nothing runs until you tap Send.', 'จะยังไม่ทำอะไรจนกว่าจะกดส่ง');
  return {
    ...reply,
    text: [reply.text, ...lines, ask].filter(Boolean).join('\n\n'),
    buttons: [
      ...(reply.buttons ?? []),
      ...jobs.map((j) => [
        { label: t(`▶️ Send #${j.id} to Hermes`, `▶️ ส่ง #${j.id} ให้ Hermes`), command: `/hermes go ${j.id}` },
        { label: t('✖️ Cancel', '✖️ ยกเลิก'), command: `/hermes cancel ${j.id}` },
      ]),
    ],
  };
}

/** /hermes: a task typed by the user goes straight to Hermes; go/cancel/ok/deny/stop <n> are the buttons. */
export async function hermesCommand(hermes: Hermes | null, chatKey: string, arg: string): Promise<CommandReply> {
  if (!hermes?.available)
    return { text: t('🛠️ Hermes is not connected. Set HERMES_URL and HERMES_API_KEY on the bot.', '🛠️ ยังไม่ได้เชื่อมต่อ Hermes ตั้งค่า HERMES_URL และ HERMES_API_KEY ในบอทก่อน') };
  const m = /^(go|send|cancel|ok|allow|deny|stop)\s+#?(\d+)$/i.exec(arg);
  if (m) {
    const id = Number(m[2]);
    const verb = m[1].toLowerCase();
    if (verb === 'go' || verb === 'send') return { text: await hermes.start(chatKey, id) };
    if (verb === 'cancel') return { text: hermes.cancel(chatKey, id) };
    if (verb === 'stop') return { text: await hermes.stop(chatKey, id) };
    return { text: await hermes.answer(chatKey, id, verb === 'deny' ? 'deny' : 'once') };
  }
  if (arg) return { text: await hermes.start(chatKey, arg.slice(0, 4000)) };
  const jobs = hermes.active(chatKey);
  const state = (j: HermesJob) =>
    j.state === 'proposed' ? t('waiting for you to send', 'รอคุณกดส่ง') : j.state === 'approval' ? t('waiting for your OK on a command', 'รอคุณอนุญาตคำสั่ง') : t('running', 'กำลังทำงาน');
  return {
    text: [
      t(
        '🛠️ Hermes is an AI agent on your server: it can run commands, manage Docker, write code and do long research. Ask me for something like that and I prepare a task for you to send, or type /hermes <task> to send one yourself.',
        '🛠️ Hermes คือเอเจนต์ AI บนเซิร์ฟเวอร์ของคุณ รันคำสั่ง จัดการ Docker เขียนโค้ด และค้นคว้านาน ๆ ได้ ขอเรื่องแบบนี้กับฉัน แล้วฉันจะเตรียมงานให้คุณกดส่ง หรือพิมพ์ /hermes <งาน> เพื่อส่งเองก็ได้',
      ),
      jobs.length ? `\n${jobs.map((j) => `#${j.id} (${state(j)}): ${j.task}`).join('\n')}` : '',
    ]
      .filter(Boolean)
      .join('\n'),
    buttons: jobs.filter((j) => j.state === 'running' || j.state === 'approval').map((j) => [{ label: t(`⏹️ Stop #${j.id}`, `⏹️ หยุด #${j.id}`), command: `/hermes stop ${j.id}` }]),
  };
}
