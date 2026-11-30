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
import { TempoNo, track } from '../core/analytics';
import { CONJUNTOS, conjunto, type Conjunto, type NoTour } from './conjuntos';
import { writeTourState, type Faixa, type Hora, type TourState } from './link';
import { contexto, enviarWhatsApp, frase, linkDe, listaContexto, mensagem, registrarUnidade, registrarVisto } from '../site/lead';
import { Giroscopio } from './giroscopio';
import { prospectAtual } from '../personalization/prospect';
import { imagemAquecida, variantesDe } from './open';
import { desenharPoster } from './poster';

interface Level { width: number; cols: number; rows: number }
type Indice = Record<string, Record<string, { levels: Level[]; previa?: boolean }>>;

const BASE = import.meta.env.BASE_URL;
const LINK_ID = '__tour-link__'; // prefixo do virtual-tour para os pontos do minimapa
const deg = (d: number) => (d * Math.PI) / 180;
const toDeg = (r: number) => (r * 180) / Math.PI;
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
/** Zoom base do tour (PSV 0–100): grande-angular sem distorção exagerada nas bordas (PLAN §5, Escala). */
const ZOOM = 40;
const MIN_FOV = 35;
const MAX_FOV = 95;
/**
 * Maior nível de tiles (largura do equirretangular) que o tour pede: face de cubo equivalente = largura / 4, então
 * 8192 = 2048 por face (desktop) e 4096 = 1024 (celular, toque ou ?tier=low) — orçamento do CLAUDE.md. No celular o
 * 8192 nunca seria visto inteiro (DPR × FOV), só custaria rede e memória de textura.
 */
