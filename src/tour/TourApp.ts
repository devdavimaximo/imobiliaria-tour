import { Viewer, utils } from '@photo-sphere-viewer/core';
import { EquirectangularTilesAdapter } from '@photo-sphere-viewer/equirectangular-tiles-adapter';
import { MarkersPlugin } from '@photo-sphere-viewer/markers-plugin';
import { MapPlugin } from '@photo-sphere-viewer/map-plugin';
import { VirtualTourPlugin, type VirtualTourNode } from '@photo-sphere-viewer/virtual-tour-plugin';
import '@photo-sphere-viewer/core/index.css';
import '@photo-sphere-viewer/markers-plugin/index.css';
import '@photo-sphere-viewer/map-plugin/index.css';
import '@photo-sphere-viewer/virtual-tour-plugin/index.css';
import './tour.css';
import empreendimento from '../data/empreendimento.json';
import { params } from '../core/params';
import { CONJUNTOS, conjunto, type Conjunto, type NoTour } from './conjuntos';
import { writeTourState, type Faixa, type Hora, type TourState } from './link';

interface Level { width: number; cols: number; rows: number }
type Indice = Record<string, Record<string, { levels: Level[]; previa?: boolean }>>;

const BASE = import.meta.env.BASE_URL;
const LINK_ID = '__tour-link__'; // prefixo do virtual-tour para os pontos do minimapa
const deg = (d: number) => (d * Math.PI) / 180;
const toDeg = (r: number) => (r * 180) / Math.PI;
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
/** Zoom base do tour (PSV 0–100): grande-angular sem distorção exagerada nas bordas (PLAN §5, Escala). */
const ZOOM = 40;
const FAIXAS = empreendimento.faixasDeVista as { id: Faixa; nome: string; andares: number[]; andarTour: number }[];
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const ord = (n: number) => `${n}º`;

/** Faixa de vista de um andar (empreendimento.json). */
const faixaDoAndar = (a: number) => FAIXAS.find((f) => a >= f.andares[0]! && a <= f.andares[1]!)?.id ?? null;

/**
 * Tour 360° em tela cheia por cima do site (PLAN §4.4). Tudo sai dos dados: nós e plantas de `tipologias.json` /
 * `comuns.json`, links das portas (`grafo.ts`), hotspots de `tour.json`, variantes (faixa × hora) do `variantes.json`
 * gerado pelo `npm run tiles`. Seletor de faixa (andar 5 / 11 / 17), dia/noite, apartamento/condomínio.
 */
export class TourApp {
  static async open(state: TourState, onClose: () => void): Promise<{ close: () => void }> {
    const conj = conjunto(state.tour);
    if (!conj) throw new Error(`tour ${state.tour} não existe`);
    const app = new TourApp(conj, state, onClose);
    await app.start(state);
    return { close: () => app.close() };
  }

  private root: HTMLElement;
  private viewer: Viewer | null = null;
  private tour: VirtualTourPlugin | null = null;
  private map: MapPlugin | null = null;
  private markers: MarkersPlugin | null = null;
  private indices = new Map<string, Indice>();
  private urls = new Map<string, string>();
  private visited = new Map<string, string>();
  private nodeId: string;
  private pavimento = '';
  private faixa: Faixa;
  private hora: Hora;
  private unidade: string | null;
  private aptoId: string;
  private trocandoVariante = false;
  private raf = 0;
  private offs: (() => void)[] = [];
  private lastFocus = document.activeElement as HTMLElement | null;
  private mobile = matchMedia('(max-width: 720px)').matches;

