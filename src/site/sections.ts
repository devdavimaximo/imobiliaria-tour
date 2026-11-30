import emp from '../data/empreendimento.json';
import tourData from '../data/tour.json';
import { areaAmb, fmtM2, plantaSVG } from './plantaSvg';
import { TIPOLOGIAS } from './tipologias';
import { contexto, frase, itens, onContexto } from './lead';
import { initPainel } from './painel';
import { track } from '../core/analytics';

/**
 * Shell do site (M-2): preenche as seções 4.1–4.10 a partir de `empreendimento.json` (fonte única).
 * Só DOM + textContent; nada de innerHTML com dado.
 */

type Attrs = Record<string, string>;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string, attrs?: Attrs): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  if (attrs) for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}
const SVG = 'http://www.w3.org/2000/svg';
function s(tag: string, attrs: Attrs): SVGElement {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}
function slot(name: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-render="${name}"]`);
}
function fill(name: string, build: (el: HTMLElement) => void): void {
  const el = slot(name);
  if (el) build(el);
}
const pad = (n: number) => String(n).padStart(2, '0');

export function renderSections(prospectNome: string | null): void {
  const total = emp.pavimentos.tipo * emp.unidadesPorAndar;

  fill('hero-facts', (el) => {
    const facts: [string, string][] = [
      [String(emp.pavimentos.tipo), 'pavimentos tipo'],
      [[...TIPOLOGIAS].sort((a, b) => a.area.privativa - b.area.privativa).map((t) => `${t.area.privativa}`).join(' e ') + ' m²', 'área privativa'],
      [String(total), 'unidades'],
    ];
    for (const [v, k] of facts) {
      const d = h('div', 'fact');
      d.append(h('dt', '', k), h('dd', '', v));
      el.append(d);
    }
  });

  fill('diferenciais', (el) => {
    emp.diferenciais.forEach((d, i) => {
      const li = h('li', 'feat');
      li.append(h('span', 'feat__n', pad(i + 1)), h('h3', 'feat__t', d.titulo), h('p', 'feat__p', d.texto));
      li.prepend(frame360(`feat__img tone-${i % 4}`, d.tour, d.titulo, [`diferencial-${d.id}`, 1000], '(max-width: 560px) 92vw, (max-width: 980px) 46vw, 23vw'));
      el.append(li);
    });
  });

  // Seção do tour (§4.4): a mesma sacada nas três faixas de vista, em crossfade lento (CSS), com o andar em HTML.
  // Imagens de `npm run capas` (tourCapa no JSON); o botão é um [data-tour] comum, que src/tour/open.ts habilita.
  fill('tour-capa', (el) => {
    const tc = emp.tourCapa;
    const faixas = emp.faixasDeVista;
    // Sem animação (reduced-motion), fica a última faixa (a vista alta).
    faixas.forEach((f, i) => {
      const v = h('span', `tourintro__vista${i === faixas.length - 1 ? ' is-base' : ''}`, undefined, { 'aria-hidden': 'true' });
      v.style.setProperty('--i', String(i));
      v.append(capaImg(`tour-${tc.tour}-${f.id}`, 1600, '(max-width: 980px) 92vw, 52vw'), h('span', 'tourintro__andar', `Andar ${f.andarTour} · ${f.nome.toLowerCase()}`));
      el.insertBefore(v, el.querySelector('.tourintro__badge'));
    });
  });

  fill('tipologias', (el) => TIPOLOGIAS.forEach((t) => el.append(plantaCard(t))));

  fill('lazer', (el) => {
    emp.lazer.forEach((l, i) => {
      const li = h('li', `lz${i === 0 ? ' lz--big' : ''}`);
      li.append(frame360(`lz__img tone-${(i + 1) % 4}`, l.tour, l.titulo, [`lazer-${l.id}`, 1440], i === 0 ? '(max-width: 980px) 92vw, 50vw' : '(max-width: 560px) 92vw, (max-width: 980px) 46vw, 32vw'));
      const c = h('div', 'lz__copy');
      c.append(h('p', 'eyebrow', l.onde), h('h3', 'lz__t', l.titulo), h('p', '', l.texto));
      li.append(c);
      el.append(li);
    });
  });

  fill('endereco', (el) => {
    const e = emp.endereco;
    el.textContent = `${e.rua} · ${e.bairro} · ${e.cidade}, ${e.uf}`;
  });

  fill('pontos', (el) => {
    emp.localizacao.pontos.forEach((p, i) => {
      const li = h('li', 'pt');
      li.append(h('span', 'pt__n', String(i + 1)), h('span', 'pt__name', p.nome), h('span', 'pt__d', `${p.minutos} min ${p.modo}`));
      el.append(li);
    });
  });

  fill('mapa', (svg) => {
    const g = s('g', { class: 'map__streets' });
    for (const d of ['M0 40 L100 46', 'M0 70 L100 62', 'M34 0 L40 100', 'M64 0 L58 100', 'M0 12 L60 0', 'M70 100 L100 80'])
      g.append(s('path', { d }));
    svg.append(s('rect', { class: 'map__park', x: '10', y: '18', width: '20', height: '16', rx: '2' }), g);
    emp.localizacao.pontos.forEach((p, i) => {
      const pin = s('g', { class: 'map__pin', transform: `translate(${p.x} ${p.y})` });
      pin.append(s('circle', { r: '3' }));
      const t = s('text', { y: '1.1', 'text-anchor': 'middle' });
      t.textContent = String(i + 1);
      pin.append(t);
      svg.append(pin);
    });
    const home = s('g', { class: 'map__home', transform: 'translate(49 52)' });
    home.append(s('circle', { r: '7', class: 'map__halo' }), s('rect', { x: '-2', y: '-4', width: '4', height: '8' }));
    svg.append(home);
  });
  fill('mapa-nota', (el) => (el.textContent = emp.localizacao.nota));

  fill('obra', (el) => {
    for (const o of emp.obra) {
      const li = h('li', 'step');
      li.style.setProperty('--p', String(o.progresso / 100));
      li.append(h('span', 'step__t', o.etapa), h('span', 'step__v', `${o.progresso}%`), h('span', 'step__bar', undefined, { 'aria-hidden': 'true' }));
      el.append(li);
    }
  });

  fill('ficha', (el) => {
    for (const f of emp.ficha) {
      const d = h('div');
      d.append(h('dt', '', f.item), h('dd', '', f.valor));
      el.append(d);
    }
  });

  fill('tipologia-opts', (el) => {
    for (const t of TIPOLOGIAS) el.append(h('option', '', `${t.nome} · ${t.area.privativa} m²`, { value: t.id }));
  });

  const qp = emp.quartaParede;
  fill('pitch-titulo', (el) => (el.textContent = qp.titulo));
  fill('pitch-texto', (el) => (el.textContent = qp.texto.replace('{nome}', prospectNome ?? 'sua incorporadora')));
  fill('pitch-bullets', (el) => qp.bullets.forEach((b) => el.append(h('li', '', b))));
  fill('pitch-cta', (el) => {
    el.textContent = qp.cta;
    el.addEventListener('click', () => pitchWhatsApp(prospectNome));
  });
  fill('pitch-visita', (el) => {
    const draw = () => {
      el.replaceChildren(h('p', 'pitch__vlbl', qp.visitaTitulo));
      const c = contexto();
      const lista = itens(c);
      if (!lista.length) return void el.append(h('p', '', qp.visitaVazia));
      const dl = h('dl');
      const f = frase(c);
      dl.append(...[...(f ? [{ k: 'Mensagem', v: `“${f}”` }] : []), ...lista].map(({ k, v }) => {
        const d = h('div');
        d.append(h('dt', '', k), h('dd', '', v));
        return d;
      }));
      el.append(dl, h('p', '', qp.visitaNota));
    };
    draw();
    onContexto(draw);
  });
  fill('pitch-painel', initPainel);
  fill('aviso', (el) => (el.textContent = emp.aviso));
  fill('assinatura', (el) => (el.textContent = qp.assinatura));
  fill('assinatura-pitch', (el) => (el.textContent = qp.assinatura));
}

/**
 * CTA da quarta parede: conversa com quem assina a demonstração (não com o "plantão de vendas" fictício do contato).
 * Leva o nome do prospect e o link desta apresentação. Sem número (`quartaParede.whatsapp` null, D4), o WhatsApp
 * pede o contato, como no formulário.
 */
function pitchWhatsApp(prospectNome: string | null): void {
  const qp = emp.quartaParede;
  // O evento que mais interessa a quem assina: o prospect clicou para conversar.
  track('pitch_cta', { prospect: prospectNome });
  const texto = qp.mensagem.replace('{nome}', prospectNome ?? 'nossa incorporadora');
  const q = new URLSearchParams(location.search).get('p');
  const link = `${location.origin}${location.pathname}${q ? `?p=${encodeURIComponent(q)}` : ''}`;
  const num = ((qp.whatsapp as string | null) ?? '').replace(/\D/g, '');
  window.open(`https://wa.me/${num}?text=${encodeURIComponent(`${texto}\n${link}`)}`, '_blank', 'noopener');
}

