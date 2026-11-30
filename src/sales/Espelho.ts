import type { Scroll } from '../core/Scroll';
import { track } from '../core/analytics';
import { params } from '../core/params';
import tourData from '../data/tour.json';
import { fmtM2, plantaFrame, plantaSVG, rot, sacadaQuina, type Planta } from '../site/plantaSvg';
import { TIPOLOGIAS } from '../site/tipologias';
import { prefetchTour } from '../tour/open';
import { confere, espelho, type EspelhoState, type Filtros } from './store';
import {
  ANDARES, FAIXAS, ORIENTACOES, STATUS_NOME, UNIDADES, doAndar, faixaDoAndar, unidade, type Orientacao, type Unidade,
} from './unidades';

/**
 * Espelho de vendas, parte HTML (PLAN §4.3): filtros, elevador de andares, planta do pavimento com o status das 4
 * unidades e o painel da unidade com os três caminhos (tour, vista do andar, atendimento). A torre 3D
 * (`SalesView`, chunk do 3D) lê e escreve o mesmo estado (`store.ts`); sem 3D, o elevador faz tudo.
 * Deep link: `?andar=12` ou `?unidade=1204` (regra de ouro 3).
 */
type Attrs = Record<string, string>;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string, attrs?: Attrs): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  if (attrs) for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}
const SVGNS = 'http://www.w3.org/2000/svg';
function s(tag: string, attrs: Attrs): SVGElement {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}
const ord = (n: number) => `${n}º`;
const cap = (t: string) => t[0]!.toUpperCase() + t.slice(1);
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const tourDe = (u: Unidade) => tourData.conjuntos.find((c) => c.tipologia === u.tipologia.id)?.id ?? null;
const disponivel = (u: Unidade) => u.status === 'disponivel';

