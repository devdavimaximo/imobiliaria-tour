import { track } from '../core/analytics';
import emp from '../data/empreendimento.json';
import { espelho } from '../sales/store';
import { FAIXAS, unidade as unidadeDe } from '../sales/unidades';
import { tipologia } from './tipologias';

/**
 * Lead integrado (M-14, regra de ouro 2): um contexto só, montado pelo que a pessoa fez no site — a unidade aberta no
 * espelho e os ambientes vistos no tour — e uma mensagem só, usada pelos três pontos de contato (painel da unidade,
 * formulário dentro do tour e formulário de contato). Guardado no sessionStorage: recarregar não perde o que ela viu.
 * Bundle principal (leve); o tour importa daqui.
 */
export interface Visto { conjunto: string; rotulo: string }
export interface Contexto {
  unidade: string | null;
  tipologia: string | null;
  /** id da faixa de vista ('baixa' | 'media' | 'alta') */
  faixa: string | null;
  vistos: Visto[];
}

const KEY = 'mirante:lead';
const vazio = (): Contexto => ({ unidade: null, tipologia: null, faixa: null, vistos: [] });
const sessao: Contexto = (() => {
  try {
    const raw = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as Partial<Contexto> | null;
    if (!raw) return vazio();
    return {
      unidade: typeof raw.unidade === 'string' && unidadeDe(raw.unidade) ? raw.unidade : null,
      tipologia: typeof raw.tipologia === 'string' && tipologia(raw.tipologia) ? raw.tipologia : null,
      faixa: typeof raw.faixa === 'string' && FAIXAS.some((f) => f.id === raw.faixa) ? raw.faixa : null,
      vistos: Array.isArray(raw.vistos) ? raw.vistos.filter((v): v is Visto => typeof v?.conjunto === 'string' && typeof v?.rotulo === 'string').slice(0, 40) : [],
    };
  } catch {
    return vazio();
  }
})();
const ouvintes = new Set<() => void>();
function salvar(): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(sessao));
  } catch {
    /* modo privado sem storage: segue só em memória */
  }
  ouvintes.forEach((f) => f());
}
export const onContexto = (f: () => void) => (ouvintes.add(f), () => ouvintes.delete(f));

/** Unidade escolhida (espelho ou tour aberto a partir dela). */
export function registrarUnidade(id: string | null): void {
  const u = unidadeDe(id);
  if (!u || sessao.unidade === u.id) return;
  sessao.unidade = u.id;
  sessao.tipologia = u.tipologia.id;
  sessao.faixa = u.faixa.id;
  salvar();
}

/** Ambiente visto no tour ("Sacada (andar 17, noite)"), agrupado pelo conjunto ("3 dormitórios", "Áreas comuns"). */
export function registrarVisto(conjunto: string, rotulo: string, tip: string | null, faixa: string | null): void {
  let mudou = false;
  if (!sessao.vistos.some((v) => v.conjunto === conjunto && v.rotulo === rotulo)) {
    sessao.vistos.push({ conjunto, rotulo });
    mudou = true;
  }
  // Sem unidade escolhida, a tipologia e a faixa de interesse são as do último apartamento visto no tour.
  if (tip && !sessao.unidade && (sessao.tipologia !== tip || (faixa && sessao.faixa !== faixa))) {
    sessao.tipologia = tip;
    if (faixa) sessao.faixa = faixa;
    mudou = true;
  }
  if (mudou) salvar();
}

export function limparContexto(): void {
  Object.assign(sessao, vazio());
  salvar();
}

/**
 * Contexto efetivo de um ponto de contato: o que ele sabe (`pref`, ex.: o tour sabe a tipologia que está mostrando)
 * por cima da sessão. Unidade de outra tipologia não vai junto.
 */
export function contexto(pref: Partial<Contexto> = {}): Contexto {
  const c: Contexto = { ...sessao, vistos: [...sessao.vistos] };
  if (pref.tipologia && pref.tipologia !== c.tipologia) {
    c.tipologia = pref.tipologia;
    if (unidadeDe(c.unidade)?.tipologia.id !== pref.tipologia) c.unidade = null;
  }
  if (pref.unidade) {
    const u = unidadeDe(pref.unidade);
    if (u) Object.assign(c, { unidade: u.id, tipologia: u.tipologia.id, faixa: u.faixa.id });
  }
  if (pref.faixa && !c.unidade) c.faixa = pref.faixa;
  return c;
}

