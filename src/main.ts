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
 * O hero é uma foto; o three/webgpu (~275 kB gzip) e o bake da torre só baixam quando o espelho de vendas chega perto
 * da tela. Com `?frame=` (npm run frames) entra na hora. `html[data-frame-ready]` é o sinal que o `npm run frames` espera.
 */
async function boot(): Promise<void> {
  // Dois three de propósito (torre e tour, decisão da M-3), baixados em paralelo: a marca global `__THREE__` só serve
  // ao aviso "Multiple instances". Sem leitura nem escrita, nenhum dos dois avisa, venha quem vier primeiro.
  Object.defineProperty(window, '__THREE__', { configurable: true, get: () => undefined, set: () => undefined });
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
    return import('./boot3d')
      .then((m) => m.boot3d(scroll, prospect.slug))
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
    // Primeira interação (rolar, tocar, mover o mouse, tecla): aquece o tour em ocioso (chunk do PSV + índice), para o
    // primeiro clique em qualquer "tour" (hero, diferenciais) abrir dentro do orçamento.
    // Depois dela, o espelho a uma tela de distância liga o 3D (antes disso nada disputa banda com a foto do hero).
    // O deep link ?unidade= rola até o espelho: o próprio scroll conta como interação.
    const evs = ['pointerdown', 'pointermove', 'wheel', 'touchstart', 'keydown', 'scroll'] as const;
    const primeira = () => {
      evs.forEach((e) => removeEventListener(e, primeira));
      aquecerTour();
      io.observe(document.getElementById('espelho') as HTMLElement);
    };
    evs.forEach((e) => addEventListener(e, primeira, { passive: true, once: true }));
    const go = () => {
      io.disconnect();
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
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && go(), { rootMargin: '0px 0px 100% 0px' });
  }
}

boot().catch((e: unknown) => console.error('[mirante] boot falhou', e));
