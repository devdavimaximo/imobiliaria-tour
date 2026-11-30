import Lenis from 'lenis';
import { gsap } from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';

gsap.registerPlugin(ScrollTrigger);

export type ProgressListener = (progress: number) => void;

/**
 * Lenis + ScrollTrigger (vindo do Casa Aurora). Expõe o progresso 0..1 de um trecho do scroll (`track`).
 * No Mirante o trecho é o hero (uma tela, foto parada); o resto do site rola normal.
 */
export class Scroll {
  readonly lenis: Lenis;
  private readonly trigger: ScrollTrigger;
  private readonly listeners = new Set<ProgressListener>();
  private _progress = 0;

  constructor(track: HTMLElement, lengthVh?: number) {
    if (lengthVh) track.style.height = `${lengthVh}vh`;

    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    // Toque usa a rolagem nativa (momentum do sistema); o Lenis só suaviza roda/trackpad.
    this.lenis = new Lenis({
      autoRaf: false,
      smoothWheel: !reduced,
      syncTouch: false,
      lerp: 0.075,
      wheelMultiplier: 0.9,
      touchMultiplier: 1,
    });

    this.lenis.on('scroll', ScrollTrigger.update);
    gsap.ticker.lagSmoothing(0);

    this.trigger = ScrollTrigger.create({
      trigger: track,
      start: 'top top',
      end: 'bottom bottom',
      onUpdate: (self) => this.setProgress(self.progress),
      onRefresh: (self) => this.setProgress(self.progress),
    });
  }

  /** Avança o Lenis no mesmo quadro do render (chamar do `Loop`, antes do `render()`). */
  raf(timeMs: number): void {
    this.lenis.raf(timeMs);
  }

  get progress(): number {
    return this._progress;
  }

  onChange(fn: ProgressListener): () => void {
    this.listeners.add(fn);
    fn(this._progress);
    return () => this.listeners.delete(fn);
  }

  /** Pausa/retoma o smooth scroll (o tour em tela cheia trava a página por baixo). */
  setPaused(paused: boolean): void {
    if (paused) this.lenis.stop();
    else this.lenis.start();
  }

  /** Recalcula posições. Chamar após fontes/imagens carregarem. */
  refresh(): void {
    ScrollTrigger.refresh();
  }

  private setProgress(p: number): void {
    if (p === this._progress) return;
    this._progress = p;
    for (const fn of this.listeners) fn(p);
  }

  dispose(): void {
    this.trigger.kill();
    this.lenis.destroy();
    this.listeners.clear();
  }
}
