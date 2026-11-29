import { getGPUTier } from 'detect-gpu';
import { DETECT_TIMEOUT_MS, FALLBACK_TIER, QUALITY_PRESETS, type QualityPreset, type Tier } from '../config/quality';

export interface QualityResult {
  preset: QualityPreset;
  source: 'override' | 'detect-gpu' | 'fallback';
  /** Detalhes da detecção (GPU, tier 0..3), para log em debug. */
  detail?: string;
}

/** detect-gpu 0..3 → low/mid/high. Mobile nunca passa de mid. */
function mapTier(gpuTier: number, isMobile: boolean): Tier {
  let t: Tier = gpuTier >= 3 ? 'high' : gpuTier === 2 ? 'mid' : 'low';
  if (isMobile && t === 'high') t = 'mid';
  return t;
}

function timeout(ms: number): Promise<never> {
  return new Promise((_, reject) => setTimeout(() => reject(new Error(`detect-gpu timeout ${ms}ms`)), ms));
}

/**
 * Downgrade em runtime (orçamento do CLAUDE.md: 60 no desktop, 30+ estável no celular). Mede o FPS dos quadros que
 * realmente desenham em janelas de ~2 s; abaixo do alvo, baixa o DPR um degrau. Nunca sobe de volta (subir e descer
 * piscaria a nitidez). `reset()` descarta a janela atual (troca de modo, volta do tour: o primeiro segundo compila e
 * sobe textura, não é o FPS de regime).
 */
export class FpsGovernor {
  private acc = 0;
  private n = 0;
  private skip = 30;

  constructor(
    private readonly target: number,
    private readonly steps: number[],
    private current: number,
    private readonly apply: (dpr: number) => void,
  ) {}

  get dpr(): number {
    return this.current;
  }

  sample(dt: number): void {
    if (dt <= 0) return;
    if (this.skip > 0) {
      this.skip--;
      return;
    }
    this.acc += dt;
    this.n++;
    if (this.acc < 2) return;
    const fps = this.n / this.acc;
    this.acc = 0;
    this.n = 0;
    if (fps >= this.target) return;
    const next = this.steps.find((s) => s < this.current - 0.01);
    if (next === undefined) return;
    console.info(`[mirante] ${fps.toFixed(0)} fps < ${this.target}: DPR ${this.current} → ${next}`);
    this.current = next;
    this.apply(next);
    this.reset();
  }

  reset(): void {
    this.acc = 0;
    this.n = 0;
    this.skip = 30;
  }
}

/** Alvo e degraus de DPR do governador: celular segura 30+, desktop 60 (com folga para o vsync). Piso = DPR 1. */
export function governorFor(maxDpr: number, devicePixelRatio: number): { target: number; steps: number[]; start: number } {
  const coarse = matchMedia('(pointer: coarse)').matches;
  const start = Math.min(devicePixelRatio || 1, maxDpr);
  const steps = [1.75, 1.5, 1.25, 1].filter((s) => s < start - 0.01);
  return { target: coarse ? 28 : 50, steps, start };
}

/** Resolve o tier de qualidade. `override` (de ?tier=) vence sempre. */
export async function resolveQuality(override: Tier | null): Promise<QualityResult> {
  if (override) return { preset: QUALITY_PRESETS[override], source: 'override' };

  try {
    const r = await Promise.race([getGPUTier(), timeout(DETECT_TIMEOUT_MS)]);
    const tier = mapTier(r.tier, r.isMobile ?? false);
    return {
      preset: QUALITY_PRESETS[tier],
      source: 'detect-gpu',
      detail: `gpu="${r.gpu ?? '?'}" tier=${r.tier} type=${r.type} mobile=${r.isMobile ?? false} fps=${r.fps ?? '?'}`,
    };
  } catch (err) {
    return { preset: QUALITY_PRESETS[FALLBACK_TIER], source: 'fallback', detail: String(err) };
  }
}