const MAX_LEVEL = matchMedia('(pointer: coarse), (max-width: 720px)').matches || params.tier === 'low' ? 4096 : 8192;
const FAIXAS = empreendimento.faixasDeVista as { id: Faixa; nome: string; andares: number[]; andarTour: number }[];
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const ord = (n: number) => `${n}º`;
/** Com ?p=: "por <logo | nome>" ao lado do empreendimento — o tour com a marca da incorporadora em volta (PLAN §2). */
function marcaProspect(): string {
  const p = prospectAtual();
  if (!p.slug) return '';
  const marca = p.logo ? `<img src="${esc(`${import.meta.env.BASE_URL}prospects/${p.logo}`)}" alt="${esc(p.nome)}" />` : `<b>${esc(p.nome)}</b>`;
  return `<span class="tour__by" data-logo="${p.logo ? 1 : 0}"><span class="tour__byl">por</span>${marca}</span>`;
}
const svg = (d: string) => `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const ICON = {
  play: svg('<path d="M8 5.5v13l10.5-6.5z"/>'),
  stop: svg('<rect x="7" y="7" width="10" height="10" rx="1"/>'),
  share: svg('<path d="M12 15V4M8 8l4-4 4 4"/><path d="M6 12v6.5A1.5 1.5 0 0 0 7.5 20h9a1.5 1.5 0 0 0 1.5-1.5V12"/>'),
  giro: svg('<rect x="8" y="3.5" width="8" height="17" rx="2"/><path d="M3.5 9.5a9 9 0 0 0 0 5M20.5 9.5a9 9 0 0 1 0 5"/>'),
};
const espera = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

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
  private coarse = matchMedia('(pointer: coarse)').matches;
  /** Modo guiado: token da volta atual (0 = desligado); qualquer toque/tecla zera e devolve o controle. */
  private guia = 0;
  private guiaSeq = 0;
  /** true só durante a panorâmica do próprio roteiro: parar o guiado no meio de uma troca de nó quebraria a transição do PSV. */
  private panando = false;
  private giro: Giroscopio | null = null;
  private toastT = 0;
  private primeiro = true;
  private poster: HTMLCanvasElement | null = null;
  /** Tempo por nó e variante (analytics, PLAN §8). */
  private tempo = new TempoNo();

  private constructor(
    private conj: Conjunto,
    state: TourState,
    private onClose: () => void,
  ) {
    this.nodeId = conj.inicio;
    // Unidade vinda do espelho (M-13): o andar dela define a faixa, se a tipologia bate.
    const u = state.unidade && conj.tipologia?.finais.includes(state.unidade.slice(-2)) ? state.unidade : null;
    this.unidade = u;
    registrarUnidade(u);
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
          <span class="tour__brand">${esc(empreendimento.nome)}${marcaProspect()}</span>
          <span class="tour__meta" data-tour-meta></span>
        </div>
        <span class="tour__tag" data-tour-previa hidden title="Render de conferência em baixa resolução; o final entra com o lote de render">Prévia de render</span>
        <div class="tour__tools" role="group" aria-label="Ferramentas do tour">
          <button type="button" class="tour__tool tour__tool--txt" data-tour-guia aria-pressed="false">${ICON.play}<span>Tour guiado</span></button>
          <button type="button" class="tour__tool" data-tour-giro aria-pressed="false" aria-label="Olhar movendo o celular" title="Olhar movendo o celular" hidden>${ICON.giro}</button>
          <button type="button" class="tour__tool" data-tour-share aria-label="Compartilhar este ambiente" title="Compartilhar este ambiente">${ICON.share}</button>
        </div>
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
      <div class="tour__legenda" data-tour-legenda hidden aria-live="polite">
        <p class="tour__legno"></p>
        <p class="tour__legtxt"></p>
        <span class="tour__legbar" aria-hidden="true"><i></i></span>
        <small>${this.coarse ? 'Toque na tela para assumir' : 'Arraste ou aperte uma tecla para assumir'}</small>
      </div>
      <p class="tour__toast" role="status" aria-live="polite" data-tour-toast hidden></p>
      <section class="tour-lead" data-tour-sheet hidden aria-labelledby="tour-lead-t">
        <header class="tour-lead__head">
          <div><p class="tour-lead__eyebrow">Atendimento pelo WhatsApp</p><h2 class="tour-lead__t" id="tour-lead-t"></h2></div>
          <button class="tour-lead__x" type="button" aria-label="Fechar o atendimento">
            <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="1.6" fill="none"/></svg>
          </button>
        </header>
        <p class="tour-lead__frase" data-tour-frase></p>
        <div data-tour-ctx></div>
        <form class="tour-lead__form" novalidate>
          <label>Nome<input name="nome" autocomplete="name" required></label>
          <label><span>Telefone <small>(opcional)</small></span><input name="tel" type="tel" autocomplete="tel" inputmode="tel"></label>
          <button class="tour-lead__send" type="submit">Enviar pelo WhatsApp</button>
          <p class="tour-lead__st" role="status" aria-live="polite" data-tour-st></p>
        </form>
      </section>
      <div class="tour__bottom">
        <nav class="tour__rooms" aria-label="Ambientes" data-tour-rooms></nav>
        <button class="tour__lead" type="button" data-tour-lead aria-expanded="false"></button>
      </div>`;
  }

  // ------------------------------------------------------------------------------------------ dados

  private async indice(c: Conjunto): Promise<Indice> {
    if (!this.indices.has(c.panos)) {
      this.indices.set(c.panos, (await variantesDe(c.panos)) as Indice);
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
    const all = this.indices.get(c.panos)![n.id]![v]!.levels;
    const levels = all.filter((l) => l.width <= MAX_LEVEL);
    return {
      baseUrl: `${base}/preview.jpg`,
      levels: levels.length ? levels : all.slice(0, 1),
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

  /**
   * Plantas do minimapa como PNG no tamanho nativo do SVG (as coordenadas dos pontos não mudam): o MapPlugin redesenha
   * a imagem no canvas a cada movimento, e um SVG é rasterizado de novo a cada drawImage (~0,5 s de main thread em 13 s
   * de arraste no perfil mobile da M-16). Sem canvas/toBlob, fica o SVG.
   */
  private async rasterizarPlantas(c: Conjunto): Promise<void> {
    await Promise.all(
      c.pavimentos.map(async (p) => {
        const k = `${c.id}/${p.id}`;
        if (this.urls.has(k)) return;
        const svg = URL.createObjectURL(new Blob([p.svg], { type: 'image/svg+xml' }));
        try {
          const img = new Image();
          img.src = svg;
          await img.decode();
          const cv = document.createElement('canvas');
          cv.width = img.naturalWidth;
          cv.height = img.naturalHeight;
          cv.getContext('2d')!.drawImage(img, 0, 0);
          const png = await new Promise<Blob | null>((r) => cv.toBlob(r, 'image/png'));
          if (!png) throw new Error('toBlob');
          if (!this.urls.has(k)) this.urls.set(k, URL.createObjectURL(png));
          URL.revokeObjectURL(svg);
        } catch {
          if (!this.urls.has(k)) this.urls.set(k, svg);
        }
      }),
    );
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
    await Promise.all([this.indice(conj), this.rasterizarPlantas(conj)]);
    performance.mark('tour:indice');

    const disponiveis = this.nodes(conj);
    if (!disponiveis.length) throw new Error(`tour ${conj.id}: nenhum panorama em ${conj.panos}`);
    const startId = (state.no && disponiveis.find((n) => n.id === state.no)?.id) || (disponiveis.find((n) => n.id === conj.inicio) ?? disponiveis[0]!).id;
    const startNo = this.no(startId)!;
    this.nodeId = startId;
    this.pavimento = startNo.pavimento;
    const fr = conj.pavimentos.find((p) => p.id === startNo.pavimento)!.frame;
    const lado = this.mobile ? 132 : 220;

    // Pôster (src/tour/poster.ts): o preview já aquecido aparece projetado na direção inicial antes do PSV subir;
    // sem preview aquecido (deep link na carga), ele entra assim que baixar, se o PSV ainda não tiver assumido.
    const vEl0 = this.root.querySelector('.tour__viewer') as HTMLElement;
    const previewUrl = `${BASE}${conj.panos}/${startNo.id}/${this.variante(startNo)}/preview.jpg`;
    const yaw0 = deg(state.yaw ?? startNo.inicial.yaw), pitch0 = deg(state.pitch ?? startNo.inicial.pitch);
    const pintar = (img: HTMLImageElement) => {
      if (this.poster || !this.root.isConnected || this.viewer?.state.ready) return;
      const c = desenharPoster(img, yaw0, pitch0, deg(MAX_FOV + (ZOOM / 100) * (MIN_FOV - MAX_FOV)), innerWidth / innerHeight);
      if (!c) return;
      this.poster = c;
      vEl0.after(c);
    };
    const quente = imagemAquecida(previewUrl);
    if (quente) {
      pintar(quente);
      // Deixa o navegador pintar o pôster antes do construtor do PSV (síncrono, segura o main thread).
      await new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r, 0)));
      performance.mark('tour:poster'); // já pintado (rAF + tarefa seguinte), antes do construtor do PSV
    } else {
      const img = new Image();
      img.src = previewUrl;
      img.decode().then(() => {
        pintar(img);
        if (this.poster) requestAnimationFrame(() => setTimeout(() => performance.mark('tour:poster'), 0));
      }, () => undefined);
    }

    const viewer = new Viewer({
      container: this.root.querySelector('.tour__viewer') as HTMLElement,
      // baseBlur: false — o preview já sai borrado do `npm run tiles`; o blur do PSV refazia isso no main thread (≈ 100–300 ms no celular).
      // resolution 32 (padrão 64): a esfera tem 32 × 16 segmentos = 512 grupos (um draw call cada) e o adaptador percorre
      // 2.880 vértices a cada movimento para achar os tiles visíveis, contra 2.048 grupos / 11.904 vértices. Basta ser ≥ o
      // maior número de colunas de tiles (16 no 8192); medido no perfil mobile da M-16.
      adapter: EquirectangularTilesAdapter.withConfig({ showErrorTile: false, baseBlur: false, resolution: 32 }),
      navbar: false,
      defaultZoomLvl: ZOOM,
      minFov: MIN_FOV,
      maxFov: MAX_FOV,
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
    performance.mark('tour:viewer');
    // DPR do tour: o tile mais fino (face 1024 no celular, 2048 no desktop) dá ~1–1,5 texel por px CSS no FOV base; acima
    // disso o PSV só gastaria GPU (DPR 3 no celular = 4× os pixels de 1,5, sem detalhe a mais). Orçamento: 30+ fps no celular.
    (viewer.renderer as unknown as { renderer: { setPixelRatio(r: number): void } }).renderer.setPixelRatio(Math.min(devicePixelRatio || 1, MAX_LEVEL <= 4096 ? 1.5 : 2));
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
    this.root.querySelector('[data-tour-lead]')!.addEventListener('click', () => this.lead(!this.root.classList.contains('is-lead')));
    this.root.querySelector('.tour-lead__x')!.addEventListener('click', () => this.lead(false));
    this.root.querySelector('.tour-lead__form')!.addEventListener('submit', (e) => this.enviarLead(e));
    this.root.querySelector('[data-tour-share]')!.addEventListener('click', () => void this.compartilhar());
    this.root.querySelector('[data-tour-guia]')!.addEventListener('click', () => (this.guia ? this.pararGuia() : void this.guiar()));
    if (this.coarse && Giroscopio.suportado()) {
      const b = this.root.querySelector<HTMLButtonElement>('[data-tour-giro]')!;
      b.hidden = false;
      b.addEventListener('click', () => void this.alternarGiro());
    }

    // Qualquer toque, arraste, rodinha ou tecla devolve o controle no modo guiado (o próprio botão alterna).
    const assumir = (e: Event) => {
      if (this.guia && !(e.target as Element | null)?.closest?.('[data-tour-guia]')) this.pararGuia();
    };
    this.root.addEventListener('pointerdown', assumir, true);
    vEl.addEventListener('wheel', assumir, { passive: true });
    // Giroscópio: o arraste manual vence; ao soltar, o celular continua dali.
    vEl.addEventListener('pointerdown', () => this.giro?.segurar(true));
    const solta = () => this.giro?.segurar(false);
    addEventListener('pointerup', solta);
    this.offs.push(() => removeEventListener('pointerup', solta));

    const key = (e: KeyboardEvent) => {
      if (this.guia && e.key !== 'Tab') this.pararGuia();
      if (e.key !== 'Escape') return;
      if (this.root.classList.contains('is-lead')) this.lead(false);
      else this.close();
    };
    addEventListener('keydown', key);
    this.offs.push(() => removeEventListener('keydown', key));
    // Recarregar logo depois de arrastar: grava a direção pendente antes de sair (o deep link é debounced).
    const flush = () => this.raf && (clearTimeout(this.raf), (this.raf = 0), this.writeUrl());
    addEventListener('pagehide', flush);
    this.offs.push(() => removeEventListener('pagehide', flush));
    (this.root.querySelector('.tour__close') as HTMLElement).focus({ preventScroll: true });

    await new Promise<void>((res) => viewer.addEventListener('ready', () => res(), { once: true }));
    performance.mark('tour:ready');
    // O PSV desenha o mesmo preview por baixo no próximo quadro: o pôster sai em crossfade (sem transição com reduced-motion).
    const p = this.poster;
    if (p) {
      requestAnimationFrame(() => p.classList.add('is-out'));
      setTimeout(() => p.remove(), reduced() ? 0 : 700);
      this.poster = null;
    }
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
    const first = this.primeiro;
    this.primeiro = false;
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
    const apto = this.conj.grupo === 'apartamento';
    registrarVisto(this.conj.nome, this.rotulo(no, v), this.conj.tipologia?.id ?? null, apto && no.faixas ? this.faixa : null);
    this.tempo.entrar(this.tempoProps(no, v));
    // Assenta o avanço da transição: volta à grande-angular base devagar (no modo guiado, quem anima é o roteiro).
    if (!first && !this.trocandoVariante && !this.guia && this.viewer && !reduced()) void this.viewer.animate({ zoom: ZOOM, speed: 1400 });
    this.trocandoVariante = false;
    this.renderUi();
    this.queueUrl();
  }

  private tempoProps(n: NoTour, v: string | null) {
    return { conjunto: this.conj.id, no: n.id, nome: n.nome, grupo: this.conj.nome, variante: v, unidade: this.unidade, guiado: !!this.guia };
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
    track('vista_trocada', { conjunto: this.conj.id, no: this.nodeId, faixa, hora, deFaixa: this.faixa, deHora: this.hora, guiado: !!this.guia });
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
    // O tempo passa a contar na variante nova (se o PSV avisar a troca de nó de novo, o trecho de 0 s é descartado).
    this.tempo.entrar(this.tempoProps(atual, v));
    this.renderRooms();
    this.queueUrl();
  }

  private async setConjunto(id: string): Promise<void> {
    const c = conjunto(id);
    if (!c || !this.tour) return;
    await Promise.all([this.indice(c), this.rasterizarPlantas(c)]);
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
          <img src="${BASE}${this.conj.panos}/${n.id}/${this.variante(n)}/thumb.jpg" alt="" width="160" height="90" loading="lazy" fetchpriority="low" decoding="async">
          <span>${esc(n.nome)}</span></button>`,
      )
      .join('');
    // Pela barra (salto, não caminhada): chega olhando para a direção inicial do ambiente, com crossfade.
    nav.querySelectorAll<HTMLButtonElement>('.tour__room').forEach((b) =>
      b.addEventListener('click', () => {
        const n = this.no(b.dataset.node);
        if (!n || n.id === this.nodeId) return;
        void this.tour?.setCurrentNode(n.id, { effect: 'fade', speed: reduced() ? 400 : 700, rotation: false, showLoader: false, rotateTo: { yaw: deg(n.inicial.yaw), pitch: deg(n.inicial.pitch) }, zoomTo: reduced() ? (this.viewer?.getZoomLevel() ?? ZOOM) : ZOOM }); // reduced-motion: sem zoom na troca (regra de ouro 8)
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

  // ------------------------------------------------------------------------------------------ lead (M-14)

  private sheet = () => this.root.querySelector('[data-tour-sheet]') as HTMLElement;

  /** Contexto do lead neste ponto do tour: a tipologia que está na tela, a unidade de onde veio, a faixa escolhida. */
  private leadCtx() {
    const apto = this.conj.grupo === 'apartamento';
    return contexto(apto ? { tipologia: this.conj.tipologia?.id ?? null, unidade: this.unidade, faixa: this.faixa } : {});
  }

  /**
   * "Quero este apartamento" (regra de ouro 2): o formulário abre dentro do tour, sem tirar a pessoa da cena, e já
   * mostra o que vai junto (unidade, tipologia, faixa, ambientes vistos). Nome + telefone e vai para o WhatsApp.
   */
  private lead(abrir: boolean): void {
    const sh = this.sheet();
    const btn = this.root.querySelector('[data-tour-lead]') as HTMLElement;
    if (abrir) {
      this.pararGuia();
      const c = this.leadCtx();
      const t = this.conj.tipologia;
      (sh.querySelector('#tour-lead-t') as HTMLElement).textContent = this.unidade ? `Quero o ${this.unidade}` : t ? 'Quero este apartamento' : 'Falar com um consultor';
      (sh.querySelector('[data-tour-frase]') as HTMLElement).textContent = 'O consultor recebe a mensagem já com o que você viu:';
      (sh.querySelector('[data-tour-ctx]') as HTMLElement).replaceChildren(listaContexto(c, 'tour-lead__dl'));
      (sh.querySelector('[data-tour-st]') as HTMLElement).textContent = '';
    }
    sh.hidden = !abrir;
    btn.setAttribute('aria-expanded', String(abrir));
    this.root.classList.toggle('is-lead', abrir);
    if (abrir) (sh.querySelector('[name="nome"]') as HTMLInputElement).focus({ preventScroll: true });
    else if (document.activeElement && sh.contains(document.activeElement)) btn.focus({ preventScroll: true });
  }

  private enviarLead(e: Event): void {
    e.preventDefault();
    const form = e.target as HTMLFormElement;
    const st = this.sheet().querySelector('[data-tour-st]') as HTMLElement;
    const nome = String(new FormData(form).get('nome') ?? '').trim();
    if (!nome) {
      st.textContent = 'Diga seu nome para o consultor saber com quem fala.';
      (form.querySelector('[name="nome"]') as HTMLInputElement).focus();
      return;
    }
    const c = this.leadCtx();
    const tel = String(new FormData(form).get('tel') ?? '').trim();
    enviarWhatsApp(mensagem(c, { nome, tel, link: linkDe(c, this.estado().toString()) }), { origem: 'tour', via: this.conj.id }, c);
    st.textContent = `Abrindo o WhatsApp… ${frase(c)}`;
  }

  // ------------------------------------------------------------------------------------------ compartilhar

  /** Deep link do nó e da direção atual (regra de ouro 3), sem os parâmetros de dev. */
  private async compartilhar(): Promise<void> {
    this.writeUrl();
    track('ambiente_compartilhado', { conjunto: this.conj.id, no: this.nodeId });
    const q = new URLSearchParams(location.search);
    for (const k of ['frame', 'tier', 'debug']) q.delete(k);
    const url = `${location.origin}${location.pathname}?${q}`;
    const no = this.no();
    if (this.coarse && navigator.share) {
      try {
        await navigator.share({ title: `${empreendimento.nome} · ${no?.nome ?? 'Tour 360°'}`, url });
        return;
      } catch (err) {
        if ((err as DOMException).name === 'AbortError') return;
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      this.toast(`Link ${no ? `de ${no.nome.toLowerCase()}` : 'deste ambiente'} copiado, nesta mesma direção.`);
    } catch {
      this.toast(url);
    }
  }

  private toast(txt: string, ms = 2800): void {
    const el = this.root.querySelector('[data-tour-toast]') as HTMLElement;
    el.textContent = txt;
    el.hidden = false;
    clearTimeout(this.toastT);
    this.toastT = window.setTimeout(() => (el.hidden = true), ms);
  }

  // ------------------------------------------------------------------------------------------ giroscópio

  private async alternarGiro(): Promise<void> {
    const b = this.root.querySelector('[data-tour-giro]') as HTMLElement;
    if (this.giro) {
      this.giro.dispose();
      this.giro = null;
      b.setAttribute('aria-pressed', 'false');
      return;
    }
    this.pararGuia();
    const g = new Giroscopio(this.viewer!);
    const ok = await g.ligar();
    if (!ok) {
      g.dispose();
      this.toast('Este aparelho não liberou o giroscópio. Arraste para olhar.');
      return;
    }
    this.giro = g;
    track('giroscopio', { conjunto: this.conj.id });
    b.setAttribute('aria-pressed', 'true');
    this.toast('Mova o celular para olhar. Arrastar continua valendo.');
  }

  // ------------------------------------------------------------------------------------------ modo guiado

  private faixaContraste(f: Faixa): Faixa {
    return f === 'baixa' ? 'alta' : 'baixa';
  }

  /** Passos do roteiro que existem agora (nó com panorama; o de contraste só se a outra faixa já foi renderizada). */
  private passos() {
    const vs = this.indices.get(this.conj.panos) ?? {};
    return this.conj.guiado.filter((p) => {
      const n = this.no(p.no);
      if (!n || !this.variante(n)) return false;
      if (!p.contraste) return true;
      return n.faixas && !!vs[n.id]?.[`dia_${this.faixaContraste(this.faixa)}`];
    });
  }

  /**
   * Tour guiado: a câmera percorre os ambientes sozinha, com uma legenda curta em cada um (PLAN §4.4). Em cada nó,
   * panorâmica lenta em volta da direção inicial; na sacada, a mesma cena na faixa oposta ("cada andar, uma vista").
   * Com reduced-motion: sem panorâmica nem zoom (regra de ouro 8), só crossfade e a legenda por alguns segundos.
   * Qualquer toque, arraste ou tecla devolve o controle.
   */
  private async guiar(): Promise<void> {
    const passos = this.passos();
    if (!passos.length || !this.viewer || !this.tour) return;
    this.lead(false);
    if (this.giro) void this.alternarGiro();
    const tk = (this.guia = ++this.guiaSeq);
    const vivo = () => this.guia === tk && !!this.viewer;
    const rm = reduced();
    const faixaBase = this.faixa;
    track('tour_guiado', { conjunto: this.conj.id, passos: passos.length });
    this.setGuiaUi(true);
    const leg = this.root.querySelector('[data-tour-legenda]') as HTMLElement;
    const bar = leg.querySelector('i') as HTMLElement;

    for (let i = 0; i < passos.length; i++) {
      const p = passos[i]!;
      const n = this.no(p.no)!;
      const ini = n.inicial;
      const de = rm ? ini.yaw : ini.yaw - p.giro / 2;
      const fx = p.contraste ? this.faixaContraste(faixaBase) : faixaBase;
      if (n.id !== this.nodeId) {
        await this.tour.setCurrentNode(n.id, { effect: 'fade', speed: rm ? 500 : 1100, rotation: false, showLoader: false, rotateTo: { yaw: deg(de), pitch: deg(ini.pitch) }, zoomTo: rm ? (this.viewer?.getZoomLevel() ?? ZOOM) : ZOOM });
        if (!vivo()) return;
        if (fx !== this.faixa) this.setVariante(fx, this.hora);
      } else if (fx !== this.faixa) {
        this.setVariante(fx, this.hora); // mesma cena, outra faixa: crossfade na mesma direção
        await espera(rm ? 600 : 1300);
      } else if (!rm) {
        await this.panoramica({ yaw: deg(de), pitch: deg(ini.pitch), zoom: ZOOM, speed: 1200 });
      }
      if (!vivo()) return;

      const andar = FAIXAS.find((f) => f.id === this.faixa)?.andarTour ?? '';
      (leg.querySelector('.tour__legno') as HTMLElement).textContent = `${i + 1} / ${passos.length} · ${n.nome}`;
      (leg.querySelector('.tour__legtxt') as HTMLElement).textContent = p.legenda.replace('{andar}', String(andar));
      leg.hidden = false;
      const dur = rm ? 6500 : Math.max(6500, p.giro * 110);
      bar.style.transition = 'none';
      bar.style.transform = `scaleX(${i / passos.length})`;
      void bar.offsetWidth;
      bar.style.transition = `transform ${dur}ms linear`;
      bar.style.transform = `scaleX(${(i + 1) / passos.length})`;

      if (rm) await espera(dur);
      else {
        await this.panoramica({ yaw: deg(ini.yaw + p.giro / 2), pitch: deg(ini.pitch), speed: dur });
        await espera(500);
      }
      if (!vivo()) return;
    }
    // Fim: volta para a faixa de partida (na planta da unidade) e oferece o atendimento.
    if (this.faixa !== faixaBase) this.setVariante(faixaBase, this.hora);
    this.pararGuia();
    track('tour_guiado_fim', { conjunto: this.conj.id });
    this.toast(this.conj.tipologia ? 'Fim do tour guiado. Gostou? “Quero este apartamento” manda tudo o que você viu.' : 'Fim do tour guiado.', 4800);
  }

  private async panoramica(o: { yaw: number; pitch: number; zoom?: number; speed: number }): Promise<void> {
    if (!this.viewer) return;
    this.panando = true;
    try {
      await this.viewer.animate(o);
    } finally {
      this.panando = false;
    }
  }

  private pararGuia(): void {
    if (!this.guia) return;
    this.guia = 0;
    if (this.panando) void this.viewer?.stopAnimation();
    this.setGuiaUi(false);
  }

  private setGuiaUi(on: boolean): void {
    const b = this.root.querySelector('[data-tour-guia]') as HTMLElement;
    b.setAttribute('aria-pressed', String(on));
    b.innerHTML = on ? `${ICON.stop}<span>Parar</span>` : `${ICON.play}<span>Tour guiado</span>`;
    b.setAttribute('aria-label', on ? 'Parar o tour guiado' : 'Tour guiado');
    this.root.classList.toggle('is-guiado', on);
    if (!on) (this.root.querySelector('[data-tour-legenda]') as HTMLElement).hidden = true;
  }

  // ------------------------------------------------------------------------------------------ URL

  private estado(): URLSearchParams {
    const q = new URLSearchParams();
    if (!this.viewer) return q;
    const p = this.viewer.getPosition();
    const apto = this.conj.grupo === 'apartamento';
    q.set('tour', this.conj.id);
    q.set('no', this.nodeId);
    if (apto) q.set('faixa', this.faixa);
    if (this.hora === 'noite') q.set('hora', 'noite');
    if (apto && this.unidade) q.set('unidade', this.unidade);
    q.set('yaw', String(Math.round(toDeg(utils.parseAngle(p.yaw)))));
    q.set('pitch', String(Math.round(toDeg(p.pitch))));
    return q;
  }

  private writeUrl(): void {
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
  }

  /**
   * Deep link (regra de ouro 3) gravado 300 ms depois do último movimento: um replaceState por quadro custava ~0,9 s de
   * main thread a cada 25 s de arraste no celular (M-16) e o Chrome ainda limita a frequência. Compartilhar grava na hora.
   */
  private queueUrl(): void {
    clearTimeout(this.raf);
    this.raf = window.setTimeout(() => {
      this.raf = 0;
      this.writeUrl();
    }, 300);
  }

  /** dispose() de tudo (regra de ouro 9). */
  close(): void {
    if (!this.viewer) return;
    clearTimeout(this.raf);
    clearTimeout(this.toastT);
    this.guia = 0;
    this.giro?.dispose();
    this.giro = null;
    this.offs.forEach((f) => f());
    this.tempo.dispose();
    // Fechar no meio de um crossfade: o destroy() do PSV não cancela a animação da transição, e o próximo quadro dela
    // lia uma malha já descartada (erro no console). Cancela antes.
    (this.viewer.state as unknown as { transitionAnimation?: { cancel?: () => void } | null }).transitionAnimation?.cancel?.();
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
