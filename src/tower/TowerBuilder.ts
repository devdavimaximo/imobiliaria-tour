import { BoxGeometry, Group, InstancedMesh, Matrix4, MeshStandardMaterial, MeshStandardNodeMaterial, Quaternion, Vector3 } from 'three/webgpu';
import { DOURADO, lajeK, vidroGlow } from './overlay';
import type { Material } from 'three/webgpu';
import { towerBoxes, type Box, type TowerMat } from './geometry';
import { ALBEDO } from './light';

export { andarY, ROOF, TOP, TIPOS } from './geometry';
export type { TowerMat } from './geometry';

/**
 * Torre procedural a partir de `torre.json` — partido A "Lâminas" (D1). A geometria (lista de caixas) vem de
 * `geometry.ts`, a mesma usada no bake. Um InstancedMesh por material (≈ 7 draw calls a torre inteira).
 * Os materiais vêm de fora: assados (`BakedMaterials`) ou, sem bake válido, os de luz em tempo real abaixo.
 */
export function realtimeMaterials(): Record<TowerMat, Material> {
  return {
    concreto: new MeshStandardMaterial({ color: ALBEDO.concreto, roughness: 0.82 }),
    laje: Object.assign(new MeshStandardNodeMaterial({ color: ALBEDO.laje, roughness: 0.8 }), { emissiveNode: DOURADO.mul(lajeK()).mul(0.6) }),
    vidro: Object.assign(new MeshStandardNodeMaterial({ color: ALBEDO.vidro, roughness: 0.18, metalness: 0.35 }), { emissiveNode: vidroGlow() }),
    caixilho: new MeshStandardMaterial({ color: ALBEDO.caixilho, roughness: 0.45, metalness: 0.6 }),
    madeira: new MeshStandardMaterial({ color: ALBEDO.madeira, roughness: 0.7 }),
    guarda: guardaMaterial(),
    agua: new MeshStandardMaterial({ color: ALBEDO.agua, roughness: 0.04, metalness: 0.2 }),
  };
}

export const guardaMaterial = () =>
  new MeshStandardMaterial({ color: ALBEDO.guarda, roughness: 0.05, metalness: 0.5, transparent: true, opacity: 0.16, depthWrite: false });

export class TowerBuilder {
  readonly group = new Group();
  private readonly geo = new BoxGeometry(1, 1, 1);

  constructor(private readonly mats: Record<TowerMat, Material>, shadows: boolean) {
    this.group.name = 'torre';
    const byMat = new Map<TowerMat, Box[]>();
    for (const b of towerBoxes()) {
      const list = byMat.get(b.m);
      if (list) list.push(b);
      else byMat.set(b.m, [b]);
    }
    const m4 = new Matrix4(), q = new Quaternion(), p = new Vector3(), s = new Vector3();
    for (const [mat, list] of byMat) {
      const mesh = new InstancedMesh(this.geo, mats[mat], list.length);
      list.forEach((b, i) => mesh.setMatrixAt(i, m4.compose(p.set((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, (b.z0 + b.z1) / 2), q, s.set(b.x1 - b.x0, b.y1 - b.y0, b.z1 - b.z0))));
      mesh.name = `torre:${mat}`;
      mesh.castShadow = shadows && mat !== 'guarda' && mat !== 'agua';
      mesh.receiveShadow = shadows;
      if (mat === 'guarda') mesh.renderOrder = 1;
      this.group.add(mesh);
    }
  }

  dispose(): void {
    this.geo.dispose();
    for (const m of Object.values(this.mats)) m.dispose();
    this.group.removeFromParent();
  }
}
