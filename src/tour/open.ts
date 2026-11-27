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
