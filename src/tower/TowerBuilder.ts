import { BoxGeometry, Group, InstancedMesh, Matrix4, MeshStandardMaterial, Quaternion, Vector3 } from 'three/webgpu';
import torre from '../data/torre.json';

/**
 * Torre procedural a partir de `torre.json` — partido A "Lâminas" (D1, decidido na M-4).
 * Faixas horizontais de laje branca, pele de vidro recuada, sacadas em L em balanço nas 4 quinas, brises verticais
 * de madeira no miolo das faces longas, cobertura flutuante sobre o rooftop.
 * Tudo vira caixas agrupadas por material → um InstancedMesh por material (≈ 7 draw calls a torre inteira).
 * Eixos: x = fachada longa, z = fachada curta (+z = fachada principal, voltada para a rua), y = altura, origem no chão.
 */
export type TowerMat = 'concreto' | 'vidro' | 'caixilho' | 'madeira' | 'guarda' | 'agua' | 'laje';
interface Box { m: TowerMat; x0: number; y0: number; z0: number; x1: number; y1: number; z1: number }

const { massa: M, fachada: F, sacadaCanto: S, coroamento: C, rooftopLazer: R } = torre;
export const TIPOS = M.ultimoTipo - M.primeiroTipo + 1;
export const ROOF = M.terreo + TIPOS * M.peDireito;
export const TOP = ROOF + 0.4 + C.alturaPilares + C.espessura;
/** Base do pavimento `andar` (2…19); térreo = 0. */
export const andarY = (andar: number) => (andar < M.primeiroTipo ? 0 : M.terreo + (andar - M.primeiroTipo) * M.peDireito);

