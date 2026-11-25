/**
 * Frames-capa (PLAN.md §6). Fonte única: `tools/frames/frames.mjs` lê os ids daqui por regex
 * (manter id e name juntos, nessa ordem, numa linha). `?frame=F3` leva a página até o frame.
 */
export interface CoverFrame {
  id: string;
  name: string;
  /** true = já existe algo real para capturar (os demais saem como placeholder até a sessão deles). */
  ready: boolean;
}

export const COVER_FRAMES: CoverFrame[] = [
  { id: 'F1', name: 'Hero · torre na golden hour', ready: true },
  { id: 'F2', name: 'Espelho · andar 12 + planta + painel', ready: false },
  { id: 'F3', name: 'Tour 3Q · living de dia, vista média', ready: false },
  { id: 'F4', name: 'Tour 3Q · sacada, vista alta', ready: false },
  { id: 'F5', name: 'Tour 3Q · sacada, vista baixa', ready: false },
  { id: 'F6', name: 'Tour 3Q · living à noite', ready: false },
  { id: 'F7', name: 'Tour 2Q · suíte', ready: false },
  { id: 'F8', name: 'Condomínio · rooftop ao entardecer', ready: false },
  { id: 'F9', name: 'Tour UI · planta + hotspot + lead', ready: false },
  { id: 'F10', name: 'Mobile · tour 390×844', ready: false },
];
