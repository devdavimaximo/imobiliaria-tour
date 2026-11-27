import { Box3, BoxGeometry, Color, MathUtils, Mesh, MeshBasicNodeMaterial, PerspectiveCamera, PlaneGeometry, Ray, Vector2, Vector3 } from 'three/webgpu';
import type { Material, Scene, WebGPURenderer } from 'three/webgpu';
import { color, mix, positionWorld, smoothstep } from 'three/tsl';
import torre from '../data/torre.json';
import { ROOF, TOP, andarY } from '../tower/TowerBuilder';
import { setOverlay } from '../tower/overlay';
import { acesas, espelho } from './store';
import { PRIMEIRO, ULTIMO, indiceFachada, unidade } from './unidades';

/**
 * Espelho de vendas em 3D (PLAN §4.3). Não tem renderer nem loop próprios: usa a MESMA cena e o MESMO canvas do hero
 * (canvas fixo atrás do site). Quando a seção #espelho está na tela, o canvas é limpo na cor do fundo e a torre é
 * desenhada só no retângulo do palco (viewport + scissor); o entorno some e a torre vira maquete sobre um tampo.
 * Andar sob o mouse e andar fixado vêm por raio contra a caixa da torre (altura → andar). Arrastar gira a maquete;
 * abrir uma unidade gira até a quina dela. O destaque é desenhado no shader da fachada (`tower/overlay.ts`).
 */
const M = torre.massa, S = torre.sacadaCanto;
const HW = M.largura / 2, HD = M.profundidade / 2;
const FUNDO = new Color('#14161a');
const AZ0 = -0.62;

export class SalesView {
  readonly camera = new PerspectiveCamera(26, 1, 1, 900);
  private readonly reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  private readonly hit = new Box3(new Vector3(-HW - 0.8, M.terreo, -HD - 0.8), new Vector3(HW + 0.8, ROOF, HD + 0.8));
  private readonly ray = new Ray();
  private readonly ndc = new Vector2();
  private readonly tmp = new Vector3();
  private readonly target = new Vector3(0, TOP / 2, 0);
  private readonly parts: { mesh: Mesh; dispose(): void }[] = [];
  private az = AZ0;
  private azAlvo = AZ0;
  private zoom = 0;
  private alvoY = TOP / 2;
  private aspect = 1;
  private reserva = 0;
  private drag: { id: number; x: number; az: number; moved: boolean } | null = null;
  private offs: (() => void)[] = [];
  private unidadeVista: string | null = null;
  private on = false;

  constructor(
    private readonly scene: Scene,
    private readonly stage: HTMLElement,
    tampo: Material | null,
  ) {
    // Maquete: tampo com o chão assado (sombra de contato da torre) e base escura.
    const W = 2 * (HW + S.balanco) + 14, D = 2 * (HD + S.balanco) + 12;
    const topGeo = new PlaneGeometry(W, D);
    const topMat = tampo ?? new MeshBasicNodeMaterial({ color: '#7d756a' });
    const top = new Mesh(topGeo, topMat);
    top.rotation.x = -Math.PI / 2;
    top.position.y = 0.01;
    const baseGeo = new BoxGeometry(W, 1.6, D);
    const baseMat = new MeshBasicNodeMaterial();
    baseMat.colorNode = mix(color('#0f1114'), color('#2a2c30'), smoothstep(-1.6, 0, positionWorld.y));
    const base = new Mesh(baseGeo, baseMat);
    base.position.y = -0.8;
    for (const mesh of [top, base]) {
      mesh.visible = false;
      scene.add(mesh);
    }
    this.parts.push({ mesh: top, dispose: () => topGeo.dispose() }, { mesh: base, dispose: () => (baseGeo.dispose(), baseMat.dispose()) });

    // Estado → destaque na fachada + câmera.
    this.offs.push(
      espelho.subscribe((s) => {
        const u = unidade(s.unidade);
        setOverlay({ on: this.on, hover: s.hover, sel: s.andar, unit: u ? indiceFachada(u) : null, lit: acesas(s) });
        if (u && u.id !== this.unidadeVista) this.azAlvo = this.az + wrap(Math.atan2(u.sx, u.sz) - this.az);
        this.unidadeVista = u?.id ?? null;
        this.alvoY = s.andar ? MathUtils.lerp(TOP / 2, andarY(s.andar) + M.peDireito / 2, 0.3) : TOP / 2;
      }),
    );
    this.pointer();
  }

  /** Liga/desliga a maquete e o destaque (o hero usa a mesma cena). */
  ativo(on: boolean): void {
    if (on === this.on) return;
    this.on = on;
    for (const p of this.parts) p.mesh.visible = on;
    const s = espelho.get();
    const u = unidade(s.unidade);
    setOverlay({ on, hover: s.hover, sel: s.andar, unit: u ? indiceFachada(u) : null, lit: acesas(s) });
  }

