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
import { tipologia } from '../site/tipologias';
import tourData from '../data/tour.json';
import { writeTourState, type TourState } from './link';

type Conjunto = (typeof tourData.conjuntos)[number];
type No = Conjunto['nos'][number];
interface TilesInfo {
  levels: { width: number; cols: number; rows: number }[];
}

const BASE = import.meta.env.BASE_URL;
const deg = (d: number) => (d * Math.PI) / 180;
const toDeg = (r: number) => (r * 180) / Math.PI;
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
/** Zoom base do tour (PSV 0–100): grande-angular sem distorção exagerada nas bordas (PLAN §5, Escala). */
const ZOOM = 40;

/**
 * Yaw da seta de A para B, calculado das posições na planta (nada de chute manual).
 * Com `sphereCorrection.pan = -yawPlanta`, yaw 0 = norte da planta em todo nó; rumo medido no sentido horário.
 */
function bearing(a: No, b: No): number {
  const [ax = 0, ay = 0] = a.pos;
  const [bx = 0, by = 0] = b.pos;
  return Math.atan2(bx - ax, -(by - ay));
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * Tour 360° em tela cheia por cima do site (PLAN §4.4). Protótipo M-3: virtual-tour (setas 3D no chão) + markers
 * (hotspots discretos) + map (planta com cone) + preview borrado → tiles + deep link. Tudo sai de `tour.json`.
 */
export class TourApp {
  static async open(state: TourState, onClose: () => void): Promise<{ close: () => void }> {
    const conj = tourData.conjuntos.find((c) => c.id === state.tour);
    if (!conj) throw new Error(`tour ${state.tour} não existe`);
    const app = new TourApp(conj, onClose);
    await app.start(state);
    return { close: () => app.close() };
  }

  private root: HTMLElement;
  private viewer: Viewer | null = null;
  private tour: VirtualTourPlugin | null = null;
  private visited = new Set<string>();
  private nodeId: string;
  private raf = 0;
  private offs: (() => void)[] = [];
  private lastFocus = document.activeElement as HTMLElement | null;

  private constructor(
    private conj: Conjunto,
    private onClose: () => void,
  ) {
    this.nodeId = conj.inicio;
    const tip = tipologia(conj.tipologia);
    this.root = document.createElement('div');
    this.root.className = 'tour';
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-modal', 'true');
    this.root.setAttribute('aria-label', `Tour 360° · ${empreendimento.nome} · ${conj.nome}`);
    this.root.innerHTML = `
      <header class="tour__top">
        <div class="tour__ctx">
          <span class="tour__brand">${esc(empreendimento.nome)}</span>
          <span class="tour__meta">${esc(conj.nome)}${tip ? ` · ${tip.area.privativa} m²` : ''} · <b data-tour-room></b></span>
        </div>
        ${conj.teste ? '<span class="tour__tag" title="Panoramas CC0 do Poly Haven no lugar dos renders">Prévia · panoramas de teste</span>' : ''}
        <button class="tour__close" type="button" aria-label="Fechar o tour">
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="1.6" fill="none"/></svg>
        </button>
      </header>
      <div class="tour__viewer"></div>
      <nav class="tour__rooms" aria-label="Ambientes">
        ${conj.nos
          .map(
            (n) => `<button type="button" class="tour__room" data-node="${n.id}">
              <img src="${BASE}${conj.panos}/${n.id}/thumb.jpg" alt="" width="160" height="90" loading="lazy">
              <span>${esc(n.nome)}</span></button>`,
          )
          .join('')}
      </nav>`;
  }

  private async start(state: TourState): Promise<void> {
    const { conj } = this;
    document.body.appendChild(this.root);
    document.documentElement.classList.add('tour-open');

    const tiles = await Promise.all(
      conj.nos.map((n) => fetch(`${BASE}${conj.panos}/${n.id}/tiles.json`).then((r) => r.json() as Promise<TilesInfo>)),
    );
    const byId = new Map(conj.nos.map((n) => [n.id, n]));
    const { pxPorM } = conj.planta;
    const nodes: VirtualTourNode[] = conj.nos.map((n, i) => {
      const base = `${BASE}${conj.panos}/${n.id}`;
      return {
        id: n.id,
        name: n.nome,
        thumbnail: `${base}/thumb.jpg`,
        panorama: {
          baseUrl: `${base}/preview.jpg`,
          levels: tiles[i]!.levels,
          tileUrl: (col: number, row: number, level: number) => `${base}/${level}/${col}_${row}.jpg`,
        },
        sphereCorrection: { pan: deg(-n.yawPlanta) },
        links: n.links.flatMap((id) => {
          const to = byId.get(id);
          return to ? [{ nodeId: id, position: { yaw: bearing(n, to), pitch: 0 } }] : [];
        }),
        map: { x: (n.pos[0] ?? 0) * pxPorM, y: (n.pos[1] ?? 0) * pxPorM },
        markers: n.hotspots.slice(0, 3).map((h) => ({
          id: `${n.id}-${h.id}`,
          position: { yaw: deg(h.yaw), pitch: deg(h.pitch) },
          html: '<span class="tour-spot__dot"></span>',
          size: { width: 30, height: 30 },
          className: 'tour-spot',
          tooltip: { content: `<strong>${esc(h.titulo)}</strong><p>${esc(h.texto)}</p>`, trigger: 'click', position: 'top center', className: 'tour-card' },
        })),
      };
    });

    const startNo = (state.no && byId.get(state.no)) || byId.get(conj.inicio)!;
    this.nodeId = startNo.id;
    const startYaw = deg(state.yaw ?? startNo.inicial.yaw);
    const startPitch = deg(state.pitch ?? startNo.inicial.pitch);
    const mobile = matchMedia('(max-width: 720px)').matches;

    const viewer = new Viewer({
      container: this.root.querySelector('.tour__viewer') as HTMLElement,
      adapter: EquirectangularTilesAdapter.withConfig({ showErrorTile: false, baseBlur: true }),
      navbar: false,
      defaultZoomLvl: ZOOM,
      minFov: 35,
      maxFov: 95,
      defaultYaw: startYaw,
      defaultPitch: startPitch,
      mousewheelCtrlKey: false,
      touchmoveTwoFingers: false,
      moveInertia: !reduced(),
      loadingTxt: '',
      lang: { loading: 'Carregando' },
      plugins: [
        MarkersPlugin,
        MapPlugin.withConfig({
          position: mobile ? 'top right' : 'bottom left',
          size: mobile ? '132px' : '220px',
          shape: 'square',
          static: true,
          // planta inteira dentro do quadro: lado do minimapa / largura da planta em px
          defaultZoom: Math.round(((mobile ? 132 : 220) / (conj.planta.larguraM * pxPorM)) * 100 * 0.92),
          minZoom: 20,
          center: { x: (conj.planta.larguraM * pxPorM) / 2, y: (conj.planta.alturaM * pxPorM) / 2 },
          minimizeOnHotspotClick: false,
          coneColor: '#c8a46a',
          coneSize: 34,
          pinSize: 22,
          spotStyle: { size: 12, color: '#e9e4da', hoverColor: '#c8a46a', borderSize: 0 },
          buttons: { maximize: false, close: mobile, reset: false, north: false },
        }),
        VirtualTourPlugin.withConfig({
          positionMode: 'manual',
          renderMode: '3d',
          preload: true,
          showLinkTooltip: false,
          map: {
            imageUrl: `${BASE}${conj.planta.imagem}`,
            size: { width: conj.planta.larguraM * pxPorM, height: conj.planta.alturaM * pxPorM },
            recenter: false,
          },
          transitionOptions: (to, from) => this.transition(to, from),
          startNodeId: startNo.id,
          nodes,
        }),
      ],
    });
    this.viewer = viewer;
    this.tour = viewer.getPlugin(VirtualTourPlugin) as VirtualTourPlugin;

    this.tour.addEventListener('node-changed', ({ node }) => this.onNode(node.id));
    viewer.addEventListener('position-updated', () => this.queueUrl());
    this.onNode(startNo.id);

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
    this.root.querySelectorAll<HTMLButtonElement>('.tour__room').forEach((b) =>
      b.addEventListener('click', () => {
        if (b.dataset.node && b.dataset.node !== this.nodeId) void this.tour?.setCurrentNode(b.dataset.node);
      }),
    );
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') this.close();
    };
    addEventListener('keydown', key);
    this.offs.push(() => removeEventListener('keydown', key));
    (this.root.querySelector('.tour__close') as HTMLElement).focus({ preventScroll: true });

    await new Promise<void>((res) => viewer.addEventListener('ready', () => res(), { once: true }));
    document.documentElement.dataset.tourReady = '';
  }

  /** Crossfade + leve avanço na direção do link (CLAUDE.md, armadilhas); sem giro nem zoom com reduced-motion. */
  private transition(_to: VirtualTourNode, from?: VirtualTourNode) {
    if (!from || reduced()) return { effect: 'fade' as const, speed: 600, rotation: false, showLoader: false };
    const v = this.viewer!;
    v.zoom(ZOOM); // garante a base antes do avanço
    return { effect: 'fade' as const, speed: '12rpm', rotation: true, showLoader: false, zoomTo: ZOOM + 14 };
  }

  private onNode(id: string): void {
    const first = this.visited.size === 0;
    this.nodeId = id;
    this.visited.add(id);
    const no = this.conj.nos.find((n) => n.id === id);
    (this.root.querySelector('[data-tour-room]') as HTMLElement).textContent = no?.nome ?? '';
    this.root.querySelectorAll<HTMLButtonElement>('.tour__room').forEach((b) => b.setAttribute('aria-current', String(b.dataset.node === id)));
    // Assenta o avanço da transição: volta à grande-angular base devagar.
    if (!first && this.viewer && !reduced()) void this.viewer.animate({ zoom: ZOOM, speed: 1400 });
    this.queueUrl();
  }

  private queueUrl(): void {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      if (!this.viewer) return;
      const p = this.viewer.getPosition();
      writeTourState({ tour: this.conj.id, no: this.nodeId, yaw: toDeg(utils.parseAngle(p.yaw)), pitch: toDeg(p.pitch) });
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
    this.root.remove();
    document.documentElement.classList.remove('tour-open');
    delete document.documentElement.dataset.tourReady;
    writeTourState(null);
    this.onClose();
    this.lastFocus?.focus?.({ preventScroll: true });
  }
}
