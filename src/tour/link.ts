/**
 * Deep link do tour (regra de ouro 3): `?tour=3q&no=living&yaw=35&pitch=-4`.
 * Leve, fica no bundle principal; o PSV só baixa quando o tour abre.
 */
export interface TourState {
  tour: string;
  no: string | null;
  /** graus; null = direção inicial do nó */
  yaw: number | null;
  pitch: number | null;
}

const num = (v: string | null): number | null => {
  if (v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export function readTourState(search = location.search): TourState | null {
  const q = new URLSearchParams(search);
  const tour = q.get('tour');
  if (!tour || !/^[a-z0-9_-]{1,24}$/.test(tour)) return null;
  const no = q.get('no');
  return { tour, no: no && /^[a-z0-9_-]{1,32}$/.test(no) ? no : null, yaw: num(q.get('yaw')), pitch: num(q.get('pitch')) };
}

/** Grava o estado na URL sem criar entrada de histórico; `null` remove os parâmetros do tour. */
export function writeTourState(s: TourState | null): void {
  const q = new URLSearchParams(location.search);
  for (const k of ['tour', 'no', 'yaw', 'pitch']) q.delete(k);
  if (s) {
    q.set('tour', s.tour);
    if (s.no) q.set('no', s.no);
    if (s.yaw !== null) q.set('yaw', String(Math.round(s.yaw)));
    if (s.pitch !== null) q.set('pitch', String(Math.round(s.pitch)));
  }
  const qs = q.toString();
  history.replaceState(history.state, '', `${location.pathname}${qs ? `?${qs}` : ''}${location.hash}`);
}
