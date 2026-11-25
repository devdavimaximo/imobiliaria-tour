import type { WebGPURenderer } from 'three/webgpu';

export type FrameCallback = (dt: number, elapsed: number) => void;

/** dt máximo por frame (s): evita saltos depois de travadas. */
const MAX_DT = 1 / 15;

/**
 * Único loop da aplicação, sobre `renderer.setAnimationLoop`.
 * Pausa com a aba oculta e zera o delta ao voltar.
 */
export class Loop {
  private readonly renderer: WebGPURenderer;
  private readonly callbacks = new Set<FrameCallback>();
  private last = -1;
  private elapsed = 0;
  private running = false;
  private readonly onVisibility = (): void => {
    if (document.hidden) this.pause();
    else this.start();
  };

  constructor(renderer: WebGPURenderer) {
    this.renderer = renderer;
    document.addEventListener('visibilitychange', this.onVisibility);
  }

  add(cb: FrameCallback): () => void {
    this.callbacks.add(cb);
    return () => this.callbacks.delete(cb);
  }

  /** true = algo de fora (o tour) segurou o loop: nem a volta da aba religa. */
  held = false;

  start(): void {
    if (this.running || this.held || document.hidden) return;
    this.running = true;
    this.last = -1;
    this.renderer.setAnimationLoop((time: number) => this.tick(time));
  }

  pause(): void {
    if (!this.running) return;
    this.running = false;
    this.renderer.setAnimationLoop(null);
  }

  get isRunning(): boolean {
    return this.running;
  }

  private tick(timeMs: number): void {
    const dt = this.last < 0 ? 0 : Math.min((timeMs - this.last) / 1000, MAX_DT);
    this.last = timeMs;
    this.elapsed += dt;
    for (const cb of this.callbacks) cb(dt, this.elapsed);
  }

  dispose(): void {
    this.pause();
    this.callbacks.clear();
    document.removeEventListener('visibilitychange', this.onVisibility);
  }
}
