import { initAnalytics } from './core/analytics';
import { params } from './core/params';
import { Scroll } from './core/Scroll';
import { applyProspect, loadProspect } from './personalization/prospect';
import { initNav, renderSections } from './site/sections';
import { initLeadForm } from './site/lead';
import { initReveal } from './site/reveal';
import { aquecerTour, initTour } from './tour/open';
import { initEspelho } from './sales/Espelho';

/**
 * Boot: site HTML primeiro (prospect → seções → scroll), 3D depois.
 * O three/webgpu (~275 kB gzip) só baixa quando a página já carregou e ficou ociosa, para não pesar no LCP;
 * com `?frame=` (npm run frames) entra na hora. `html[data-frame-ready]` é o sinal que o `npm run frames` espera.
 */
async function boot(): Promise<void> {
  const prospect = await loadProspect();
  applyProspect(prospect);
  initAnalytics(prospect.slug);
  renderSections(prospect.slug ? prospect.nome : null);
  initNav();
  initLeadForm();

  const scroll = new Scroll(document.getElementById('hero-track') as HTMLElement);
  initReveal();
  initTour(scroll);
  initEspelho(scroll);
  document.fonts?.ready.then(() => scroll.refresh());

  const start3d = () => {
    // Tour aberto pelo deep link antes do 3D: o three do PSV já deixou a marca global (ver src/tour/open.ts).
    delete (window as { __THREE__?: string }).__THREE__;
    return import('./boot3d')
      .then((m) => m.boot3d(scroll, prospect.slug))
      // Hero interativo: aquece o tour em ocioso (chunk do PSV + índice), fora da conta do orçamento do hero.
      .then(() => params.frame || aquecerTour())
      .catch((e: unknown) => console.error('[mirante] 3D falhou', e));
  };

  if (params.frame) await start3d();
  else {
    // Até o 3D chegar, o Lenis anda pelo próprio rAF.
    let raf = 0;
    const tick = (t: number) => {
      scroll.raf(t);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    // Primeira interação (rolar, tocar, mover o mouse, tecla) liga o 3D. Até a torre existir (M-4/M-5) o hero é só HTML/CSS;
    // na M-5 entra um pôster estático da torre como LCP e o 3D assume por cima.
    const evs = ['pointerdown', 'pointermove', 'wheel', 'touchstart', 'keydown', 'scroll'] as const;
    const go = () => {
      evs.forEach((e) => removeEventListener(e, go));
      const html = document.documentElement;
      // Tour aberto pelo deep link: o toque é no panorama; subir a torre agora (texturas do bake, init do WebGPU) só
      // roubaria main thread e GPU do PSV (M-16, celular). Liga quando o tour fechar; até lá o Lenis segue no rAF.
      if (html.classList.contains('tour-open') || html.classList.contains('tour-loading')) {
        const quandoFechar = (e: Event) => {
          if ((e as CustomEvent<{ open: boolean }>).detail.open) return;
          removeEventListener('mirante:tour', quandoFechar);
          cancelAnimationFrame(raf);
          void start3d();
        };
        addEventListener('mirante:tour', quandoFechar);
        return;
      }
      cancelAnimationFrame(raf);
      void start3d();
    };
    evs.forEach((e) => addEventListener(e, go, { passive: true, once: true }));
  }
}

boot().catch((e: unknown) => console.error('[mirante] boot falhou', e));