const ord = (n: number) => `${n}º`;
const faixaNome = (id: string | null) => FAIXAS.find((f) => f.id === id)?.nome ?? null;

/** "Quero o 1204, 3 dormitórios, vista alta." (PLAN §5, Lead) */
export function frase(c: Contexto): string {
  const u = unidadeDe(c.unidade);
  const t = tipologia(c.tipologia ?? '');
  const f = faixaNome(c.faixa)?.toLowerCase();
  if (u) return `Quero o ${u.id}, ${u.tipologia.nome}, ${f}.`;
  if (t) return `Quero um apartamento de ${t.nome}${f ? `, ${f}` : ''}.`;
  return c.vistos.length ? 'Quero conhecer o Edifício Mirante.' : '';
}

/** Itens legíveis do contexto (para mostrar "vai junto" na tela e montar a mensagem). */
export function itens(c: Contexto): { k: string; v: string }[] {
  const out: { k: string; v: string }[] = [];
  const u = unidadeDe(c.unidade);
  const t = u?.tipologia ?? tipologia(c.tipologia ?? '');
  if (u) out.push({ k: 'Unidade', v: `${u.id} · ${ord(u.andar)} andar (${u.faixa.nome.toLowerCase()}) · final ${u.final}, para ${u.vista}` });
  if (t) out.push({ k: 'Tipologia', v: `${t.nome} · ${t.area.privativa} m²` });
  const f = faixaNome(c.faixa);
  if (f && t && !u) out.push({ k: 'Faixa', v: f });
  const grupos = new Map<string, string[]>();
  for (const v of c.vistos) grupos.set(v.conjunto, [...(grupos.get(v.conjunto) ?? []), v.rotulo]);
  // O nome do conjunto só fica de fora quando tudo o que ela viu é da própria tipologia de interesse.
  const so = grupos.size === 1 && t && grupos.has(t.nome);
  if (grupos.size) out.push({ k: 'Viu no tour', v: [...grupos].map(([g, r]) => (so ? r.join(', ') : `${g}: ${r.join(', ')}`)).join(' · ') });
  return out;
}

/** Link para o consultor abrir exatamente o que a pessoa viu: a unidade no espelho, ou o ambiente do tour. */
export function linkDe(c: Contexto, tour?: string): string {
  const q = new URLSearchParams();
  const p = new URLSearchParams(location.search).get('p');
  if (p) q.set('p', p);
  if (tour) new URLSearchParams(tour).forEach((v, k) => q.set(k, v));
  else if (c.unidade) q.set('unidade', c.unidade);
  else return '';
  return `${location.origin}${location.pathname}?${q}`;
}

/** Mensagem do WhatsApp. `link` = deep link do que a pessoa estava vendo (opcional). */
export function mensagem(c: Contexto, dados: { nome: string; tel?: string; texto?: string; link?: string }): string {
  const linhas = [emp.contato.mensagemPadrao];
  const fr = frase(c);
  if (fr) linhas.push(fr);
  linhas.push('', `Nome: ${dados.nome}`);
  if (dados.tel) linhas.push(`Telefone: ${dados.tel}`);
  for (const i of itens(c)) linhas.push(`${i.k}: ${i.v}`);
  if (dados.texto) linhas.push('', dados.texto);
  const link = dados.link ?? linkDe(c);
  if (link) linhas.push('', link);
  return linhas.join('\n');
}

/**
 * Abre o WhatsApp com a mensagem. Sem número definido (`contato.whatsapp` null), o WhatsApp pede o contato.
 * `origem` = de onde saiu o lead (formulário de contato ou do tour; `via` = o que trouxe a pessoa ao formulário).
 */
