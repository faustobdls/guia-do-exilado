import { Injectable, computed, inject, signal } from '@angular/core';
import { bridge, type AgentErrorCode, type AgentEvent, type AgentReply, type AgentState } from '../background/bridge';
import { ConfigService } from '../background/config.service';
import type { AgentConfig, AgentProviderId } from '../background/models';

export interface AgentMessage {
  who: 'player' | 'agent';
  text: string;
  // Tools used on the way to this answer, in order and without repeats.
  tools: string[];
  // The answer waits for a character: the picker shows under it. name = the one mentioned, '' = none.
  pick?: { name: string };
  error?: AgentErrorCode;
  detail?: string;
  stopped?: boolean;
}

export const AGENT_OFF: AgentConfig = { enabled: false, provider: 'codex', sync: false, account: '' };
export const AGENT_PROVIDERS: readonly AgentProviderId[] = ['codex', 'antigravity', 'claude'];

/** Adds an event to the answer being written; another part of the text starts a new paragraph. */
export function withEvent(m: AgentMessage, ev: AgentEvent, lastPart: string): AgentMessage {
  if (ev.type === 'pick-character') return { ...m, pick: { name: ev.name || m.pick?.name || '' } };
  if (ev.type === 'tool') return m.tools.includes(ev.name) ? m : { ...m, tools: [...m.tools, ev.name] };
  const gap = m.text && ev.part !== lastPart ? '\n\n' : '';
  return { ...m, text: m.text + gap + ev.text };
}

/** Some models mark words with ** even when asked for plain text: shown in bold instead of the marks. */
export function boldParts(text: string): { text: string; bold: boolean }[] {
  return text
    .split(/\*\*([^*\n]+)\*\*/)
    .map((part, i) => ({ text: part, bold: i % 2 === 1 }))
    .filter((p) => p.text);
}

// The conversation lives while the app is open: leaving the screen keeps the answer coming.
@Injectable({ providedIn: 'root' })
export class AgentService {
  private readonly cfg = inject(ConfigService);

  readonly config = computed<AgentConfig>(() => ({ ...AGENT_OFF, ...this.cfg.config().agent }));
  readonly enabled = computed(() => this.config().enabled);
  readonly messages = signal<readonly AgentMessage[]>([]);
  readonly answering = signal(false);
  readonly lastAsked = computed(() => this.messages().filter((m) => m.who === 'player').at(-1)?.text ?? '');
  readonly state = signal<AgentState | null>(null);
  readonly checking = signal(false);
  readonly signingIn = signal(false);
  // Failure of the sign-in or of opening the window; the ones of an answer stay with it.
  readonly error = signal<AgentErrorCode | ''>('');
  private part = '';
  private asked = 0;

  constructor() {
    bridge.agent.onEvent((ev) => {
      if (!this.answering()) return;
      this.update((m) => withEvent(m, ev, this.part));
      if (ev.type === 'text') this.part = ev.part;
    });
  }

  patch(values: Partial<AgentConfig>): Promise<boolean> {
    return this.cfg.patch('agent', { ...this.config(), ...values });
  }

  async refresh(): Promise<void> {
    if (!this.enabled()) return this.state.set(null);
    const run = ++this.asked;
    this.checking.set(true);
    const state = await bridge.agent.state().catch(() => null);
    // Another program was picked meanwhile: its own check fills the screen.
    if (run !== this.asked) return;
    this.state.set(state);
    this.checking.set(false);
  }

  async pick(provider: AgentProviderId): Promise<void> {
    if (provider === this.config().provider || this.answering()) return;
    this.error.set('');
    this.state.set(null);
    this.newChat();
    await this.patch({ provider });
    await this.refresh();
  }

  async signIn(): Promise<void> {
    if (this.signingIn()) return;
    this.signingIn.set(true);
    await this.attempt(() => bridge.agent.signIn());
    this.signingIn.set(false);
    await this.refresh();
  }

  async signOut(): Promise<void> {
    await this.attempt(() => bridge.agent.signOut());
    this.newChat();
    await this.refresh();
  }

  install(): Promise<void> {
    return this.attempt(() => bridge.agent.install());
  }

  openWindow(): Promise<void> {
    return this.attempt(() => bridge.agent.openWindow());
  }

  private async attempt(call: () => Promise<AgentReply>): Promise<void> {
    this.error.set('');
    const res = await call().catch((): AgentReply => ({ ok: false, code: 'provider' }));
    if (!res.ok) this.error.set(res.code);
  }

  async send(raw: string): Promise<void> {
    const text = raw.trim();
    if (!text || this.answering()) return;
    this.part = '';
    this.closePick();
    this.answering.set(true);
    this.messages.update((list) => [...list, { who: 'player', text, tools: [] }, { who: 'agent', text: '', tools: [] }]);
    const res = await bridge.agent.send(text).catch((): AgentReply => ({ ok: false, code: 'provider' }));
    this.update((m) => (res.ok ? { ...m, stopped: res.stopped } : { ...m, error: res.code, detail: res.message }));
    this.answering.set(false);
  }

  // Picked and synced: the card closes and the request goes on by itself.
  picked(text: string): Promise<void> {
    this.closePick();
    return this.send(text);
  }

  closePick(): void {
    this.messages.update((list) => list.map((m) => (m.pick ? { ...m, pick: undefined } : m)));
  }

  stop(): void {
    bridge.agent.stop();
  }

  newChat(): void {
    if (this.answering()) return;
    this.messages.set([]);
    bridge.agent.newChat();
  }

  private update(change: (m: AgentMessage) => AgentMessage): void {
    this.messages.update((list) => (list.at(-1)?.who === 'agent' ? [...list.slice(0, -1), change(list.at(-1)!)] : list));
  }
}
