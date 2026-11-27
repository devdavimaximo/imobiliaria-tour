/**
 * Deep link do tour (regra de ouro 3): `?tour=3q&no=living&faixa=alta&hora=noite&yaw=35&pitch=-4[&unidade=1204]`.
 * Leve, fica no bundle principal; o PSV só baixa quando o tour abre.
 */
export type Faixa = 'baixa' | 'media' | 'alta';
export type Hora = 'dia' | 'noite';
export interface TourState {
  tour: string;
  no: string | null;
  /** graus; null = direção inicial do nó */
  yaw: number | null;
  pitch: number | null;
  /** faixa de vista (andar 5 / 11 / 17); null = a da unidade, ou a média */
  faixa?: Faixa | null;
  hora?: Hora | null;
  /** unidade de onde o tour foi aberto (espelho de vendas, M-13), ex.: "1204" */
  unidade?: string | null;
}

const num = (v: string | null): number | null => {
  if (v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const FAIXAS: Faixa[] = ['baixa', 'media', 'alta'];

export function readTourState(search = location.search): TourState | null {
  const q = new URLSearchParams(search);
  const tour = q.get('tour');
  if (!tour || !/^[a-z0-9_-]{1,24}$/.test(tour)) return null;
  const no = q.get('no');
  const faixa = q.get('faixa') as Faixa | null;
  const hora = q.get('hora');
  const unidade = q.get('unidade');
  return {
    tour,
    no: no && /^[a-z0-9_-]{1,32}$/.test(no) ? no : null,
    yaw: num(q.get('yaw')),
    pitch: num(q.get('pitch')),
    faixa: faixa && FAIXAS.includes(faixa) ? faixa : null,
    hora: hora === 'dia' || hora === 'noite' ? hora : null,
    unidade: unidade && /^\d{3,4}$/.test(unidade) ? unidade : null,
  };
}

/** Grava o estado na URL sem criar entrada de histórico; `null` remove os parâmetros do tour. */
export function writeTourState(s: TourState | null): void {
  const q = new URLSearchParams(location.search);
  for (const k of ['tour', 'no', 'yaw', 'pitch', 'faixa', 'hora', 'unidade']) q.delete(k);
  if (s) {
    q.set('tour', s.tour);
    if (s.no) q.set('no', s.no);
    if (s.faixa) q.set('faixa', s.faixa);
    if (s.hora) q.set('hora', s.hora);
    if (s.unidade) q.set('unidade', s.unidade);
    if (s.yaw !== null) q.set('yaw', String(Math.round(s.yaw)));
    if (s.pitch !== null) q.set('pitch', String(Math.round(s.pitch)));
  }
  const qs = q.toString();
  history.replaceState(history.state, '', `${location.pathname}${qs ? `?${qs}` : ''}${location.hash}`);
}
