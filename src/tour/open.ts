import type { Scroll } from '../core/Scroll';
import { track } from '../core/analytics';
import tourData from '../data/tour.json';
import { readTourState, type TourState } from './link';

/**
 * Abridor do tour (bundle principal): liga os botões `[data-tour]`, abre pelo deep link e baixa o chunk do PSV
 * (three 0.185 próprio, ver vite.config.ts) só quando precisa. Ao abrir, avisa o 3D da torre (`mirante:tour`)
 * para pausar o loop (CLAUDE.md: nunca dois loops de render) e trava o scroll do site.
 */
type Handle = { close: () => void };
let current: Handle | null = null;
let opening = false;

const disponiveis = new Set(tourData.conjuntos.map((c) => c.id));

/** Conjunto que tem o nó (diferenciais e lazer pedem só o nó: "rooftop", "sacada"…); apartamentos primeiro. */
export function conjuntoDoNo(no: string): string | null {
  return tourData.conjuntos.find((c) => no in c.nos)?.id ?? null;
}

/** Índice de variantes de um conjunto de panoramas, uma busca só por sessão (o TourApp lê daqui; o aquecimento também). */
const indices = new Map<string, Promise<Record<string, Record<string, unknown>>>>();
export function variantesDe(panos: string): Promise<Record<string, Record<string, unknown>>> {
  let p = indices.get(panos);
  if (!p) {
    p = fetch(`${import.meta.env.BASE_URL}${panos}/variantes.json`)
      .then((r) => (r.ok ? (r.json() as Promise<Record<string, Record<string, unknown>>>) : {}))
      .catch(() => {
        indices.delete(panos);
        return {};
      });
    indices.set(panos, p);
  }
  return p;
}

/** Chunk do PSV (three 0.185 próprio), importado uma vez. */
let chunk: Promise<typeof import('./TourApp')> | null = null;
function tourChunk(): Promise<typeof import('./TourApp')> {
  if (!chunk) {
    // O tour roda com o three que o PSV pede (decisão da M-3); sem isto, o segundo three avisa "Multiple instances"
    // ao ver a marca global deixada pelo da torre. A marca só serve a esse aviso.
    delete (window as { __THREE__?: string }).__THREE__;
    chunk = import('./TourApp').catch((e: unknown) => {
      chunk = null;
      throw e;
    });
  }
  return chunk;
}

/**
 * Pré-carga do tour (espelho de vendas: escolher a unidade já aquece o caminho até o panorama, para o clique em
 * "Fazer o tour" abrir em < 1 s): o chunk do PSV, o índice de variantes e o preview borrado dos nós pedidos na faixa.
 */
const aquecidos = new Set<string>();
/** Previews já baixados (e decodificados) pela pré-carga: o pôster do tour (src/tour/poster.ts) desenha deles na hora. */
const imagens = new Map<string, HTMLImageElement>();
export function imagemAquecida(url: string): HTMLImageElement | null {
  const img = imagens.get(url);
  return img?.complete && img.naturalWidth ? img : null;
}
export function prefetchTour(tour: string, nos: string[], faixa: string): void {
  const c = tourData.conjuntos.find((x) => x.id === tour);
  if (!c) return;
  void tourChunk().catch(() => undefined);
  const base = `${import.meta.env.BASE_URL}${c.panos}`;
  void variantesDe(c.panos)
    .then((vs) => {
      for (const no of nos) {
        const v = [`dia_${faixa}`, 'dia_media', 'dia_unica'].find((k) => vs[no]?.[k]);
        const url = v && `${base}/${no}/${v}/preview.jpg`;
        if (!url || aquecidos.has(url)) continue;
        aquecidos.add(url);
        const img = new Image();
        img.decoding = 'async';
        img.src = url;
        imagens.set(url, img);
      }
    })
    .catch(() => undefined);
}

/**
 * Aquecimento em ocioso (M-16): depois que o hero 3D já está interativo, baixa o chunk do PSV e o índice do conjunto
 * principal, para o primeiro clique em qualquer "tour" mostrar o preview em < 400 ms (desktop) / < 800 ms (celular)
 * — orçamento do CLAUDE.md. Fica fora com economia de dados ligada ou rede 2G.
 */
