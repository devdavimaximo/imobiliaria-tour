import {
  BoxGeometry, Color, DirectionalLight, Fog, HemisphereLight, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, PerspectiveCamera,
  PlaneGeometry, Quaternion, Scene, Vector3,
} from 'three/webgpu';
import type { Material, Object3D } from 'three/webgpu';
import { color, mix, screenUV, smoothstep } from 'three/tsl';
import { TOP, entornoBoxes, type EntornoMat } from './geometry';
import { ALBEDO, LIGHT, SUN_DIR } from './light';
import { TowerBuilder, realtimeMaterials } from './TowerBuilder';
import { bakeIsValid, loadBaked, type BakedSet } from './BakedMaterials';

/**
 * Cena do hero (F1): torre com luz assada de fim de tarde (npm run bake) + entorno discreto + céu.
 * As quadras do entorno usam luz em tempo real (hemisfério + sol na mesma direção do bake, sem sombra), o chão
 * usa o bake (sombras da torre e das quadras). Sem bake válido, cai na luz provisória da M-4 com shadow map.
 * Desde a troca do hero por foto (2026-11-30), o site só desenha esta cena no espelho de vendas (modo maquete, sem
 * céu nem entorno). O chão assado continua necessário (vira o tampo da maquete); o modo 'hero' fica sem uso no site.
 */
export class HeroScene {
  readonly scene = new Scene();
  readonly camera = new PerspectiveCamera(32, innerWidth / innerHeight, 0.5, 2500);
  readonly baked: boolean;
  private readonly tower: TowerBuilder;
  private readonly disposables: { dispose(): void }[] = [];
  /** Chão e quadras: somem no espelho de vendas (a torre vira maquete). */
  private readonly cenario: Object3D[] = [];
  private readonly fundo: Scene['backgroundNode'];
  /** Material do chão (assado, com as sombras da torre): o espelho usa no tampo da maquete. */
  groundMaterial: Material | null = null;

  static async create(shadows: boolean, lowTextures: boolean): Promise<HeroScene> {
    let set: BakedSet | null = null;
    if (bakeIsValid()) {
      try {
        set = await loadBaked(lowTextures);
      } catch (e) {
        console.warn('[mirante] texturas do bake falharam; usando luz em tempo real.', e);
      }
    }
    return new HeroScene(set, shadows);
  }

  private constructor(set: BakedSet | null, shadows: boolean) {
    const s = this.scene;
    this.baked = !!set;
    const realShadows = shadows && !set;
    // Céu (TSL): laranja quente no horizonte → azul acinzentado no alto (as mesmas cores do céu do bake).
    s.backgroundNode = mix(color(LIGHT.skyZenith), color(LIGHT.skyHorizon), smoothstep(0.22, 0.95, screenUV.y));
    s.fog = new Fog(new Color('#c9a68c'), 140, 900);
    this.fundo = s.backgroundNode;
    s.add(new HemisphereLight('#b4c4d8', '#7a6652', set ? 1.3 : 1.7));
    const sun = new DirectionalLight(LIGHT.sunColor, set ? 2.6 : 5.2);
    sun.position.set(SUN_DIR[0] * 120, SUN_DIR[1] * 120, SUN_DIR[2] * 120);
    if (realShadows) {
      sun.castShadow = true;
      sun.shadow.mapSize.set(2048, 2048);
      Object.assign(sun.shadow.camera, { left: -55, right: 55, top: TOP + 10, bottom: -25, near: 1, far: 400 });
      sun.shadow.bias = -0.0004;
      sun.shadow.normalBias = 0.02;
    }
    s.add(sun);

    this.tower = new TowerBuilder(set ? set.tower : realtimeMaterials(), realShadows);
    s.add(this.tower.group);
    this.entorno(set?.ground ?? null, realShadows);
    if (set) this.disposables.push(set);
    this.resize();
  }

  private entorno(groundMat: Material | null, shadows: boolean): void {
    const groundGeo = new PlaneGeometry(2400, 2400);
    const gm = groundMat ?? new MeshStandardMaterial({ color: ALBEDO.chao, roughness: 1 });
    const ground = new Mesh(groundGeo, gm);
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = shadows;
    this.scene.add(ground);
    this.cenario.push(ground);
    this.groundMaterial = gm;

    const geo = new BoxGeometry(1, 1, 1);
    const m4 = new Matrix4(), q = new Quaternion(), p = new Vector3(), sc = new Vector3();
    const byMat = new Map<EntornoMat, ReturnType<typeof entornoBoxes>>();
    for (const b of entornoBoxes()) byMat.set(b.m, [...(byMat.get(b.m) ?? []), b]);
    for (const [m, list] of byMat) {
      const mat = new MeshStandardMaterial({ color: m === 'quadra' ? '#9d978f' : ALBEDO[m], roughness: m === 'quadra' ? 0.95 : 1 });
      const mesh = new InstancedMesh(geo, mat, list.length);
      list.forEach((b, i) => mesh.setMatrixAt(i, m4.compose(p.set((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, (b.z0 + b.z1) / 2), q, sc.set(b.x1 - b.x0, b.y1 - b.y0, b.z1 - b.z0))));
      mesh.castShadow = mesh.receiveShadow = shadows;
      this.scene.add(mesh);
      this.cenario.push(mesh);
      this.disposables.push(mat);
    }
    this.disposables.push(groundGeo, gm, geo);
  }

  /**
   * Hero (céu, névoa, entorno) ou espelho de vendas (só a torre, sobre fundo liso). A névoa não sai da cena (tirar
   * recompilaria todos os materiais): no espelho ela só vai para longe.
   */
  modo(m: 'hero' | 'espelho'): void {
    const hero = m === 'hero';
    for (const o of this.cenario) o.visible = hero;
    this.scene.backgroundNode = hero ? this.fundo : null;
    const fog = this.scene.fog as Fog;
    fog.near = hero ? 140 : 1e5;
    fog.far = hero ? 900 : 2e5;
  }

  resize(): void {
    this.camera.aspect = innerWidth / innerHeight;
    this.camera.updateProjectionMatrix();
  }

  dispose(): void {
    this.tower.dispose();
    for (const d of this.disposables) d.dispose();
  }
}
