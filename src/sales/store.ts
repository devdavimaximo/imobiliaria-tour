import { FINAIS, UNIDADES, ANDARES, indiceFachada, unidade, type Orientacao, type Unidade } from './unidades';

/**
 * Estado do espelho de vendas, compartilhado entre a interface HTML (`Espelho.ts`, bundle principal) e a torre 3D
 * (`SalesView.ts`, chunk do 3D). Um dono só: quem muda chama `set`, todo mundo reage pelo `subscribe`.
 */
export interface Filtros {
  tipologia: string | null;
  faixa: string | null;
  orientacao: Orientacao | null;
  soDisponiveis: boolean;
}
export interface EspelhoState {
  /** Andar fixado (clique na torre ou no elevador). */
  andar: number | null;
  /** Andar sob o mouse/foco (torre ou elevador). */
  hover: number | null;
  /** Unidade aberta no painel. */
  unidade: string | null;
  filtros: Filtros;
}

type Listener = (s: EspelhoState) => void;

const state: EspelhoState = {
  andar: null,
  hover: null,
  unidade: null,
  filtros: { tipologia: null, faixa: null, orientacao: null, soDisponiveis: false },
};
const listeners = new Set<Listener>();

export const espelho = {
  get: () => state,
  set(patch: Partial<EspelhoState>): void {
    let changed = false;
    for (const k of Object.keys(patch) as (keyof EspelhoState)[]) {
      if (state[k] !== patch[k]) {
        (state as unknown as Record<string, unknown>)[k] = patch[k];
        changed = true;
      }
    }
    if (changed) for (const fn of listeners) fn(state);
  },
  subscribe(fn: Listener): () => void {
    listeners.add(fn);
    fn(state);
    return () => listeners.delete(fn);
  },
};

/** A unidade passa nos filtros? (`soDisponiveis` só deixa passar as disponíveis.) */
export function confere(u: Unidade, f: Filtros = state.filtros): boolean {
  return (
    (!f.tipologia || u.tipologia.id === f.tipologia) &&
    (!f.faixa || u.faixa.id === f.faixa) &&
    (!f.orientacao || u.orientacao.includes(f.orientacao)) &&
    (!f.soDisponiveis || u.status === 'disponivel')
  );
}

/**
 * Janelas acesas na torre: 1 = disponível e dentro dos filtros. Vetor (andar de baixo para cima × final), o mesmo
 * layout do `uniformArray` do shader da fachada.
 */
export function acesas(s: EspelhoState = state): number[] {
  const out = new Array<number>(ANDARES.length * FINAIS.length).fill(0);
  for (const u of UNIDADES) if (u.status === 'disponivel' && confere(u, s.filtros)) out[indiceFachada(u)] = 1;
  return out;
}

export const unidadeAtual = () => unidade(state.unidade);