export function enviarWhatsApp(texto: string, origem: { origem: string; via?: string | null }, c: Contexto): string {
  track('lead_enviado', {
    origem: origem.origem,
    via: origem.via,
    unidade: c.unidade,
    tipologia: c.tipologia,
    faixa: c.faixa,
    ambientes: c.vistos.length,
  });
  const num = ((emp.contato.whatsapp as string | null) ?? '').replace(/\D/g, '');
  const url = `https://wa.me/${num}?text=${encodeURIComponent(texto)}`;
  window.open(url, '_blank', 'noopener');
  return url;
}

// ------------------------------------------------------------------------------------- formulário de contato (§4.9)

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
}

/** Lista "vai junto" (dl) com o contexto; reaproveitada pelo formulário do tour. */
export function listaContexto(c: Contexto, cls: string): HTMLDListElement {
  const dl = h('dl', cls);
  for (const i of itens(c)) {
    const d = h('div', '');
    d.append(h('dt', '', i.k), h('dd', '', i.v));
    dl.append(d);
  }
  return dl;
}

/**
 * Formulário de contato → WhatsApp. Se a pessoa passou pelo espelho ou pelo tour, o bloco "vai junto" mostra o que a
 * mensagem leva (unidade, tipologia, faixa, ambientes vistos), com opção de tirar. O painel da unidade usa o evento
 * `mirante:lead` (rola até aqui com a unidade marcada).
 */
export function initLeadForm(): void {
  const form = document.getElementById('lead') as HTMLFormElement | null;
  if (!form) return;
  const status = form.querySelector<HTMLElement>('[data-form-status]')!;
  const box = form.querySelector<HTMLElement>('[data-form-ctx]')!;
  const sel = form.querySelector<HTMLSelectElement>('[name="tipologia"]')!;
  const nomeEl = form.querySelector<HTMLInputElement>('[name="nome"]')!;
  let selManual = false;
  /** O que trouxe a pessoa ao formulário (painel da unidade no espelho), para o analytics. */
  let via: string | null = null;
  sel.addEventListener('change', () => (selManual = true));

  const render = () => {
    const c = contexto();
    const its = itens(c);
    box.hidden = !its.length;
    box.replaceChildren();
    if (!its.length) return;
    const head = h('div', 'form__ctxhead');
    head.append(h('span', 'form__ctxlbl', 'Vai junto na mensagem'));
    const x = h('button', 'form__ctxx', 'Tirar');
    x.type = 'button';
    x.addEventListener('click', () => {
      limparContexto();
      status.textContent = 'Tiramos. A mensagem vai só com o que você escrever.';
    });
    head.append(x);
    box.append(head, listaContexto(c, 'form__ctxdl'));
    if (!selManual && c.tipologia) sel.value = c.tipologia;
  };
  onContexto(render);
  render();

  // Unidade aberta no painel do espelho entra no contexto (é o "se você já escolheu uma unidade" da seção).
  espelho.subscribe((st) => registrarUnidade(st.unidade));

  addEventListener('mirante:lead', (e) => {
    const d = (e as CustomEvent<{ origem?: string; unidade?: string | null }>).detail ?? {};
    if (d.unidade) registrarUnidade(d.unidade);
    via = d.origem ?? null;
    selManual = false;
    render();
    status.textContent = d.origem === 'espelho' ? 'A unidade que você escolheu já vai na mensagem. Falta só o seu nome.' : 'O que você viu já vai na mensagem. Falta só o seu nome.';
    document.getElementById('contato')?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    nomeEl.focus({ preventScroll: true });
  });

  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const data = new FormData(form);
    const nome = String(data.get('nome') ?? '').trim();
    if (!nome) {
      status.textContent = 'Diga seu nome para o consultor saber com quem fala.';
      nomeEl.focus();
      return;
    }
    const c = contexto({ tipologia: String(data.get('tipologia') ?? '') || null });
    if (!data.get('tipologia')) c.tipologia = c.unidade ? c.tipologia : null;
    enviarWhatsApp(mensagem(c, { nome, tel: String(data.get('tel') ?? '').trim(), texto: String(data.get('msg') ?? '').trim() }), { origem: 'contato', via }, c);
    status.textContent = 'Abrindo o WhatsApp…';
  });
}