/**
 * Recorte do panorama do nó (`npm run capas` → public/capas/<nome>.webp e -sm.webp). O tom em gradiente fica por
 * baixo enquanto carrega; se a capa não existir (nó sem render), o tom continua sozinho.
 */
function capaImg(nome: string, w: number, sizes: string): HTMLImageElement {
  const src = `${import.meta.env.BASE_URL}capas/${nome}`;
  const img = h('img', 'capa', undefined, { alt: '', loading: 'lazy', decoding: 'async', src: `${src}.webp`, srcset: `${src}-sm.webp ${w / 2}w, ${src}.webp ${w}w`, sizes });
  const ok = () => img.classList.add('is-on');
  if (img.complete && img.naturalWidth) ok();
  else {
    img.addEventListener('load', ok, { once: true });
    img.addEventListener('error', () => img.remove(), { once: true });
  }
  return img;
}

/**
 * Imagem de diferencial/lazer que abre o tour direto no nó (PLAN §4.2 e §4.6): o recorte do próprio panorama do nó.
 * Sem conjunto com esse nó, fica só a imagem (decorativa).
 */
function frame360(cls: string, no: string | undefined, titulo: string, capa: [nome: string, w: number], sizes: string): HTMLElement {
  const tour = no ? tourData.conjuntos.find((c) => no in c.nos)?.id : undefined;
  if (!tour) {
    const d = h('div', cls, undefined, { 'aria-hidden': 'true' });
    d.append(capaImg(...capa, sizes));
    return d;
  }
  const b = h('button', `${cls} go360`, undefined, { type: 'button', 'aria-label': `${titulo}: abrir no tour 360°`, 'data-tour-set': tour, 'data-tour-no': no! });
  b.append(capaImg(...capa, sizes), h('span', 'go360__b', '360°'));
  b.addEventListener('click', () => dispatchEvent(new CustomEvent('mirante:abrir-tour', { detail: { tour, no, opener: b } })));
  return b;
}