  private constructor(
    private conj: Conjunto,
    state: TourState,
    private onClose: () => void,
  ) {
    this.nodeId = conj.inicio;
    // Unidade vinda do espelho (M-13): o andar dela define a faixa, se a tipologia bate.
    const u = state.unidade && conj.tipologia?.finais.includes(state.unidade.slice(-2)) ? state.unidade : null;
    this.unidade = u;
    this.faixa = state.faixa ?? (u ? faixaDoAndar(Math.floor(Number(u) / 100)) : null) ?? 'media';
    this.hora = state.hora ?? 'dia';
    this.aptoId = conj.grupo === 'apartamento' ? conj.id : (CONJUNTOS.find((c) => c.grupo === 'apartamento')?.id ?? '3q');

    this.root = document.createElement('div');
    this.root.className = 'tour';
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-modal', 'true');
    this.root.innerHTML = `
      <header class="tour__top">
        <div class="tour__ctx">
          <span class="tour__brand">${esc(empreendimento.nome)}</span>
          <span class="tour__meta" data-tour-meta></span>
        </div>
        <span class="tour__tag" data-tour-previa hidden title="Render de conferência em baixa resolução; o final entra com o lote de render">Prévia de render</span>
        <div class="tour__seg tour__seg--grupo" role="group" aria-label="Apartamento ou condomínio">
          <button type="button" data-grupo="apartamento">Apartamento</button>
          <button type="button" data-grupo="condominio">Condomínio</button>
        </div>
        <button class="tour__close" type="button" aria-label="Fechar o tour">
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="1.6" fill="none"/></svg>
        </button>
      </header>
      <div class="tour__viewer"></div>
      <div class="tour__vista" data-tour-vista>
        <div class="tour__andar" role="group" aria-label="Vista do andar" data-tour-andar>
          <span class="tour__lbl">Vista do andar</span>
          ${[...FAIXAS].reverse().map((f) => `<button type="button" data-faixa="${f.id}" aria-label="Andar ${f.andarTour}, ${esc(f.nome.toLowerCase())}"><b>${f.andarTour}</b><small>${esc(f.nome.replace('Vista ', ''))}</small></button>`).join('')}
        </div>
        <div class="tour__seg tour__seg--hora" role="group" aria-label="Hora do dia" data-tour-hora>
          <button type="button" data-hora="dia">Dia</button>
          <button type="button" data-hora="noite">Noite</button>
        </div>
      </div>
      <div class="tour__bottom">
        <nav class="tour__rooms" aria-label="Ambientes" data-tour-rooms></nav>
        <button class="tour__lead" type="button" data-tour-lead></button>
      </div>`;
  }

  // ------------------------------------------------------------------------------------------ dados

  private async indice(c: Conjunto): Promise<Indice> {
    if (!this.indices.has(c.panos)) {
      const r = await fetch(`${BASE}${c.panos}/variantes.json`);
      this.indices.set(c.panos, r.ok ? ((await r.json()) as Indice) : {});
    }
    return this.indices.get(c.panos)!;
  }

  /** Variante a mostrar no nó: a pedida (faixa × hora) se existe; senão dia da mesma faixa; senão qualquer dia. */
  private variante(n: NoTour, c = this.conj): string | null {
    const vs = this.indices.get(c.panos)?.[n.id] ?? {};
    const f = n.faixas ? this.faixa : c.grupo === 'apartamento' ? 'media' : 'unica';
    const h = n.noite ? this.hora : 'dia';
    for (const k of [`${h}_${f}`, `dia_${f}`]) if (vs[k]) return k;
    return Object.keys(vs).find((k) => k.startsWith('dia_')) ?? Object.keys(vs)[0] ?? null;
  }

  private panorama(n: NoTour, v: string, c = this.conj) {
    const base = `${BASE}${c.panos}/${n.id}/${v}`;
    return {
      baseUrl: `${base}/preview.jpg`,
      levels: this.indices.get(c.panos)![n.id]![v]!.levels,
      tileUrl: (col: number, row: number, level: number) => `${base}/${level}/${col}_${row}.jpg`,
    };
  }

  private svgUrl(c: Conjunto, pav: string): string {
    const k = `${c.id}/${pav}`;
    if (!this.urls.has(k)) {
      const p = c.pavimentos.find((x) => x.id === pav)!;
      this.urls.set(k, URL.createObjectURL(new Blob([p.svg], { type: 'image/svg+xml' })));
    }
    return this.urls.get(k)!;
  }

  private nodes(c: Conjunto): VirtualTourNode[] {
    return c.nos
      .filter((n) => this.variante(n, c))
      .map((n) => {
        const v = this.variante(n, c)!;
        const fr = c.pavimentos.find((p) => p.id === n.pavimento)!.frame;
        const [mx, my] = fr.T(...n.pos);
        return {
          id: n.id,
          name: n.nome,
          thumbnail: `${BASE}${c.panos}/${n.id}/${v}/thumb.jpg`,
          panorama: this.panorama(n, v, c),
          links: n.links.map((l) => ({ nodeId: l.nodeId, position: { yaw: deg(l.yaw), pitch: 0 } })),
          map: { x: mx, y: my },
          markers: n.hotspots.map((h) => ({
            id: `${n.id}-${h.id}`,
            position: { yaw: deg(h.yaw), pitch: deg(h.pitch) },
            html: '<span class="tour-spot__dot"></span>',
            size: { width: 30, height: 30 },
            className: 'tour-spot',
            tooltip: { content: `<strong>${esc(h.titulo)}</strong><p>${esc(h.texto)}</p>`, trigger: 'click', position: 'top center', className: 'tour-card' },
          })),
        };
      });
  }

