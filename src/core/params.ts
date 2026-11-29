import type { Tier } from '../config/quality';

/** Query params de dev: ?tier=low|mid|high, ?debug, ?perf, ?frame=F3. Lidos uma vez no boot. */
export interface DevParams {
  tier: Tier | null;
  /** Frame-capa (`?frame=F3`, ver config/frames.ts), ou null. */
  frame: string | null;
  debug: boolean;
  /** `?perf`: contadores de quadros/draw calls em window.__mirante para o `npm run perf` (sem o overlay nem os timestamps do ?debug). */
  perf: boolean;
}

function parse(search: string): DevParams {
  const q = new URLSearchParams(search);
  const rawTier = q.get('tier');
  const tier: Tier | null = rawTier === 'low' || rawTier === 'mid' || rawTier === 'high' ? rawTier : null;
  const rawFrame = q.get('frame');
  const frame = rawFrame && /^F\d{1,2}$/.test(rawFrame) ? rawFrame : null;
  return { tier, frame, debug: q.has('debug'), perf: q.has('perf') || q.has('debug') };
}

export const params: DevParams = parse(window.location.search);
