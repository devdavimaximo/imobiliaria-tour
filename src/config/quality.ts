/** Presets de qualidade por tier (orçamento de performance do CLAUDE.md). */
export type Tier = 'low' | 'mid' | 'high';

export interface QualityPreset {
  tier: Tier;
  /** DPR máximo (o real é min(devicePixelRatio, maxDpr)). */
  maxDpr: number;
  antialias: boolean;
  shadows: boolean;
  postProcessing: boolean;
  maxTextureSize: 1024 | 2048;
  /** Resolução máx. por face de cubo no tour (tiles de 512). */
  maxCubeFace: 1024 | 2048;
}

export const QUALITY_PRESETS: Record<Tier, QualityPreset> = {
  low: { tier: 'low', maxDpr: 1.5, antialias: false, shadows: false, postProcessing: false, maxTextureSize: 1024, maxCubeFace: 1024 },
  mid: { tier: 'mid', maxDpr: 1.5, antialias: true, shadows: false, postProcessing: true, maxTextureSize: 2048, maxCubeFace: 1024 },
  high: { tier: 'high', maxDpr: 2, antialias: true, shadows: true, postProcessing: true, maxTextureSize: 2048, maxCubeFace: 2048 },
};

/** Tier usado se a detecção falhar ou demorar demais. */
export const FALLBACK_TIER: Tier = 'mid';
/** Tempo máximo esperando a detect-gpu (ela busca benchmarks na rede). */
export const DETECT_TIMEOUT_MS = 2500;