  private no(id = this.nodeId): NoTour | undefined {
    return this.conj.nos.find((n) => n.id === id);
  }

  private mapZoom(pav: string): number {
    const fr = this.conj.pavimentos.find((p) => p.id === pav)!.frame;
    const lado = this.mobile ? 132 : 220;
    return Math.round((lado / Math.max(fr.W, fr.H)) * 100 * 0.94);
  }

  // ------------------------------------------------------------------------------------------ ciclo

  private async start(state: TourState): Promise<void> {
    const { conj } = this;
    document.body.appendChild(this.root);
    document.documentElement.classList.add('tour-open');
    await this.indice(conj);

    const disponiveis = this.nodes(conj);
    if (!disponiveis.length) throw new Error(`tour ${conj.id}: nenhum panorama em ${conj.panos}`);
    const startId = (state.no && disponiveis.find((n) => n.id === state.no)?.id) || (disponiveis.find((n) => n.id === conj.inicio) ?? disponiveis[0]!).id;
    const startNo = this.no(startId)!;
    this.nodeId = startId;
    this.pavimento = startNo.pavimento;
    const fr = conj.pavimentos.find((p) => p.id === startNo.pavimento)!.frame;
    const lado = this.mobile ? 132 : 220;

    const viewer = new Viewer({
      container: this.root.querySelector('.tour__viewer') as HTMLElement,
      adapter: EquirectangularTilesAdapter.withConfig({ showErrorTile: false, baseBlur: true }),
      navbar: false,
      defaultZoomLvl: ZOOM,
      minFov: 35,
      maxFov: 95,
      defaultYaw: deg(state.yaw ?? startNo.inicial.yaw),
      defaultPitch: deg(state.pitch ?? startNo.inicial.pitch),
      mousewheelCtrlKey: false,
      touchmoveTwoFingers: false,
      moveInertia: !reduced(),
      loadingTxt: '',
      lang: { loading: 'Carregando' },
      plugins: [
        MarkersPlugin,
        MapPlugin.withConfig({
          position: this.mobile ? 'top right' : 'bottom left',
          size: `${lado}px`,
          shape: 'square',
          static: true,
          defaultZoom: this.mapZoom(startNo.pavimento),
          minZoom: 5,
          center: { x: fr.W / 2, y: fr.H / 2 },
          minimizeOnHotspotClick: false,
          coneColor: '#c8a46a',
          coneSize: 34,
          pinSize: 22,
          spotStyle: { size: 12, color: '#e9e4da', hoverColor: '#c8a46a', borderSize: 0 },
          buttons: { maximize: false, close: this.mobile, reset: false, north: false },
        }),
        VirtualTourPlugin.withConfig({
          positionMode: 'manual',
          renderMode: '3d',
          preload: true,
          showLinkTooltip: true,
          arrowsPosition: { linkOverlapAngle: deg(12) },
          arrowStyle: { size: { width: 56, height: 56 } },
          map: { imageUrl: this.svgUrl(conj, startNo.pavimento), recenter: false },
          transitionOptions: (to, from) => this.transition(to, from),
          startNodeId: startId,
          nodes: disponiveis,
        }),
      ],
    });
    this.viewer = viewer;
    this.tour = viewer.getPlugin(VirtualTourPlugin) as VirtualTourPlugin;
    this.map = viewer.getPlugin(MapPlugin) as MapPlugin;
    this.markers = viewer.getPlugin(MarkersPlugin) as MarkersPlugin;
    this.mapHotspots();

    this.tour.addEventListener('node-changed', ({ node }) => this.onNode(node.id));
    viewer.addEventListener('position-updated', () => this.queueUrl());
    this.renderRooms();
    this.onNode(startId);

    // Hotspots somem ao arrastar (PLAN §5) e voltam com calma.
    const vEl = this.root.querySelector('.tour__viewer') as HTMLElement;
    const down = () => this.root.classList.add('is-dragging');
    const up = () => this.root.classList.remove('is-dragging');
    vEl.addEventListener('pointerdown', down);
    addEventListener('pointerup', up);
    addEventListener('pointercancel', up);
    this.offs.push(() => {
      removeEventListener('pointerup', up);
      removeEventListener('pointercancel', up);
    });

    this.root.querySelector('.tour__close')!.addEventListener('click', () => this.close());
    this.root.querySelectorAll<HTMLButtonElement>('[data-faixa]').forEach((b) => b.addEventListener('click', () => this.setVariante(b.dataset.faixa as Faixa, this.hora)));
    this.root.querySelectorAll<HTMLButtonElement>('[data-hora]').forEach((b) => b.addEventListener('click', () => this.setVariante(this.faixa, b.dataset.hora as Hora)));
    this.root.querySelectorAll<HTMLButtonElement>('[data-grupo]').forEach((b) =>
      b.addEventListener('click', () => {
        const alvo = b.dataset.grupo === 'condominio' ? 'condominio' : this.aptoId;
        if (alvo !== this.conj.id) void this.setConjunto(alvo);
      }),
    );
    this.root.querySelector('[data-tour-lead]')!.addEventListener('click', () => this.lead());
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') this.close();
    };
    addEventListener('keydown', key);
    this.offs.push(() => removeEventListener('keydown', key));
    (this.root.querySelector('.tour__close') as HTMLElement).focus({ preventScroll: true });

