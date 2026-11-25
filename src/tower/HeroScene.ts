import {
  BoxGeometry, Color, DirectionalLight, Fog, HemisphereLight, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, PerspectiveCamera,
  PlaneGeometry, Quaternion, Scene, Vector3,
} from 'three/webgpu';
import { color, mix, screenUV, smoothstep } from 'three/tsl';
import { ROOF, TOP, TowerBuilder } from './TowerBuilder';

/**
 * Cena do hero (F1): torre + entorno discreto + céu de fim de tarde. Luz PROVISÓRIA (sol direcional + hemisfério);
 * o bake no Blender entra na M-5. A câmera baixa faz um vaivém lento em azimute (parada com reduced-motion).
 */
export class HeroScene {
  readonly scene = new Scene();
  readonly camera = new PerspectiveCamera(32, innerWidth / innerHeight, 0.5, 2500);
  private readonly tower: TowerBuilder;
  private readonly disposables: { dispose(): void }[] = [];
  private readonly reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  private readonly target = new Vector3(0, ROOF * 0.6, 0);
  private static readonly AZ = -0.48;
  private static readonly R = 180;
  private readonly camX = Math.sin(HeroScene.AZ) * HeroScene.R;
  private readonly camZ = Math.cos(HeroScene.AZ) * HeroScene.R;

  constructor(shadows: boolean) {
    const s = this.scene;
    // Céu (TSL): laranja quente no horizonte → azul acinzentado no alto.
    s.backgroundNode = mix(color('#5a7597'), color('#eeac77'), smoothstep(0.22, 0.95, screenUV.y));
    s.fog = new Fog(new Color('#d4ab8b'), 260, 1200);
    // Sem environment map: o PMREM do RoomEnvironment estourava a torre para branco no app (ok na página isolada).
    // Luz provisória só com hemisfério + sol; reflexo do vidro vem do bake/HDRI na M-5.
    s.add(new HemisphereLight('#b4c4d8', '#7a6652', 1.7));
    const sun = new DirectionalLight('#ffb36e', 5.2);
    sun.position.set(-90, 32, 70);
    if (shadows) {
      sun.castShadow = true;
      sun.shadow.mapSize.set(2048, 2048);
      Object.assign(sun.shadow.camera, { left: -55, right: 55, top: TOP + 10, bottom: -25, near: 1, far: 400 });
      sun.shadow.bias = -0.0004;
      sun.shadow.normalBias = 0.02;
    }
    s.add(sun);

    this.tower = new TowerBuilder(shadows);
    s.add(this.tower.group);
    this.entorno(shadows);
    this.resize();
  }

  /** Chão, quadras baixas em tom neutro e uma fileira de árvores na calçada — discreto, a torre manda. */
  private entorno(shadows: boolean): void {
    const groundGeo = new PlaneGeometry(2400, 2400);
    const groundMat = new MeshStandardMaterial({ color: '#8d877c', roughness: 1 });
    const ground = new Mesh(groundGeo, groundMat);
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = shadows;
    this.scene.add(ground);

    const geo = new BoxGeometry(1, 1, 1);
    const m4 = new Matrix4(), q = new Quaternion(), p = new Vector3(), sc = new Vector3();
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const blocks: [number, number, number, number, number][] = [];
    for (let gx = -7; gx <= 7; gx++) for (let gz = -7; gz <= 4; gz++) {
      if (Math.abs(gx) <= 1 && Math.abs(gz) <= 1) continue;
      const x = gx * 44, z = gz * 44 - 20;
      if (z > 20 && Math.hypot(x - this.camX, z - this.camZ) < 160) continue; // nada entre a câmera e a torre
      const far = Math.abs(gx) + Math.abs(gz) > 4;
      blocks.push([x, z, 14 + rnd() * 14, 6 + rnd() * (far ? 40 : 18), 14 + rnd() * 14]);
    }
    const blockMat = new MeshStandardMaterial({ color: '#b3a998', roughness: 0.95 });
    const bm = new InstancedMesh(geo, blockMat, blocks.length);
    blocks.forEach(([x, z, w, h, d], i) => bm.setMatrixAt(i, m4.compose(p.set(x, h / 2, z), q, sc.set(w, h, d))));
    bm.castShadow = bm.receiveShadow = shadows;
    this.scene.add(bm);

    const treeMat = new MeshStandardMaterial({ color: '#4f5a3a', roughness: 1 });
    const tm = new InstancedMesh(geo, treeMat, 18);
    for (let k = 0; k < 18; k++) tm.setMatrixAt(k, m4.compose(p.set(-34 + k * 4.2, 2.6, 14 + (k % 2) * 2.5), q, sc.set(2.6, 3.4, 2.6)));
    tm.castShadow = shadows;
    this.scene.add(tm);
    this.disposables.push(groundGeo, groundMat, geo, blockMat, treeMat);
  }

  /** Enquadramento: no desktop a torre fica à direita (o texto do hero ocupa a esquerda); no retrato, centrada e mais longe. */
  resize(): void {
    const aspect = innerWidth / innerHeight;
    this.camera.aspect = aspect;
    this.camera.filmOffset = aspect > 1.1 ? -6.5 : 0;
    this.camera.fov = aspect > 1.1 ? 32 : 46;
    this.camera.updateProjectionMatrix();
  }

  update(elapsed: number): void {
    const a = HeroScene.AZ + (this.reduced ? 0 : Math.sin(elapsed * 0.1) * 0.16);
    const r = HeroScene.R;
    this.camera.position.set(Math.sin(a) * r, 3, Math.cos(a) * r);
    this.camera.lookAt(this.target);
  }

  dispose(): void {
    this.tower.dispose();
    for (const d of this.disposables) d.dispose();
  }
}
