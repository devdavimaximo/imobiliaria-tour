import { params } from './core/params';
import { resolveQuality } from './core/Quality';
import { Renderer } from './core/Renderer';
import { Loop } from './core/Loop';
import type { Scroll } from './core/Scroll';
import { COVER_FRAMES } from './config/frames';
import { HeroScene } from './tower/HeroScene';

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

  const loop = new Loop(renderer.three);
  loop.add((dt, elapsed) => {
    scroll.raf(performance.now());
    hero.update(params.frame ? 0 : elapsed, dt);
    renderer.three.render(scene, camera);
  });
  // Tour aberto = PSV renderizando: a torre para (nunca dois loops de render ao mesmo tempo).
  const hold = (open: boolean) => {
    loop.held = open;
    if (open) loop.pause();
    else loop.start();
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