    await new Promise<void>((res) => viewer.addEventListener('ready', () => res(), { once: true }));
    document.documentElement.dataset.tourReady = '';
    if (params.frame) {
      // Captura (npm run frames): abre o primeiro hotspot do nó e espera os tiles em alta.
      const h = startNo.hotspots[0];
      setTimeout(() => {
        if (h && params.frame !== 'F10') this.markers?.showMarkerTooltip(`${startId}-${h.id}`);
        setTimeout(() => (document.documentElement.dataset.tourFrame = ''), 900);
      }, 2600);
    }
  }

  /** Crossfade + leve avanço na direção do link (CLAUDE.md, armadilhas); troca de variante = só crossfade, mesma direção. */
  private transition(to: VirtualTourNode, from?: VirtualTourNode) {
    const v = this.viewer!;
    if (from && to.id === from.id) return { effect: 'fade' as const, speed: reduced() ? 300 : 700, rotation: false, showLoader: false, rotateTo: v.getPosition(), zoomTo: v.getZoomLevel() };
    if (!from || reduced()) return { effect: 'fade' as const, speed: 600, rotation: false, showLoader: false };
    v.zoom(ZOOM); // garante a base antes do avanço
    return { effect: 'fade' as const, speed: '12rpm', rotation: true, showLoader: false, zoomTo: ZOOM + 14 };
  }

  private onNode(id: string): void {
    const first = this.visited.size === 0;
    this.nodeId = id;
    const no = this.no(id);
    if (!no) return;
    // Troca de pavimento no condomínio (térreo ↔ rooftop): outra planta no minimapa.
    if (no.pavimento !== this.pavimento && this.map) {
      this.pavimento = no.pavimento;
      const fr = this.conj.pavimentos.find((p) => p.id === no.pavimento)!.frame;
      this.map.setImage(this.svgUrl(this.conj, no.pavimento), { x: fr.T(...no.pos)[0], y: fr.T(...no.pos)[1] });
      this.map.setZoom(this.mapZoom(no.pavimento));
      this.mapHotspots();
    }
    this.map?.setActiveHotspot(LINK_ID + id);
    const v = this.variante(no);
    this.visited.set(`${this.conj.id}/${id}/${v}`, this.rotulo(no, v));
    // Assenta o avanço da transição: volta à grande-angular base devagar.
    if (!first && !this.trocandoVariante && this.viewer && !reduced()) void this.viewer.animate({ zoom: ZOOM, speed: 1400 });
    this.trocandoVariante = false;
    this.renderUi();
    this.queueUrl();
  }

  /** "Sacada (andar 17, noite)": o que o lead leva dos ambientes visitados. */
  private rotulo(n: NoTour, v: string | null): string {
    const extra: string[] = [];
    if (n.faixas) extra.push(`andar ${FAIXAS.find((f) => f.id === this.faixa)?.andarTour}`);
    if (n.noite && v?.startsWith('noite')) extra.push('noite');
    return extra.length ? `${n.nome} (${extra.join(', ')})` : n.nome;
  }

  /** Minimapa só com os nós do pavimento atual (no condomínio, térreo e rooftop são plantas diferentes). */
  private mapHotspots(): void {
    if (!this.map) return;
    this.map.setHotspots(
      this.conj.nos
        .filter((n) => n.pavimento === this.pavimento && this.variante(n))
        .map((n) => {
          const [x, y] = this.conj.pavimentos.find((p) => p.id === n.pavimento)!.frame.T(...n.pos);
          return { id: LINK_ID + n.id, x, y, tooltip: n.nome };
        }),
    );
    this.map.setActiveHotspot(LINK_ID + this.nodeId);
  }

  private setVariante(faixa: Faixa, hora: Hora): void {
    if (faixa === this.faixa && hora === this.hora) return;
    const antes = new Map(this.conj.nos.map((n) => [n.id, this.variante(n)]));
    this.faixa = faixa;
    this.hora = hora;
    for (const n of this.conj.nos) {
      const v = this.variante(n);
      if (!v || v === antes.get(n.id) || n.id === this.nodeId) continue;
      this.tour?.updateNode({ id: n.id, panorama: this.panorama(n, v), thumbnail: `${BASE}${this.conj.panos}/${n.id}/${v}/thumb.jpg` });
    }
    const atual = this.no()!;
    const v = this.variante(atual);
    if (v && v !== antes.get(atual.id)) {
      this.trocandoVariante = true;
      this.tour?.updateNode({ id: atual.id, panorama: this.panorama(atual, v), thumbnail: `${BASE}${this.conj.panos}/${atual.id}/${v}/thumb.jpg` });
    } else this.renderUi();
    this.renderRooms();
    this.queueUrl();
  }

  private async setConjunto(id: string): Promise<void> {
    const c = conjunto(id);
    if (!c || !this.tour) return;
    await this.indice(c);
    const nodes = this.nodes(c);
    if (!nodes.length) return;
    if (c.grupo === 'apartamento') this.aptoId = c.id;
    this.conj = c;
    const start = nodes.find((n) => n.id === c.inicio)?.id ?? nodes[0]!.id;
    const no = this.no(start)!;
    this.pavimento = no.pavimento;
    this.nodeId = start;
    this.map?.setImage(this.svgUrl(c, no.pavimento));
    this.map?.setZoom(this.mapZoom(no.pavimento));
    this.viewer?.rotate({ yaw: deg(no.inicial.yaw), pitch: deg(no.inicial.pitch) });
    this.tour.setNodes(nodes, start);
    this.mapHotspots();
    this.renderRooms();
    this.renderUi();
  }

  // ------------------------------------------------------------------------------------------ UI

  private renderRooms(): void {
    const nav = this.root.querySelector('[data-tour-rooms]') as HTMLElement;
    nav.innerHTML = this.conj.nos
      .filter((n) => this.variante(n))
      .map(
        (n) => `<button type="button" class="tour__room" data-node="${n.id}" aria-current="${n.id === this.nodeId}">
          <img src="${BASE}${this.conj.panos}/${n.id}/${this.variante(n)}/thumb.jpg" alt="" width="160" height="90" loading="lazy">
          <span>${esc(n.nome)}</span></button>`,
      )
      .join('');
    // Pela barra (salto, não caminhada): chega olhando para a direção inicial do ambiente, com crossfade.
    nav.querySelectorAll<HTMLButtonElement>('.tour__room').forEach((b) =>
      b.addEventListener('click', () => {
        const n = this.no(b.dataset.node);
        if (!n || n.id === this.nodeId) return;
        void this.tour?.setCurrentNode(n.id, { effect: 'fade', speed: reduced() ? 400 : 700, rotation: false, showLoader: false, rotateTo: { yaw: deg(n.inicial.yaw), pitch: deg(n.inicial.pitch) }, zoomTo: ZOOM });
      }),
    );
  }

  private renderUi(): void {
    const c = this.conj, no = this.no();
    if (!no) return;
    const v = this.variante(no) ?? '';
    const faixa = FAIXAS.find((f) => f.id === this.faixa)!;
    const t = c.tipologia;
    const partes = [esc(t ? t.nome : c.nome)];
    if (t) partes.push(`${t.area.privativa} m²`);
    if (this.unidade) partes.push(`Unidade ${esc(this.unidade)}`);
    if (t) partes.push(`Vista do ${ord(faixa.andarTour)} andar`);
    else partes.push(esc(c.pavimentos.find((p) => p.id === no.pavimento)?.nome ?? ''));
    partes.push(`<b>${esc(no.nome)}</b>`);
    (this.root.querySelector('[data-tour-meta]') as HTMLElement).innerHTML = partes.join(' · ');
    this.root.setAttribute('aria-label', `Tour 360° · ${empreendimento.nome} · ${t ? t.nome : c.nome}`);
    (this.root.querySelector('[data-tour-previa]') as HTMLElement).hidden = !this.indices.get(c.panos)?.[no.id]?.[v]?.previa;

    this.root.querySelectorAll<HTMLButtonElement>('[data-grupo]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.grupo === c.grupo)));
    const vs = this.indices.get(c.panos)?.[no.id] ?? {};
    const andar = this.root.querySelector('[data-tour-andar]') as HTMLElement;
    andar.hidden = !no.faixas;
    const hEff = no.noite ? this.hora : 'dia';
    andar.querySelectorAll<HTMLButtonElement>('[data-faixa]').forEach((b) => {
      const ok = !!vs[`${hEff}_${b.dataset.faixa}`];
      b.disabled = !ok;
      b.title = ok ? '' : 'Render desta faixa em produção';
      b.setAttribute('aria-pressed', String(b.dataset.faixa === this.faixa));
      b.classList.toggle('is-unidade', !!this.unidade && b.dataset.faixa === faixaDoAndar(Math.floor(Number(this.unidade) / 100)));
    });
    const hora = this.root.querySelector('[data-tour-hora]') as HTMLElement;
    hora.hidden = !no.noite;
    const fEff = no.faixas ? this.faixa : c.grupo === 'apartamento' ? 'media' : 'unica';
    hora.querySelectorAll<HTMLButtonElement>('[data-hora]').forEach((b) => {
      const ok = !!vs[`${b.dataset.hora}_${fEff}`];
      b.disabled = !ok;
      b.title = ok ? '' : 'Render em produção';
      b.textContent = b.dataset.hora === 'dia' ? (c.grupo === 'condominio' ? 'Fim de tarde' : 'Dia') : 'Noite';
      b.setAttribute('aria-pressed', String(v.startsWith(`${b.dataset.hora}_`)));
    });
    (this.root.querySelector('[data-tour-vista]') as HTMLElement).hidden = !no.faixas && !no.noite;
    (this.root.querySelector('[data-tour-lead]') as HTMLElement).textContent = t ? 'Quero este apartamento' : 'Falar com um consultor';
    this.root.querySelectorAll<HTMLButtonElement>('.tour__room').forEach((b) => b.setAttribute('aria-current', String(b.dataset.node === this.nodeId)));
  }

  /**
   * Lead a partir do tour (regra de ouro 2): leva tipologia, unidade, faixa e os ambientes visitados para o formulário
   * de contato do site. O formulário dentro do próprio tour entra na M-14.
   */
  private lead(): void {
    const t = this.conj.tipologia ?? conjunto(this.aptoId)?.tipologia ?? null;
    const detail = {
      tipologia: t?.id ?? null,
      unidade: this.unidade,
      faixa: FAIXAS.find((f) => f.id === this.faixa)?.nome ?? null,
      ambientes: [...this.visited.values()].filter((x, i, a) => a.indexOf(x) === i),
    };
    this.close();
    dispatchEvent(new CustomEvent('mirante:lead', { detail }));
  }

  private queueUrl(): void {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      if (!this.viewer) return;
      const p = this.viewer.getPosition();
      const apto = this.conj.grupo === 'apartamento';
      writeTourState({
        tour: this.conj.id,
        no: this.nodeId,
        faixa: apto ? this.faixa : null,
        hora: this.hora === 'noite' ? 'noite' : null,
        unidade: apto ? this.unidade : null,
        yaw: toDeg(utils.parseAngle(p.yaw)),
        pitch: toDeg(p.pitch),
      });
    });
  }

  /** dispose() de tudo (regra de ouro 9). */
  close(): void {
    if (!this.viewer) return;
    cancelAnimationFrame(this.raf);
    this.offs.forEach((f) => f());
    this.viewer.destroy();
    this.viewer = null;
    this.tour = null;
    this.map = null;
    this.markers = null;
    for (const u of this.urls.values()) URL.revokeObjectURL(u);
    this.urls.clear();
    this.root.remove();
    document.documentElement.classList.remove('tour-open');
    delete document.documentElement.dataset.tourReady;
    delete document.documentElement.dataset.tourFrame;
    writeTourState(null);
    this.onClose();
    this.lastFocus?.focus?.({ preventScroll: true });
  }
}