export function initEspelho(scroll: Scroll): void {
  const root = document.getElementById('espelho');
  const palco = root?.querySelector<HTMLElement>('[data-espelho-palco]');
  if (!root || !palco) return;

  const elev = palco.querySelector<HTMLElement>('[data-render="elevador"]')!;
  const tip = palco.querySelector<HTMLElement>('[data-espelho-tip]')!;
  const filtrosEl = root.querySelector<HTMLElement>('[data-render="filtros"]')!;
  const conta = root.querySelector<HTMLElement>('[data-espelho-conta]')!;
  const andarT = root.querySelector<HTMLElement>('[data-espelho-andar]')!;
  const andarSub = root.querySelector<HTMLElement>('[data-espelho-andar-sub]')!;
  const plantaEl = root.querySelector<HTMLElement>('[data-render="pavimento"]')!;
  const card = root.querySelector<HTMLElement>('[data-espelho-unidade]')!;
  /** Enquanto lê o deep link do carregamento, não reescreve a URL. */
  let restaurando = true;

  // ------------------------------------------------------------------ elevador (andares por faixa de vista)
  const botoesAndar = new Map<number, HTMLButtonElement>();
  for (const f of [...FAIXAS].reverse()) {
    const g = h('div', 'elev__faixa', undefined, { role: 'group', 'aria-label': `${f.nome}, andares ${f.andares[0]} a ${f.andares[1]}` });
    g.append(h('span', 'elev__lbl', f.nome.replace('Vista ', ''), { 'aria-hidden': 'true' }));
    for (const a of ANDARES.filter((x) => x >= f.andares[0]! && x <= f.andares[1]!)) {
      const b = h('button', 'elev__b', undefined, { type: 'button' });
      b.append(h('span', 'elev__n', String(a)), h('i', 'elev__dot', undefined, { 'aria-hidden': 'true' }));
      b.addEventListener('click', () => escolherAndar(a));
      b.addEventListener('pointerenter', (e) => e.pointerType === 'mouse' && espelho.set({ hover: a }));
      b.addEventListener('pointerleave', (e) => e.pointerType === 'mouse' && espelho.set({ hover: null }));
      b.addEventListener('focus', () => espelho.set({ hover: a }));
      b.addEventListener('blur', () => espelho.set({ hover: null }));
      botoesAndar.set(a, b);
      g.append(b);
    }
    elev.append(g);
  }
  // Setas no elevador (teclado): sobe/desce um andar.
  elev.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    const atual = espelho.get().andar ?? 12;
    const prox = Math.min(ANDARES[0]!, Math.max(ANDARES.at(-1)!, atual + (e.key === 'ArrowUp' ? 1 : -1)));
    escolherAndar(prox);
    botoesAndar.get(prox)?.focus();
  });

  // ------------------------------------------------------------------ filtros
  type Grupo = { k: keyof Filtros; nome: string; ops: [string | null, string][] };
  const grupos: Grupo[] = [
    { k: 'tipologia', nome: 'Tipologia', ops: [[null, 'Todas'], ...[...TIPOLOGIAS].sort((a, b) => a.area.privativa - b.area.privativa).map((t) => [t.id, t.nome.replace('dormitórios', 'dorm.')] as [string, string])] },
    { k: 'faixa', nome: 'Vista', ops: [[null, 'Todas'], ...FAIXAS.map((f) => [f.id, cap(f.nome.replace('Vista ', ''))] as [string, string])] },
    { k: 'orientacao', nome: 'Orientação', ops: [[null, 'Todas'], ...ORIENTACOES.map((o) => [o, o[0]!.toUpperCase() + o.slice(1)] as [string, string])] },
  ];
  const chips: { k: keyof Filtros; v: string | null; b: HTMLButtonElement }[] = [];
  for (const g of grupos) {
    const row = h('div', 'filt', undefined, { role: 'group', 'aria-label': g.nome });
    row.append(h('span', 'filt__lbl', g.nome));
    const ops = h('div', 'filt__ops');
    for (const [v, nome] of g.ops) {
      const b = h('button', 'chip', nome, { type: 'button' });
      b.addEventListener('click', () => espelho.set({ filtros: { ...espelho.get().filtros, [g.k]: v as Orientacao | null } }));
      chips.push({ k: g.k, v, b });
      ops.append(b);
    }
    row.append(ops);
    filtrosEl.append(row);
  }
  const soDisp = h('button', 'chip chip--switch', 'Só disponíveis', { type: 'button', role: 'switch' });
  soDisp.addEventListener('click', () => espelho.set({ filtros: { ...espelho.get().filtros, soDisponiveis: !espelho.get().filtros.soDisponiveis } }));
  const limpar = h('button', 'filt__clear', 'Limpar filtros', { type: 'button' });
  limpar.addEventListener('click', () => espelho.set({ filtros: { tipologia: null, faixa: null, orientacao: null, soDisponiveis: false } }));
  const rowSw = h('div', 'filt filt--end');
  rowSw.append(soDisp, limpar);
  filtrosEl.append(rowSw);

  // ------------------------------------------------------------------ planta do pavimento
  const plantas = new Map<string, Planta>();
  for (const t of TIPOLOGIAS) {
    plantas.set(t.planta.final, t.planta);
    const g = rot(t.planta, -1);
    plantas.set(g.final, g);
  }
  const tipos = TIPOLOGIAS.map((t) => t.planta);
  const fr = plantaFrame(tipos, { pavimento: true });
  const doc = new DOMParser().parseFromString(plantaSVG(tipos, { pavimento: true, rotulos: false }), 'image/svg+xml');
  const base = document.importNode(doc.documentElement, true) as unknown as SVGSVGElement;
  base.setAttribute('aria-hidden', 'true');
  const over = s('svg', { viewBox: `0 0 ${fr.W} ${fr.H}`, class: 'pav__over', role: 'group', 'aria-label': 'Unidades do andar' }) as SVGSVGElement;
  const unidadesSvg = new Map<string, SVGGElement>();
  const n2 = (v: number) => String(+v.toFixed(2));
  for (const q of UNIDADES.filter((u) => u.andar === ANDARES[0])) {
    const p = plantas.get(q.final)!;
    const g = s('g', { class: 'pav__u', tabindex: '0', role: 'button', 'data-final': q.final }) as SVGGElement;
    const fill = s('g', { class: 'pav__fill' });
    for (const a of p.ambientes) for (const r of a.rects) {
      const [x0, y0] = fr.T(r[0], r[3]), [x1, y1] = fr.T(r[2], r[1]);
      fill.append(s('rect', { x: n2(x0), y: n2(y0), width: n2(x1 - x0), height: n2(y1 - y0) }));
    }
    fill.append(s('polygon', { points: sacadaQuina(q.sx, q.sz).poly.map(([x, z]) => fr.T(x, z).map(n2).join(',')).join(' ') }));
    // Rótulo no centro da caixa dos ambientes da unidade.
    const xs = p.ambientes.flatMap((a) => a.rects.flatMap((r) => [r[0], r[2]])), zs = p.ambientes.flatMap((a) => a.rects.flatMap((r) => [r[1], r[3]]));
    const [cx, cy] = fr.T((Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...zs) + Math.max(...zs)) / 2);
    const num = s('text', { class: 'pav__num', x: n2(cx), y: n2(cy - 4), 'text-anchor': 'middle' });
    const st = s('text', { class: 'pav__st', x: n2(cx), y: n2(cy + 0.95 * fr.s), 'text-anchor': 'middle' });
    g.append(fill, num, st);
    const abrir = () => {
      const a = espelho.get().andar;
      if (a !== null) escolherUnidade(`${a}${q.final}`, g);
    };
    g.addEventListener('click', abrir);
    g.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        abrir();
      }
    });
    unidadesSvg.set(q.final, g);
    over.append(g);
  }
  const wrapPl = h('div', 'pav__draw');
  wrapPl.append(base, over);
  plantaEl.append(wrapPl);

  // ------------------------------------------------------------------ ações
  function escolherAndar(a: number): void {
    const s0 = espelho.get();
    espelho.set({ andar: a, unidade: s0.unidade && unidade(s0.unidade)?.andar === a ? s0.unidade : null });
  }
  let opener: HTMLElement | SVGElement | null = null;
  function escolherUnidade(id: string, from: HTMLElement | SVGElement | null): void {
    const u = unidade(id);
    if (!u) return;
    opener = from;
    espelho.set({ andar: u.andar, unidade: u.id });
    const t = tourDe(u);
    if (t) prefetchTour(t, ['living', 'sacada'], u.faixa.id);
    if (from && matchMedia('(max-width: 900px)').matches) card.scrollIntoView({ behavior: reduced() ? 'auto' : 'smooth', block: 'nearest' });
  }

  // ------------------------------------------------------------------ painel da unidade
  const fechar = () => {
    espelho.set({ unidade: null });
    (opener as HTMLElement | null)?.focus?.({ preventScroll: true });
  };
  function renderCard(u: Unidade | undefined): void {
    card.hidden = !u;
    card.replaceChildren();
    if (!u) return;
    const t = u.tipologia;
    const head = h('header', 'unid__head');
    head.append(h('p', 'eyebrow', `Final ${u.final} · ${u.quina}`), h('h3', 'unid__t', `Apartamento ${u.id}`), h('span', `pill pill--${u.status}`, STATUS_NOME[u.status]));
    const x = h('button', 'unid__x', undefined, { type: 'button', 'aria-label': 'Fechar a unidade' });
    x.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="1.6" fill="none"/></svg>';
    x.addEventListener('click', fechar);
    head.append(x);

    const dl = h('dl', 'unid__dl');
    const linhas: [string, string][] = [
      ['Tipologia', `${t.nome} · ${t.suites} suíte`],
      ['Área privativa', `${t.area.privativa} m²`],
      ['Andar', `${ord(u.andar)} · ${u.faixa.nome.toLowerCase()}`],
      ['Vista', u.vista[0]!.toUpperCase() + u.vista.slice(1)],
      ['Posição solar', u.sol],
      ['Valor', 'Sob consulta'],
    ];
    for (const [k, v] of linhas) {
      const d = h('div');
      const dd = h('dd', '', v);
      if (k === 'Área privativa') dd.append(h('small', '', `${fmtM2(t.area.interna)} internos + ${fmtM2(t.area.sacada)} de sacada`));
      d.append(h('dt', '', k), dd);
      dl.append(d);
    }

    const acts = h('div', 'unid__acts');
    const tour = tourDe(u);
    const go = (no: string, b: HTMLElement) =>
      tour && dispatchEvent(new CustomEvent('mirante:abrir-tour', { detail: { tour, no, unidade: u.id, opener: b } }));
    const bTour = h('button', 'btn btn--solid', u.status === 'vendido' ? 'Conhecer esta planta no tour' : 'Fazer o tour deste apartamento', { type: 'button' });
    const bVista = h('button', 'btn btn--line', 'Ver a vista deste andar', { type: 'button' });
    const bLead = h('button', 'btn btn--line', u.status === 'vendido' ? 'Quero uma unidade parecida' : 'Quero atendimento para esta unidade', { type: 'button' });
    bTour.addEventListener('click', () => go('living', bTour));
    bVista.addEventListener('click', () => go('sacada', bVista));
    // Pré-carga no primeiro sinal de intenção (o clique abre em < 1 s).
    for (const b of [bTour, bVista]) b.addEventListener('pointerenter', () => tour && prefetchTour(tour, ['living', 'sacada'], u.faixa.id), { once: true });
    bTour.disabled = bVista.disabled = !tour;
    bLead.addEventListener('click', () =>
      dispatchEvent(new CustomEvent('mirante:lead', { detail: { origem: 'espelho', unidade: u.id } })),
    );
    acts.append(bTour, bVista, bLead);
    const nota = h('p', 'note unid__nota', `No tour, a ${u.faixa.nome.toLowerCase()} é mostrada do ${ord(u.faixa.andarTour)} andar. Valores com o consultor.`);
    card.append(head, dl, acts, nota);
  }

  // ------------------------------------------------------------------ estado → tela
  const total = UNIDADES.filter(disponivel).length;
  let ultimoCard: string | null | undefined;
  espelho.subscribe((st: EspelhoState) => {
    const f = st.filtros;
    for (const c of chips) c.b.setAttribute('aria-pressed', String(f[c.k] === c.v));
    soDisp.setAttribute('aria-checked', String(f.soDisponiveis));
    const filtrando = !!(f.tipologia || f.faixa || f.orientacao || f.soDisponiveis);
    limpar.hidden = !filtrando;
    const achadas = UNIDADES.filter((u) => disponivel(u) && confere(u, f)).length;
    conta.textContent = filtrando
      ? `${achadas} de ${total} unidades disponíveis com esses filtros`
      : `${total} de ${UNIDADES.length} unidades disponíveis`;

    for (const [a, b] of botoesAndar) {
      const n = doAndar(a).filter((u) => disponivel(u) && confere(u, f)).length;
      b.classList.toggle('has', n > 0);
      b.classList.toggle('is-hover', st.hover === a);
      b.setAttribute('aria-pressed', String(st.andar === a));
      b.setAttribute('aria-label', `${ord(a)} andar, ${n ? `${n} ${n > 1 ? 'disponíveis' : 'disponível'}` : 'nenhuma disponível'}${filtrando ? ' com esses filtros' : ''}`);
    }

    const a = st.andar;
    root.classList.toggle('has-andar', a !== null);
    if (a === null) {
      andarT.textContent = 'Escolha um andar';
      andarSub.textContent = 'Na torre ou no elevador ao lado.';
    } else {
      const us = doAndar(a);
      const n = us.filter(disponivel).length;
      andarT.textContent = `${ord(a)} andar`;
      andarSub.textContent = `${faixaDoAndar(a).nome} · ${n ? `${n} de ${us.length} ${n > 1 ? 'disponíveis' : 'disponível'}` : 'nenhuma disponível'}`;
      for (const u of us) {
        const g = unidadesSvg.get(u.final)!;
        const ok = confere(u, f);
        g.setAttribute('class', `pav__u is-${u.status}${ok ? '' : ' is-off'}${st.unidade === u.id ? ' is-sel' : ''}${st.unidade && st.unidade !== u.id ? ' is-dim' : ''}`);
        g.setAttribute('aria-label', `Apartamento ${u.id}, ${u.tipologia.nome}, ${STATUS_NOME[u.status].toLowerCase()}${ok ? '' : ', fora dos filtros'}`);
        g.setAttribute('aria-pressed', String(st.unidade === u.id));
        g.querySelector('.pav__num')!.textContent = u.id;
        g.querySelector('.pav__st')!.textContent = `${u.tipologia.id.toUpperCase()} · ${STATUS_NOME[u.status]}`;
      }
    }
    if (st.unidade !== ultimoCard) {
      ultimoCard = st.unidade;
      renderCard(unidade(st.unidade));
    }
    escreverUrl(st);
  });

  // ------------------------------------------------------------------ dica do mouse sobre a torre
  // No quadro seguinte: o andar sob o mouse é calculado pela torre 3D no mesmo evento.
  palco.addEventListener('pointermove', (ev) => requestAnimationFrame(() => dica(ev)));
  const dica = (e: PointerEvent) => {
    const a = espelho.get().hover;
    if (e.pointerType !== 'mouse' || a === null || (e.target as HTMLElement).closest('.elev')) {
      tip.hidden = true;
      return;
    }
    const r = palco.getBoundingClientRect();
    const n = doAndar(a).filter((u) => disponivel(u) && confere(u)).length;
    tip.textContent = `${ord(a)} andar · ${n ? `${n} ${n > 1 ? 'disponíveis' : 'disponível'}` : 'nenhuma disponível'}`;
    tip.style.transform = `translate(${Math.round(e.clientX - r.left + 16)}px, ${Math.round(e.clientY - r.top + 14)}px)`;
    tip.hidden = false;
  };
  palco.addEventListener('pointerleave', () => (tip.hidden = true));

  // ------------------------------------------------------------------ deep link
  function escreverUrl(st: EspelhoState): void {
    if (restaurando || document.documentElement.classList.contains('tour-open')) return;
    const q = new URLSearchParams(location.search);
    q.delete('andar');
    q.delete('unidade');
    if (st.unidade) q.set('unidade', st.unidade);
    else if (st.andar !== null) q.set('andar', String(st.andar));
    const qs = q.toString();
    history.replaceState(history.state, '', `${location.pathname}${qs ? `?${qs}` : ''}${location.hash}`);
  }
  // O tour usa o mesmo `unidade` na URL e limpa ao fechar: devolve o estado do espelho.
  addEventListener('mirante:tour', (e) => {
    if (!(e as CustomEvent<{ open: boolean }>).detail.open) queueMicrotask(() => escreverUrl(espelho.get()));
  });

  const q = new URLSearchParams(location.search);
  const uIni = unidade(q.get('unidade'));
  const aIni = Number(q.get('andar'));
  if (uIni) espelho.set({ andar: uIni.andar, unidade: uIni.id });
  else if (ANDARES.includes(aIni)) espelho.set({ andar: aIni });
  restaurando = false;

  // ------------------------------------------------------------------ analytics (PLAN §8)
  // Depois da restauração do deep link: só o que a pessoa faz conta (o estado que veio na URL não é um clique).
  // Cópia: o store muda o próprio objeto de estado.
  let prev: EspelhoState = { ...espelho.get(), filtros: { ...espelho.get().filtros } };
  espelho.subscribe((st) => {
    const p0 = prev;
    prev = { ...st, filtros: { ...st.filtros } };
    if (st.unidade && st.unidade !== p0.unidade) {
      const u = unidade(st.unidade)!;
      track('unidade_aberta', { unidade: u.id, andar: u.andar, final: u.final, tipologia: u.tipologia.id, faixa: u.faixa.id, status: u.status });
    } else if (st.andar !== null && st.andar !== p0.andar && !st.unidade) track('andar_escolhido', { andar: st.andar, faixa: faixaDoAndar(st.andar).id });
    for (const k of Object.keys(st.filtros) as (keyof Filtros)[]) {
      if (st.filtros[k] !== p0.filtros[k]) track('filtro', { campo: k, valor: st.filtros[k] === null ? 'todas' : String(st.filtros[k]) });
    }
  });
  const foco = !q.has('tour') && (uIni || ANDARES.includes(aIni) || params.frame === 'F2');
  if (foco) {
    // Com unidade, enquadra palco + planta + painel (a barra de filtros fica logo acima); só andar, a barra também.
    const alvo = root.querySelector<HTMLElement>(uIni ? '.espelho' : '.espelho__barra') ?? root;
    const ir = () => scroll.lenis.scrollTo(alvo, { immediate: true, force: true, offset: uIni ? -84 : -96 });
    ir();
    requestAnimationFrame(ir);
    document.fonts?.ready.then(ir);
  }
}
