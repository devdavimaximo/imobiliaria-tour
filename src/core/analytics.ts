import emp from '../data/empreendimento.json';
import { params } from './params';

/**
 * Analytics (PLAN §8): os eventos do argumento de venda — unidade aberta, filtros, tour aberto, tempo por nó, troca de
 * faixa/hora, modo guiado, lead enviado — com o slug do prospect (`p`) e um id de sessão.
 *
 * Três destinos, nenhum obrigatório:
 * 1. a própria sessão (sessionStorage): alimenta o bloco "o que o painel registrou nesta visita" da quarta parede;
 * 2. Plausible ou Umami, se `empreendimento.json → analytics` estiver preenchido (o script do provedor só entra aí;
 *    nada sai da página com o campo em null). Fora nas capturas (`?frame=`) e nas medições (`?perf`);
 * 3. o console, só com `?debug`.
 */
export type Props = Record<string, string | number | boolean | null | undefined>;
export interface Evento { nome: string; t: number; props: Record<string, string | number | boolean> }

interface Config { provedor: 'plausible' | 'umami' | null; dominio: string | null; script: string | null; websiteId: string | null }
const cfg = (emp as { analytics?: Partial<Config> }).analytics ?? {};
const externo = !!cfg.provedor && !params.frame && !params.perf;

const KEY = 'mirante:eventos';
const MAX = 300;
const ler = <T>(k: string, d: T): T => {
  try {
    return (JSON.parse(sessionStorage.getItem(k) ?? 'null') as T | null) ?? d;
  } catch {
    return d;
  }
};
const eventos: Evento[] = ler<Evento[]>(KEY, []).filter((e) => typeof e?.nome === 'string').slice(-MAX);
const sessao: string = ler<string | null>('mirante:sessao', null) ?? Math.random().toString(36).slice(2, 10);
try {
  sessionStorage.setItem('mirante:sessao', JSON.stringify(sessao));
} catch {
  /* sem storage: segue em memória */
}

let slug: string | null = null;
const ouvintes = new Set<() => void>();
export const onEventos = (f: () => void) => (ouvintes.add(f), () => ouvintes.delete(f));
export const listaEventos = (): readonly Evento[] => eventos;

type Fila = ((nome: string, o?: { props?: Record<string, string> }) => void) & { q?: unknown[] };
const w = window as unknown as { plausible?: Fila; umami?: { track: (n: string, d?: Record<string, unknown>) => void } };
const pendentesUmami: [string, Record<string, unknown>][] = [];

function enviar(e: Evento): void {
  if (!externo) return;
  if (cfg.provedor === 'plausible') {
    // Plausible: propriedades sempre texto.
    w.plausible?.(e.nome, { props: Object.fromEntries(Object.entries(e.props).map(([k, v]) => [k, String(v)])) });
  } else if (cfg.provedor === 'umami') {
    if (w.umami) w.umami.track(e.nome, e.props);
    else pendentesUmami.push([e.nome, e.props]);
  }
}

/** Liga o provedor externo (se configurado) e fixa o slug do prospect. Chamado no boot, depois do prospect. */
export function initAnalytics(prospectSlug: string | null): void {
  slug = prospectSlug;
  if (!externo) return;
  const s = document.createElement('script');
  s.defer = true;
  if (cfg.provedor === 'plausible' && cfg.dominio) {
    // Fila do snippet oficial: o script, quando chegar, processa o que foi chamado antes dele.
    const fila: Fila = Object.assign((...a: unknown[]) => void (fila.q ??= []).push(a), { q: [] as unknown[] });
    w.plausible = w.plausible ?? fila;
    s.src = cfg.script ?? 'https://plausible.io/js/script.manual.js';
    s.dataset.domain = cfg.dominio;
    // Script "manual": a visita de página entra aqui, com o prospect (o padrão não leva props na pageview).
    w.plausible('pageview', { props: { p: slug ?? '-' } });
  } else if (cfg.provedor === 'umami' && cfg.script && cfg.websiteId) {
    s.src = cfg.script;
    s.dataset.websiteId = cfg.websiteId;
    s.addEventListener('load', () => pendentesUmami.splice(0).forEach(([n, d]) => w.umami?.track(n, d)));
  } else return;
  document.head.append(s);
}

export function track(nome: string, props: Props = {}): void {
  const limpo: Record<string, string | number | boolean> = { p: slug ?? '-', sessao };
  for (const [k, v] of Object.entries(props)) if (v !== null && v !== undefined && v !== '') limpo[k] = v;
  const e: Evento = { nome, t: Date.now(), props: limpo };
  eventos.push(e);
  if (eventos.length > MAX) eventos.splice(0, eventos.length - MAX);
  try {
    sessionStorage.setItem(KEY, JSON.stringify(eventos));
  } catch {
    /* sem storage */
  }
  if (params.debug) console.debug('[mirante:analytics]', nome, limpo);
  enviar(e);
  ouvintes.forEach((f) => f());
}

/**
 * Tempo por nó do tour: `entrar` marca o começo, `sair` registra `tour_no` com os segundos vistos. Aba escondida
 * não conta (o relógio para e volta). Troca de faixa/hora fecha um trecho e abre outro: o tempo fica por variante.
 */
export class TempoNo {
  private atual: { props: Props; desde: number; acumulado: number } | null = null;
  private vis = () => {
    if (!this.atual) return;
    if (document.hidden) {
      this.atual.acumulado += performance.now() - this.atual.desde;
      this.atual.desde = 0;
    } else if (!this.atual.desde) this.atual.desde = performance.now();
  };
  constructor() {
    document.addEventListener('visibilitychange', this.vis);
    addEventListener('pagehide', this.sairBound);
  }
  private sairBound = () => this.sair();
  entrar(props: Props): void {
    this.sair();
    this.atual = { props, desde: document.hidden ? 0 : performance.now(), acumulado: 0 };
  }
  sair(): void {
    const a = this.atual;
    if (!a) return;
    this.atual = null;
    const ms = a.acumulado + (a.desde ? performance.now() - a.desde : 0);
    if (ms >= 1000) track('tour_no', { ...a.props, segundos: Math.round(ms / 1000) });
  }
  dispose(): void {
    this.sair();
    document.removeEventListener('visibilitychange', this.vis);
    removeEventListener('pagehide', this.sairBound);
  }
}