export function aquecerTour(): void {
  const con = (navigator as { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  if (con?.saveData || /2g/.test(con?.effectiveType ?? '')) return;
  const go = () => {
    const c = tourData.conjuntos[0];
    if (c) prefetchTour(c.id, [c.inicio], 'media');
  };
  if ('requestIdleCallback' in window) requestIdleCallback(go, { timeout: 4000 });
  else setTimeout(go, 1500);
}

/** Intenção (mouse em cima, foco, dedo encostando): aquece o nó que o botão vai abrir, antes do clique. */
function intencao(tour: string, no: string | null): void {
  const c = tourData.conjuntos.find((x) => x.id === tour);
  if (c) prefetchTour(tour, [no ?? c.inicio], 'media');
}

export function initTour(scroll: Scroll): void {
  const open = async (state: TourState, opener?: HTMLElement) => {
    if (opening || current || !disponiveis.has(state.tour)) return;
    opening = true;
    performance.mark('tour:clique');
    // De onde veio: unidade do espelho, um botão do site, ou o deep link na carga.
    track('tour_aberto', { conjunto: state.tour, no: state.no, unidade: state.unidade, origem: state.unidade ? 'espelho' : opener ? 'site' : 'link' });
    document.documentElement.classList.add('tour-loading');
    try {
      const { TourApp } = await tourChunk();
      performance.mark('tour:chunk');
      scroll.setPaused(true);
      dispatchEvent(new CustomEvent('mirante:tour', { detail: { open: true } }));
      current = await TourApp.open(state, () => {
        current = null;
        scroll.setPaused(false);
        dispatchEvent(new CustomEvent('mirante:tour', { detail: { open: false } }));
        opener?.focus({ preventScroll: true });
      });
    } catch (e) {
      console.error('[mirante] tour falhou', e);
      document.querySelector('.tour')?.remove();
      document.documentElement.classList.remove('tour-open');
      scroll.setPaused(false);
      dispatchEvent(new CustomEvent('mirante:tour', { detail: { open: false } }));
    } finally {
      opening = false;
      document.documentElement.classList.remove('tour-loading');
    }
  };

  document.querySelectorAll<HTMLButtonElement>('[data-tour]').forEach((b) => {
    const id = b.dataset.tour ?? '';
    if (!disponiveis.has(id)) return; // sem nós ainda: continua desabilitado
    b.disabled = false;
    b.removeAttribute('aria-describedby');
    b.addEventListener('click', () => void open({ tour: id, no: b.dataset.no ?? null, yaw: null, pitch: null }, b));
  });
  // Qualquer botão que abre o tour (os [data-tour] e os "360°" de diferenciais/lazer/plantas) aquece na intenção.
  const quente = (e: Event) => {
    const b = (e.target as Element | null)?.closest?.<HTMLElement>('[data-tour], [data-tour-no]');
    if (!b) return;
    const no = b.dataset.tourNo ?? b.dataset.no ?? null;
    const tour = b.dataset.tour ?? b.dataset.tourSet ?? (no ? conjuntoDoNo(no) : null);
    if (tour && disponiveis.has(tour)) intencao(tour, no);
  };
  for (const ev of ['pointerover', 'focusin', 'touchstart'] as const) document.addEventListener(ev, quente, { passive: true });
  document.getElementById('tour-soon')?.remove();

  // Plantas, diferenciais e lazer (src/site/sections.ts) pedem o tour num nó específico.
  addEventListener('mirante:abrir-tour', (e) => {
    const d = (e as CustomEvent<{ tour: string; no: string | null; opener?: HTMLElement } & Partial<TourState>>).detail;
    void open({ tour: d.tour, no: d.no, yaw: null, pitch: null, faixa: d.faixa ?? null, hora: d.hora ?? null, unidade: d.unidade ?? null }, d.opener);
  });

  const initial = readTourState();
  if (initial) void open(initial);
}