function boxes(): Box[] {
  const o: Box[] = [];
  const add = (m: TowerMat, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) =>
    o.push({ m, x0: Math.min(x0, x1), y0: Math.min(y0, y1), z0: Math.min(z0, z1), x1: Math.max(x0, x1), y1: Math.max(y0, y1), z1: Math.max(z0, z1) });
  const mullions = (axis: 'x' | 'z', fixed: number, a: number, b: number, y0: number, y1: number, step = F.caixilho) => {
    const n = Math.max(1, Math.round((b - a) / step));
    for (let k = 0; k <= n; k++) {
      const t = a + ((b - a) * k) / n;
      if (axis === 'x') add('caixilho', t - 0.04, y0, fixed - 0.04, t + 0.04, y1, fixed + 0.04);
      else add('caixilho', fixed - 0.04, y0, t - 0.04, fixed + 0.04, y1, t + 0.04);
    }
  };

  const hw = M.largura / 2, hd = M.profundidade / 2, ins = F.recuoPele, rt = F.recuoTerreo;
  const mid = S.inicioFaceLonga, B = F.brise;

  // Térreo de lazer: vidro recuado, pilotis na borda da laje, laje de transição espessa.
  add('vidro', -hw + rt, 0, -hd + rt, hw - rt, M.terreo - F.transicao, hd - rt);
  mullions('x', hd - rt, -hw + rt, hw - rt, 0, M.terreo - F.transicao, 2.4);
  mullions('x', -hd + rt, -hw + rt, hw - rt, 0, M.terreo - F.transicao, 2.4);
  for (const x of [-hw + 1, -hw / 3, hw / 3, hw - 1]) for (const z of [-hd + 1, hd - 1]) add('concreto', x - 0.35, 0, z - 0.35, x + 0.35, M.terreo, z + 0.35);
  add('laje', -hw, M.terreo - F.transicao, -hd, hw, M.terreo, hd);

  // Pele de vidro contínua, recuada da borda da laje.
  add('vidro', -hw + ins, M.terreo, -hd + ins, hw - ins, ROOF, hd - ins);

  for (let andar = M.primeiroTipo; andar <= M.ultimoTipo; andar++) {
    const y = andarY(andar), yt = y + M.peDireito, ultimo = andar === M.ultimoTipo;
    // Laje do pavimento: a borda branca é a faixa que dá o partido.
    add('laje', -hw, yt - M.laje, -hd, hw, yt, hd);
    // Sacadas em L nas quinas (uma por unidade): balanço na face longa + retorno na face curta.
    for (const u of torre.unidades) {
      const { sx, sz } = u;
      const xe = sx * (hw + S.balanco), ze = sz * (hd + S.balanco), zr = sz * (hd - S.retornoFaceCurta);
      add('laje', sx * mid, yt - M.laje, sz * hd, xe, yt, ze);
      add('laje', sx * hw, yt - M.laje, zr, xe, yt, sz * hd);
      if (!ultimo) {
        add('guarda', sx * mid, yt, ze - sz * 0.03, xe, yt + F.guardaCorpo, ze + sz * 0.03);
        add('guarda', xe - sx * 0.03, yt, zr, xe + sx * 0.03, yt + F.guardaCorpo, ze);
        add('caixilho', sx * mid, yt + F.guardaCorpo - 0.03, ze - sz * 0.05, xe, yt + F.guardaCorpo + 0.03, ze + sz * 0.05);
        add('caixilho', xe - sx * 0.05, yt + F.guardaCorpo - 0.03, zr, xe + sx * 0.05, yt + F.guardaCorpo + 0.03, ze);
      }
    }
    // Caixilhos da pele em cada pavimento.
    const yc = yt - M.laje;
    mullions('x', hd - ins, -hw + ins, hw - ins, y, yc);
    mullions('x', -hd + ins, -hw + ins, hw - ins, y, yc);
    mullions('z', hw - ins, -hd + ins, hd - ins, y, yc);
    mullions('z', -hw + ins, -hd + ins, hd - ins, y, yc);
    // Brises verticais de madeira no miolo das faces longas, entre as sacadas.
    for (const sz of [-1, 1]) for (let x = -mid + B.passo / 2; x <= mid - B.passo / 2 + 1e-6; x += B.passo) {
      add('madeira', x - B.espessura / 2, y, sz * (hd + B.afastamento), x + B.espessura / 2, yc, sz * (hd + B.afastamento + B.profundidade));
    }
  }

  // Rooftop: piso, piscina com borda de vidro, pavilhão envidraçado.
  const rf = ROOF + 0.4;
  add('laje', -hw, ROOF, -hd, hw, rf, hd);
  add('agua', R.piscina.x0, rf, R.piscina.z0, R.piscina.x1, rf + 0.05, R.piscina.z1);
  add('guarda', -hw, rf, hd - 0.03, hw, rf + F.guardaCorpo, hd + 0.03);
  add('guarda', -hw - 0.03, rf, -hd, -hw + 0.03, rf + F.guardaCorpo, hd);
  add('guarda', hw - 0.03, rf, -hd, hw + 0.03, rf + F.guardaCorpo, hd);
  add('vidro', R.pavilhao.x0, rf, R.pavilhao.z0, R.pavilhao.x1, rf + R.pavilhao.altura, R.pavilhao.z1);
  mullions('x', R.pavilhao.z1, R.pavilhao.x0, R.pavilhao.x1, rf, rf + R.pavilhao.altura, 2);

  // Coroamento: cobertura fina "flutuando" em balanço sobre pilares esbeltos.
  const yp = rf + C.alturaPilares;
  for (const x of [-hw + 2, 0, hw - 2]) for (const z of [-hd + 1, hd - 1]) add('caixilho', x - 0.12, rf, z - 0.12, x + 0.12, yp, z + 0.12);
  add('laje', -hw - C.beiral, yp, -hd - C.beiral, hw + C.beiral, yp + C.espessura, hd + C.beiral);
  return o;
}

export function createMaterials(): Record<TowerMat, MeshStandardMaterial> {
  return {
    concreto: new MeshStandardMaterial({ color: '#e6ded1', roughness: 0.82 }),
    laje: new MeshStandardMaterial({ color: '#efe9de', roughness: 0.8 }),
    vidro: new MeshStandardMaterial({ color: '#3d505c', roughness: 0.18, metalness: 0.35 }),
    caixilho: new MeshStandardMaterial({ color: '#2a2a2a', roughness: 0.45, metalness: 0.6 }),
    madeira: new MeshStandardMaterial({ color: '#94603b', roughness: 0.7 }),
    guarda: new MeshStandardMaterial({ color: '#bcd2d8', roughness: 0.05, metalness: 0.3, transparent: true, opacity: 0.3, depthWrite: false }),
    agua: new MeshStandardMaterial({ color: '#4d8ea6', roughness: 0.04, metalness: 0.2 }),
  };
}

export class TowerBuilder {
  readonly group = new Group();
  private readonly geo = new BoxGeometry(1, 1, 1);
  private readonly mats = createMaterials();

  constructor(shadows: boolean) {
    this.group.name = 'torre';
    const byMat = new Map<TowerMat, Box[]>();
    for (const b of boxes()) {
      const list = byMat.get(b.m);
      if (list) list.push(b);
      else byMat.set(b.m, [b]);
    }
    const m4 = new Matrix4(), q = new Quaternion(), p = new Vector3(), s = new Vector3();
    for (const [mat, list] of byMat) {
      const mesh = new InstancedMesh(this.geo, this.mats[mat], list.length);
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
