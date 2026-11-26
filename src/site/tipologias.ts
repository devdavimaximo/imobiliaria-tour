import dados from '../data/tipologias.json';
import { areasPlanta, type Planta } from './plantaSvg';

/**
 * Tipologias com as áreas CALCULADAS da planta (`tipologias.json` é a fonte única; nenhum m² é digitado).
 * `privativa` arredondada para o inteiro, como se anuncia; `interna`/`sacada` com uma casa.
 */
export interface Tipologia {
  id: string;
  nome: string;
  suites: number;
  destaque: string;
  finais: string[];
  resumo: string[];
  planta: Planta;
  area: { interna: number; sacada: number; privativa: number };
}

export const TIPOLOGIAS: Tipologia[] = dados.tipologias.map((t) => {
  const planta = t.planta as unknown as Planta;
  const a = areasPlanta(planta);
  return { ...t, planta, area: { interna: +a.interna.toFixed(1), sacada: +a.sacada.toFixed(1), privativa: Math.round(a.privativa) } };
});

export const tipologia = (id: string) => TIPOLOGIAS.find((t) => t.id === id);
export const PE_DIREITO = dados.peDireito;
export const ALTURA_OLHO = dados.alturaOlho;
