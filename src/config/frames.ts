/**
 * Frames-capa (PLAN.md §6). Fonte única: `tools/frames/frames.mjs` lê os ids daqui por regex
 * (manter id e name juntos, nessa ordem, numa linha). `?frame=F3` leva a página até o frame.
 */
export interface CoverFrame {
  id: string;
  name: string;
  /** true = já existe algo real para capturar (os demais saem como placeholder até a sessão deles). */
  ready: boolean;
  /**
   * Página de captura no lugar de `?frame=` (só dev). F3–F7: o panorama renderizado em tiles no mesmo PSV/zoom do
   * tour, até a M-12 ligar os renders ao tour; depois disso volta a ser `?frame=`.
   */
  pagina?: string;
}

export const COVER_FRAMES: CoverFrame[] = [
  { id: 'F1', name: 'Hero · torre na golden hour', ready: true },
  { id: 'F2', name: 'Espelho · andar 12 + planta + painel', ready: false },
  { id: 'F3', name: 'Tour 3Q · living de dia, vista média', pagina: 'proposta/panos.html?no=living&v=dia_media&yaw=0&pitch=-4', ready: true },
  { id: 'F4', name: 'Tour 3Q · sacada, vista alta', pagina: 'proposta/panos.html?no=sacada&v=dia_alta&yaw=0&pitch=-8', ready: true },
  { id: 'F5', name: 'Tour 3Q · sacada, vista baixa', pagina: 'proposta/panos.html?no=sacada&v=dia_baixa&yaw=0&pitch=-8', ready: true },
  { id: 'F6', name: 'Tour 3Q · living à noite', pagina: 'proposta/panos.html?no=living&v=noite_media&yaw=-48&pitch=-4', ready: true },
  { id: 'F7', name: 'Tour 2Q · suíte', pagina: 'proposta/panos.html?set=2q&no=suite&v=dia_media&yaw=-140&pitch=-8', ready: true },
  { id: 'F8', name: 'Condomínio · rooftop ao entardecer', pagina: 'proposta/panos.html?set=comum&no=rooftop&v=dia_unica&yaw=-70&pitch=-6', ready: true },
  { id: 'F9', name: 'Tour UI · planta + hotspot + lead', ready: false },
  { id: 'F10', name: 'Mobile · tour 390×844', ready: false },
];