/**
 * Seção Plantas (M-6): a planta da tipologia em SVG gerada de `tipologias.json`. Passar o mouse, tocar ou focar um
 * ambiente mostra nome e metragem (HTML real, abaixo da planta); clicar abre o tour naquele ambiente quando o
 * conjunto do tour já tem o nó (evento `mirante:abrir-tour`, tratado em src/tour/open.ts).
 */
function plantaCard(t: (typeof TIPOLOGIAS)[number]): HTMLElement {
  const card = h('article', 'planta');
  const head = h('header', 'planta__head');
  head.append(h('p', 'eyebrow', `${t.id.toUpperCase()} · finais ${t.finais.join(' e ')}`), h('h3', 'planta__t', t.nome));
  const area = h('p', 'planta__area');
  area.append(h('span', 'planta__num', String(t.area.privativa)), h('span', '', ' m² privativos'));
  const conta = h('p', 'planta__conta', `${fmtM2(t.area.interna)} m² internos + sacada em L de ${fmtM2(t.area.sacada)} m²`);

  const draw = h('div', 'planta__draw');
  // SVG gerado pelo próprio código a partir do JSON do projeto (sem entrada do usuário).
  const doc = new DOMParser().parseFromString(plantaSVG([t.planta], { interativo: true, id: `pl-${t.id}` }), 'image/svg+xml');
  const svg = document.importNode(doc.documentElement, true) as unknown as SVGSVGElement;
  svg.setAttribute('role', 'group');
  svg.setAttribute('aria-label', `Planta do ${t.nome}. Escolha um ambiente para ver a metragem.`);
  draw.append(svg);

  const info = h('div', 'planta__info', undefined, { 'aria-live': 'polite' });
  const infoTxt = h('p', 'planta__infotxt', 'Passe o mouse ou toque num ambiente.');
  const go = h('button', 'btn btn--dark planta__go', 'Ver no tour', { type: 'button' });
  go.hidden = true;
  info.append(infoTxt, go);

  const conj = tourData.conjuntos.find((c) => c.tipologia === t.id);
  const nos = new Set(Object.keys(conj?.nos ?? {}));
  let atual: string | null = null;
  const abrir = (no: string, opener: HTMLElement | SVGElement) =>
    dispatchEvent(new CustomEvent('mirante:abrir-tour', { detail: { tour: conj!.id, no, opener } }));
  const marcar = (id: string) => {
    const amb = t.planta.ambientes.find((a) => a.id === id);
    if (!amb) return;
    atual = id;
    svg.querySelectorAll('.pl__amb').forEach((g) => g.classList.toggle('is-on', g.getAttribute('data-amb') === id));
    infoTxt.replaceChildren(h('strong', '', amb.nome), document.createTextNode(` · ${fmtM2(areaAmb(amb))} m²`));
    go.hidden = !(amb.no && nos.has(amb.no));
  };
  go.addEventListener('click', () => {
    const no = t.planta.ambientes.find((a) => a.id === atual)?.no;
    if (no) abrir(no, go);
  });
  svg.querySelectorAll<SVGGElement>('.pl__amb').forEach((g) => {
    const id = g.getAttribute('data-amb') ?? '';
    const amb = t.planta.ambientes.find((a) => a.id === id)!;
    const temTour = !!(amb.no && nos.has(amb.no));
    g.setAttribute('tabindex', '0');
    g.setAttribute('role', 'button');
    g.setAttribute('aria-label', `${amb.nome}, ${fmtM2(areaAmb(amb))} metros quadrados${temTour ? '. Abrir no tour' : ''}`);
    if (temTour) g.classList.add('has-tour');
    g.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') marcar(id); });
    g.addEventListener('focus', () => marcar(id));
    // Mouse: clique abre o tour direto. Toque: o primeiro toque só mostra a metragem; o botão "Ver no tour" abre.
    g.addEventListener('click', (e) => {
      const mouse = (e as PointerEvent).pointerType === 'mouse';
      marcar(id);
      if (mouse && temTour) abrir(amb.no!, g);
    });
    g.addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && temTour) { e.preventDefault(); abrir(amb.no!, g); }
    });
  });

  const list = h('ul', 'planta__amb');
  for (const a of t.resumo) list.append(h('li', '', a));
  card.append(head, area, conta, draw, info, list, h('p', 'note', `${t.suites} suíte · ${t.destaque}`));
  return card;
}

/** Menu mobile + header compacto ao rolar. */
export function initNav(): void {
  const top = document.getElementById('top') as HTMLElement;
  const btn = top.querySelector<HTMLButtonElement>('.top__toggle') as HTMLButtonElement;
  const set = (open: boolean) => {
    btn.setAttribute('aria-expanded', String(open));
    top.classList.toggle('is-open', open);
  };
  btn.addEventListener('click', () => set(btn.getAttribute('aria-expanded') !== 'true'));
  top.querySelectorAll('nav a').forEach((a) => a.addEventListener('click', () => set(false)));
  const onScroll = () => top.classList.toggle('is-scrolled', scrollY > 40);
  addEventListener('scroll', onScroll, { passive: true });
  onScroll();
}