  /** Desenha a torre no retângulo do palco (px CSS do canvas fixo em tela cheia). */
  render(three: WebGPURenderer, dt: number): void {
    const r = this.stage.getBoundingClientRect();
    three.setClearColor(FUNDO, 1);
    three.setScissorTest(false);
    three.setViewport(0, 0, innerWidth, innerHeight);
    three.clear();
    if (r.bottom <= 0 || r.top >= innerHeight || r.width < 2 || r.height < 2) return;

    // O elevador ocupa a borda direita do palco: a torre se enquadra no resto (desloca pelo filmOffset).
    const elev = this.stage.querySelector<HTMLElement>('.elev')?.getBoundingClientRect();
    const reserva = elev ? Math.min(r.right - elev.left + 12, r.width * 0.4) : 0;
    this.update(dt, r.width / r.height, reserva / r.width);
    three.setViewport(r.left, r.top, r.width, r.height);
    three.setScissor(r.left, r.top, r.width, r.height);
    three.setScissorTest(true);
    const auto = three.autoClear;
    three.autoClear = false;
    three.render(this.scene, this.camera);
    three.autoClear = auto;
    three.setScissorTest(false);
    three.setViewport(0, 0, innerWidth, innerHeight);
  }

  private update(dt: number, aspect: number, reserva: number): void {
    const k = this.reduced ? 1 : 1 - Math.exp(-dt * 5);
    if (!this.drag) this.az += (this.azAlvo - this.az) * k;
    const temAndar = espelho.get().andar !== null;
    this.zoom += ((temAndar ? 1 : 0) - this.zoom) * k;
    this.target.y += (this.alvoY - this.target.y) * k;

    if (aspect !== this.aspect || reserva !== this.reserva) {
      this.aspect = aspect;
      this.reserva = reserva;
      this.camera.aspect = aspect;
      // filmOffset desloca `skew / filmWidth × near` no plano próximo; meia reserva da largura = desloca o centro.
      const t = Math.tan(MathUtils.degToRad(this.camera.fov / 2));
      this.camera.filmOffset = (reserva / 2) * this.camera.getFilmWidth() * 2 * t * aspect;
      this.camera.updateProjectionMatrix();
    }
    // Enquadramento: a torre inteira (com sacadas e tampo) cabe no palco, na vertical e na horizontal.
    const t = Math.tan(MathUtils.degToRad(this.camera.fov / 2));
    const halfH = TOP / 2 + 3, halfW = Math.hypot(HW + S.balanco, HD + S.balanco) + 2;
    const r = Math.max(halfH / t, halfW / (t * aspect * (1 - reserva))) * (1.08 - this.zoom * 0.08) + 8;
    const el = MathUtils.degToRad(9);
    this.camera.position.set(Math.sin(this.az) * Math.cos(el) * r, this.target.y + Math.sin(el) * r, Math.cos(this.az) * Math.cos(el) * r);
    this.camera.lookAt(this.target);
  }

  /** Andar sob um ponto do palco (px relativos ao palco), ou null. */
  private andarEm(x: number, y: number): number | null {
    const r = this.stage.getBoundingClientRect();
    this.ndc.set((x / r.width) * 2 - 1, -(y / r.height) * 2 + 1);
    this.camera.updateMatrixWorld();
    this.ray.origin.setFromMatrixPosition(this.camera.matrixWorld);
    this.ray.direction.set(this.ndc.x, this.ndc.y, 0.5).unproject(this.camera).sub(this.ray.origin).normalize();
    const p = this.ray.intersectBox(this.hit, this.tmp);
    if (!p) return null;
    const a = Math.floor((p.y - M.terreo) / M.peDireito) + PRIMEIRO;
    return a >= PRIMEIRO && a <= ULTIMO ? a : null;
  }

  private pointer(): void {
    const el = this.stage;
    const local = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top] as const;
    };
    const onMove = (e: PointerEvent) => {
      if (this.drag && e.pointerId === this.drag.id) {
        const dx = e.clientX - this.drag.x;
        if (Math.abs(dx) > 6) this.drag.moved = true;
        if (this.drag.moved) {
          this.az = this.azAlvo = this.drag.az - dx * 0.008;
          espelho.set({ hover: null });
        }
        return;
      }
      if (e.pointerType !== 'mouse') return;
      espelho.set({ hover: this.andarEm(...local(e)) });
    };
    const onDown = (e: PointerEvent) => {
      if (e.button !== 0 || (e.target as HTMLElement).closest('button, a')) return;
      this.drag = { id: e.pointerId, x: e.clientX, az: this.az, moved: false };
    };
    const onUp = (e: PointerEvent) => {
      const d = this.drag;
      if (!d || e.pointerId !== d.id) return;
      this.drag = null;
      if (d.moved) return;
      const a = this.andarEm(...local(e));
      if (a !== null) {
        const s = espelho.get();
        espelho.set({ andar: a, unidade: s.unidade && unidade(s.unidade)?.andar === a ? s.unidade : null });
      }
    };
    const onLeave = (e: PointerEvent) => {
      if (e.pointerType === 'mouse' && !this.drag) espelho.set({ hover: null });
    };
    const onCancel = () => (this.drag = null);
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerdown', onDown);
    addEventListener('pointerup', onUp);
    el.addEventListener('pointerleave', onLeave);
    el.addEventListener('pointercancel', onCancel);
    el.classList.add('is-3d');
    this.offs.push(() => {
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerdown', onDown);
      removeEventListener('pointerup', onUp);
      el.removeEventListener('pointerleave', onLeave);
      el.removeEventListener('pointercancel', onCancel);
      el.classList.remove('is-3d');
    });
  }

  dispose(): void {
    for (const off of this.offs) off();
    for (const p of this.parts) {
      p.mesh.removeFromParent();
      p.dispose();
    }
    setOverlay({ on: false, hover: null, sel: null, unit: null, lit: [] });
  }
}

/** Ângulo em (−π, π]. */
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
