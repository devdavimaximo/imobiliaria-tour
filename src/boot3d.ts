import { params } from './core/params';
import { FpsGovernor, governorFor, resolveQuality } from './core/Quality';
import { Renderer } from './core/Renderer';
import { Loop } from './core/Loop';
import type { Scroll } from './core/Scroll';
import { COVER_FRAMES } from './config/frames';
import { HeroScene } from './tower/HeroScene';
import { SalesView } from './sales/SalesView';

/** Chunk do 3D (carregado depois do site): tier (?tier=) → renderer → torre do hero (luz assada) → loop. O pôster some quando a torre desenha. */
export async function boot3d(scroll: Scroll, slug: string | null): Promise<void> {
  const html = document.documentElement;
  const quality = await resolveQuality(params.tier);
  const renderer = await Renderer.create(quality.preset, params.debug);
  const hero = await HeroScene.create(quality.preset.shadows, quality.preset.tier === 'low');
  const { scene, camera } = hero;
  renderer.setCamera(camera);
  addEventListener('resize', () => hero.resize());
  scroll.onChange((p) => hero.setProgress(params.frame ? 0 : p));
  hero.update(0, 1);

  // Espelho de vendas: mesma cena, mesmo canvas, desenhada só no palco da seção (src/sales/SalesView.ts).
  const secEspelho = document.getElementById('espelho');
  const palco = document.querySelector<HTMLElement>('[data-espelho-palco]');
  const sales = secEspelho && palco ? new SalesView(scene, palco, hero.groundMaterial) : null;
  if (sales) html.classList.add('espelho-3d');
  const heroTrack = document.getElementById('hero-track') as HTMLElement;
  let modo: 'hero' | 'espelho' | null = null;
  const setModo = (m: 'hero' | 'espelho') => {
    if (m === modo) return;
    modo = m;
    hero.modo(m);
    sales?.ativo(m === 'espelho');
  };

  // FPS abaixo do alvo → DPR um degrau abaixo (src/core/Quality.ts). Fora das capturas e do ?tier= forçado.
  const g = governorFor(quality.preset.maxDpr, devicePixelRatio);
  const governor = params.frame || params.tier ? null : new FpsGovernor(g.target, g.steps, g.start, (d) => renderer.setDprCap(d));
  // `?perf` (ou ?debug): contadores para o `npm run perf` (quadros desenhados, draw calls do último quadro, DPR, modo).
  const stats = { frames: 0, calls: 0, dpr: renderer.dpr, modo: '' };
  if (params.perf) (window as { __mirante?: typeof stats }).__mirante = stats;
  const drew = (dt: number) => {
    governor?.sample(dt);
    if (!params.perf) return;
    stats.frames++;
    stats.calls = renderer.three.info.render.drawCalls;
    stats.dpr = renderer.dpr;
    stats.modo = modo ?? '';
  };

  const loop = new Loop(renderer.three);
  loop.add((dt, elapsed) => {
    scroll.raf(performance.now());
    // Só desenha o que está na tela: hero, espelho ou nada (as outras seções cobrem o canvas).
    if (sales && secEspelho) {
      const r = secEspelho.getBoundingClientRect();
      if (r.bottom > 0 && r.top < innerHeight) {
        if (modo !== 'espelho') governor?.reset();
        setModo('espelho');
        sales.render(renderer.three, dt);
        drew(dt);
        return;
      }
    }
    if (heroTrack.getBoundingClientRect().bottom <= 0 && modo === 'hero') return;
    if (modo !== 'hero') governor?.reset();
    setModo('hero');
    hero.update(params.frame ? 0 : elapsed, dt);
    renderer.three.render(scene, camera);
    drew(dt);
  });
  // Tour aberto = PSV renderizando: a torre para (nunca dois loops de render ao mesmo tempo).
  const hold = (open: boolean) => {
    loop.held = open;
    if (open) loop.pause();
    else {
      governor?.reset();
      loop.start();
    }
  };
  addEventListener('mirante:tour', (e) => hold((e as CustomEvent<{ open: boolean }>).detail.open));
  hold(html.classList.contains('tour-open'));

  html.dataset.tier = quality.preset.tier;
  // Primeiro quadro da torre pronto: o canvas entra por cima do pôster (sem fade nas capturas).
  if (params.frame) html.classList.add('no-fade');
  renderer.three.render(scene, camera);
  requestAnimationFrame(() => html.classList.add('gl-ready'));
  html.dataset.backend = renderer.backend;

  const info = `tier=${quality.preset.tier} (${quality.source}) · backend=${renderer.backend} · luz=${hero.baked ? 'assada' : 'tempo real'} · prospect=${slug ?? '-'}`;
  console.info(`[mirante] ${info}`);
  if (params.debug) {
    const el = document.getElementById('debug') as HTMLElement;
    el.textContent = `${info}${quality.detail ? `\n${quality.detail}` : ''}`;
    el.hidden = false;
  }

  if (params.frame) {
    const f = COVER_FRAMES.find((x) => x.id === params.frame);
    if (!f) console.warn(`[frames] ${params.frame} não existe`);
    else if (!f.ready) console.info(`[frames] ${f.id} (${f.name}) ainda não tem cena; capturando placeholder.`);
    // Frame do tour (F9/F10 com ?tour=): espera o TourApp avisar que os tiles em alta entraram.
    if (new URLSearchParams(location.search).has('tour')) {
      await new Promise<void>((res) => {
        if ('tourFrame' in html.dataset) return res();
        const mo = new MutationObserver(() => 'tourFrame' in html.dataset && (mo.disconnect(), res()));
        mo.observe(html, { attributes: true, attributeFilter: ['data-tour-frame'] });
      });
    }
  }
  requestAnimationFrame(() => requestAnimationFrame(() => (html.dataset.frameReady = '')));
}
