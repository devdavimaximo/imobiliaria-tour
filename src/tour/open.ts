import type { Scroll } from '../core/Scroll';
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

/**
 * Pré-carga do tour (espelho de vendas: escolher a unidade já aquece o caminho até o panorama, para o clique em
 * "Fazer o tour" abrir em < 1 s): o chunk do PSV, o índice de variantes e o preview borrado dos nós pedidos na faixa.
 */
const aquecidos = new Set<string>();
export function prefetchTour(tour: string, nos: string[], faixa: string): void {
  const c = tourData.conjuntos.find((x) => x.id === tour);
  if (!c) return;
  if (!aquecidos.has('chunk')) {
    aquecidos.add('chunk');
    delete (window as { __THREE__?: string }).__THREE__;
    void import('./TourApp').catch(() => aquecidos.delete('chunk'));
  }
  const base = `${import.meta.env.BASE_URL}${c.panos}`;
  void fetch(`${base}/variantes.json`)
    .then((r) => (r.ok ? (r.json() as Promise<Record<string, Record<string, unknown>>>) : ({} as Record<string, Record<string, unknown>>)))
    .then((vs) => {
      for (const no of nos) {
        const v = [`dia_${faixa}`, 'dia_media', 'dia_unica'].find((k) => vs[no]?.[k]);
        const url = v && `${base}/${no}/${v}/preview.jpg`;
        if (!url || aquecidos.has(url)) continue;
        aquecidos.add(url);
        new Image().src = url;
      }
    })
    .catch(() => undefined);
}

export function initTour(scroll: Scroll): void {
  const open = async (state: TourState, opener?: HTMLElement) => {
    if (opening || current || !disponiveis.has(state.tour)) return;
    opening = true;
    document.documentElement.classList.add('tour-loading');
    try {
      // O tour roda com o three que o PSV pede (decisão da M-3); sem isto, o segundo three avisa "Multiple instances"
      // ao ver a marca global deixada pelo da torre. A marca só serve a esse aviso.
      delete (window as { __THREE__?: string }).__THREE__;
      const { TourApp } = await import('./TourApp');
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
  document.getElementById('tour-soon')?.remove();

  // Plantas, diferenciais e lazer (src/site/sections.ts) pedem o tour num nó específico.
  addEventListener('mirante:abrir-tour', (e) => {
    const d = (e as CustomEvent<{ tour: string; no: string | null; opener?: HTMLElement } & Partial<TourState>>).detail;
    void open({ tour: d.tour, no: d.no, yaw: null, pitch: null, faixa: d.faixa ?? null, hora: d.hora ?? null, unidade: d.unidade ?? null }, d.opener);
  });

  const initial = readTourState();
  if (initial) void open(initial);
}
