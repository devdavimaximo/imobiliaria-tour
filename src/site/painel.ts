import { listaEventos, onEventos, type Evento } from '../core/analytics';
import emp from '../data/empreendimento.json';
import { FAIXAS } from '../sales/unidades';
import { tipologia } from './tipologias';

/**
 * Quarta parede (PLAN §8): "o que o painel de vendas registrou nesta visita". Só os eventos desta sessão, de verdade
 * (nada inventado nem somado de outros visitantes): unidades abertas, filtros, tempo por ambiente no tour, vistas
 * trocadas, modo guiado, lead. É a prova do argumento do analytics feita com o que o próprio prospect acabou de fazer.
 */
const tempo = (s: number) => (s < 60 ? `${s} s` : `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ''}`);
const faixaNome = (id: unknown) => FAIXAS.find((f) => f.id === id)?.nome.replace('Vista ', 'vista ') ?? String(id);
const andarDaVariante = (v: unknown) => {
  const f = FAIXAS.find((x) => typeof v === 'string' && v.endsWith(`_${x.id}`));
  return f ? f.andarTour : null;
};

function filtroNome(e: Evento): string | null {
  const { campo, valor } = e.props;
  if (valor === 'todas' || valor === 'false') return null;
  if (campo === 'soDisponiveis') return 'só disponíveis';
  if (campo === 'faixa') return faixaNome(valor);
  if (campo === 'tipologia') return tipologia(String(valor))?.nome ?? String(valor);
  if (campo === 'orientacao') return `face ${valor}`;
  return null;
}

export function linhasPainel(evs: readonly Evento[] = listaEventos()): { k: string; v: string }[] {
  const out: { k: string; v: string }[] = [];
  const de = (n: string) => evs.filter((e) => e.nome === n);

  const unidades = [...new Set(de('unidade_aberta').map((e) => String(e.props.unidade)))];
  if (unidades.length) out.push({ k: unidades.length > 1 ? 'Unidades abertas' : 'Unidade aberta', v: unidades.join(', ') });

  const filtros = [...new Set(de('filtro').map(filtroNome).filter((x): x is string => !!x))];
  if (filtros.length) out.push({ k: 'Filtros usados', v: filtros.join(', ') });

  // Tempo por ambiente (somado entre variantes), do que mais prendeu para o que menos; andares vistos em cada um.
  const amb = new Map<string, { nome: string; s: number; andares: Set<number> }>();
  for (const e of de('tour_no')) {
    const k = `${e.props.conjunto}/${e.props.no}`;
    const a = amb.get(k) ?? { nome: String(e.props.nome ?? e.props.no), s: 0, andares: new Set<number>() };
    a.s += Number(e.props.segundos) || 0;
    const andar = andarDaVariante(e.props.variante);
    if (andar) a.andares.add(andar);
    amb.set(k, a);
  }
  if (amb.size) {
    const tot = [...amb.values()].reduce((t, a) => t + a.s, 0);
    const top = [...amb.values()].sort((a, b) => b.s - a.s).slice(0, 4);
    const txt = top.map((a) => `${a.nome} ${tempo(a.s)}${a.andares.size > 1 ? ` (andares ${[...a.andares].sort((x, y) => x - y).join(', ')})` : ''}`).join(' · ');
    out.push({ k: 'Tempo no tour', v: `${tempo(tot)} no total: ${txt}${amb.size > top.length ? ' …' : ''}` });
  }

  const trocas = de('vista_trocada').filter((e) => !e.props.guiado);
  if (trocas.length) {
    const faixas = trocas.filter((e) => e.props.faixa !== e.props.deFaixa).length;
    const horas = trocas.length - faixas;
    const partes = [faixas && `${faixas}× o andar da vista`, horas && `${horas}× dia/noite`].filter(Boolean);
    out.push({ k: 'Trocou', v: partes.join(', ') });
  }

  const guiado = de('tour_guiado').length;
  if (guiado) out.push({ k: 'Tour guiado', v: de('tour_guiado_fim').length ? 'assistiu até o fim' : 'começou, depois seguiu por conta' });

  const leads = de('lead_enviado');
  if (leads.length) {
    const l = leads.at(-1)!;
    const onde = l.props.origem === 'tour' ? 'de dentro do tour' : l.props.via === 'espelho' ? 'pelo painel da unidade' : 'pelo formulário';
    out.push({ k: 'Lead', v: `enviado ${onde}${l.props.unidade ? `, unidade ${l.props.unidade}` : ''}` });
  }
  return out;
}

const h = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string) => {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
};

export function initPainel(el: HTMLElement): void {
  const qp = emp.quartaParede;
  const draw = () => {
    const linhas = linhasPainel();
    el.hidden = !linhas.length;
    if (!linhas.length) return el.replaceChildren();
    const dl = h('dl');
    dl.append(...linhas.map(({ k, v }) => {
      const d = h('div');
      d.append(h('dt', '', k), h('dd', '', v));
      return d;
    }));
    el.replaceChildren(h('p', 'pitch__vlbl', qp.painelTitulo), dl, h('p', '', qp.painelNota));
  };
  draw();
  // Os eventos chegam em rajada (tempo do nó ao fechar o tour, filtros): um redesenho por quadro basta.
  let raf = 0;
  onEventos(() => {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(draw);
  });
}
