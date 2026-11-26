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

export function initTour(scroll: Scroll): void {
  const open = async (state: TourState, opener?: HTMLElement) => {
    if (opening || current || !disponiveis.has(state.tour)) return;
    opening = true;
    document.documentElement.classList.add('tour-loading');
    try {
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
  const soon = document.getElementById('tour-soon');
  if (soon) soon.textContent = 'Prévia com panoramas de teste. O decorado renderizado entra em produção.';

  // Plantas (src/site/sections.ts) e outras seções pedem o tour num nó específico.
  addEventListener('mirante:abrir-tour', (e) => {
    const d = (e as CustomEvent<{ tour: string; no: string | null; opener?: HTMLElement }>).detail;
    void open({ tour: d.tour, no: d.no, yaw: null, pitch: null }, d.opener);
  });

  const initial = readTourState();
  if (initial) void open(initial);
}
