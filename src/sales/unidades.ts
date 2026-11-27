import dados from '../data/unidades.json';
import torre from '../data/torre.json';
import emp from '../data/empreendimento.json';
import { TIPOLOGIAS, type Tipologia } from '../site/tipologias';

/**
 * Unidades do espelho de vendas. Só o status vem de `unidades.json`; o resto é derivado (regra de ouro 1):
 * tipologia pelos finais de `tipologias.json`, área pela planta, quina/vista/sol de `torre.json`, faixa de
 * `empreendimento.json`. Número = andar + final ("1204" = 12º andar, final 04).
 */
export type Status = 'disponivel' | 'reservado' | 'vendido';
export type Orientacao = 'norte' | 'sul' | 'leste' | 'oeste';
export interface Faixa { id: 'baixa' | 'media' | 'alta'; nome: string; andares: number[]; andarTour: number }

export interface Unidade {
  id: string;
  andar: number;
  final: string;
  /** Índice do final (0..3, na ordem de torre.json) — o mesmo do shader da fachada. */
  fi: number;
  status: Status;
  tipologia: Tipologia;
  faixa: Faixa;
  quina: string;
  vista: string;
  orientacao: Orientacao[];
  sol: string;
  sx: number;
  sz: number;
}

export const FAIXAS = emp.faixasDeVista as Faixa[];
export const PRIMEIRO = torre.massa.primeiroTipo;
export const ULTIMO = torre.massa.ultimoTipo;
export const ANDARES = Array.from({ length: ULTIMO - PRIMEIRO + 1 }, (_, i) => ULTIMO - i); // de cima para baixo
export const FINAIS = torre.unidades.map((u) => u.final);
export const ORIENTACOES: Orientacao[] = ['norte', 'leste', 'sul', 'oeste'];

export const STATUS_NOME: Record<Status, string> = { disponivel: 'Disponível', reservado: 'Reservado', vendido: 'Vendido' };

export const faixaDoAndar = (a: number) => FAIXAS.find((f) => a >= f.andares[0]! && a <= f.andares[1]!)!;
export const numero = (andar: number, final: string) => `${andar}${final}`;

const status = dados.status as Record<string, Status[]>;
export const UNIDADES: Unidade[] = ANDARES.flatMap((andar) =>
  torre.unidades.map((q, fi) => {
    const tipologia = TIPOLOGIAS.find((t) => t.finais.includes(q.final))!;
    return {
      id: numero(andar, q.final),
      andar,
      final: q.final,
      fi,
      status: status[String(andar)]?.[fi] ?? 'vendido',
      tipologia,
      faixa: faixaDoAndar(andar),
      quina: q.quina,
      vista: q.vista,
      orientacao: q.orientacao as Orientacao[],
      sol: q.sol,
      sx: q.sx,
      sz: q.sz,
    };
  }),
);

export const unidade = (id: string | null | undefined) => (id ? UNIDADES.find((u) => u.id === id) : undefined);
export const doAndar = (andar: number) => UNIDADES.filter((u) => u.andar === andar);

/** Índice no vetor da fachada (andar de baixo para cima × final): o mesmo do `uniformArray` do shader. */
export const indiceFachada = (u: Pick<Unidade, 'andar' | 'fi'>) => (u.andar - PRIMEIRO) * FINAIS.length + u.fi;
