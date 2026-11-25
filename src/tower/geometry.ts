import torre from '../data/torre.json';

/**
 * Geometria da torre e do entorno como DADOS (listas de caixas), sem three: a mesma lista alimenta o site
 * (`TowerBuilder`, `HeroScene`) e o bake no Blender (`tools/blender/export-tower.ts`). Assim o bake e a cena nunca divergem;
 * o `sceneHash` confere isso em runtime.
 * Eixos: x = fachada longa, z = fachada curta (+z = fachada principal, voltada para a rua), y = altura, origem no chão.
 */
export type TowerMat = 'concreto' | 'vidro' | 'caixilho' | 'madeira' | 'guarda' | 'agua' | 'laje';
export type EntornoMat = 'quadra' | 'arvore';
export interface Box<M extends string = TowerMat> { m: M; x0: number; y0: number; z0: number; x1: number; y1: number; z1: number }

const { massa: M, fachada: F, sacadaCanto: S, coroamento: C, rooftopLazer: R } = torre;
export const TIPOS = M.ultimoTipo - M.primeiroTipo + 1;
export const ROOF = M.terreo + TIPOS * M.peDireito;
export const TOP = ROOF + 0.4 + C.alturaPilares + C.espessura;
/** Base do pavimento `andar` (2…19); térreo = 0. */
export const andarY = (andar: number) => (andar < M.primeiroTipo ? 0 : M.terreo + (andar - M.primeiroTipo) * M.peDireito);

/** Câmera do hero no início do scroll (o entorno deixa o caminho até a torre livre). */
export const HERO_CAM = { az: -0.48, r: 180, y: 3 } as const;

function boxList<T extends string>() {
  const o: Box<T>[] = [];
  const add = (m: T, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) =>
    o.push({ m, x0: Math.min(x0, x1), y0: Math.min(y0, y1), z0: Math.min(z0, z1), x1: Math.max(x0, x1), y1: Math.max(y0, y1), z1: Math.max(z0, z1) });
  return { o, add };
}

export function towerBoxes(): Box[] {
  const { o, add } = boxList<TowerMat>();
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

/** Quadras baixas em volta (semente fixa) e uma fileira de árvores na calçada — discreto, a torre manda. */
export function entornoBoxes(): Box<EntornoMat>[] {
  const { o, add } = boxList<EntornoMat>();
  const camX = Math.sin(HERO_CAM.az) * HERO_CAM.r, camZ = Math.cos(HERO_CAM.az) * HERO_CAM.r;
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let gx = -7; gx <= 7; gx++) for (let gz = -7; gz <= 4; gz++) {
    if (Math.abs(gx) <= 1 && Math.abs(gz) <= 1) continue;
    const x = gx * 44, z = gz * 44 - 20;
    if (z > 20 && Math.hypot(x - camX, z - camZ) < 160) continue; // nada entre a câmera e a torre
    const far = Math.abs(gx) + Math.abs(gz) > 4;
    const w = 14 + rnd() * 14, h = 6 + rnd() * (far ? 40 : 18), d = 14 + rnd() * 14;
    add('quadra', x - w / 2, 0, z - d / 2, x + w / 2, h, z + d / 2);
  }
  for (let k = 0; k < 18; k++) {
    const x = -34 + k * 4.2, z = 14 + (k % 2) * 2.5;
    add('arvore', x - 1.3, 0.9, z - 1.3, x + 1.3, 4.3, z + 1.3);
  }
  return o;
}

// ---------------------------------------------------------------- bake por projeção
/**
 * O bake da torre não usa UV: cada face (sempre alinhada aos eixos) lê a luz de uma de 6 vistas ortográficas
 * (frente, fundos, laterais, topo, baixo) renderizadas no Cycles, empacotadas num atlas. Uma segunda imagem guarda a
 * profundidade da superfície mais próxima de cada vista: se o fragmento está atrás dela (ex.: o piso de uma sacada
 * coberta pela de cima, na vista de topo), ele usa a luz ambiente de reserva no lugar do atlas.
 */
type V3 = [number, number, number];
export interface BakeView { id: string; d: V3; u: V3; v: V3; u0: number; u1: number; v0: number; v1: number; s0: number; s1: number; x: number; y: number; w: number; h: number }
export interface BakeLayout { ppm: number; width: number; height: number; views: BakeView[] }

/** Caixa que envolve a torre (com sacadas e beiral) e folga. */
export function towerBounds() {
  const hw = M.largura / 2, hd = M.profundidade / 2;
  const ex = Math.max(S.balanco, C.beiral) + 0.3;
  return { x0: -hw - ex, x1: hw + ex, y0: -0.2, y1: TOP + 0.3, z0: -hd - ex, z1: hd + ex };
}

const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
function range(axis: V3, b: ReturnType<typeof towerBounds>): [number, number] {
  const cs: number[] = [];
  for (const x of [b.x0, b.x1]) for (const y of [b.y0, b.y1]) for (const z of [b.z0, b.z1]) cs.push(dot(axis, [x, y, z]));
  return [Math.min(...cs), Math.max(...cs)];
}

/** Câmera de cada vista: direita = u, cima = v, olha para −d (u × v = d). */
const VIEWS: { id: string; d: V3; u: V3; v: V3 }[] = [
  { id: 'pz', d: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0] },
  { id: 'nz', d: [0, 0, -1], u: [-1, 0, 0], v: [0, 1, 0] },
  { id: 'px', d: [1, 0, 0], u: [0, 0, -1], v: [0, 1, 0] },
  { id: 'nx', d: [-1, 0, 0], u: [0, 0, 1], v: [0, 1, 0] },
  { id: 'py', d: [0, 1, 0], u: [1, 0, 0], v: [0, 0, -1] },
  { id: 'ny', d: [0, -1, 0], u: [1, 0, 0], v: [0, 0, 1] },
];

/** Atlas: as 4 elevações lado a lado e, numa coluna à direita, topo sobre baixo. `ppm` = pixels por metro. */
export function bakeLayout(ppm = 20): BakeLayout {
  const b = towerBounds();
  const views: BakeView[] = [];
  let x = 0, colX = 0, colY = 0, height = 0;
  for (const def of VIEWS) {
    const [u0, u1] = range(def.u, b), [v0, v1] = range(def.v, b), [s0, s1] = range(def.d, b);
    const w = Math.round((u1 - u0) * ppm), h = Math.round((v1 - v0) * ppm);
    const side = def.d[1] === 0;
    let px: number, py: number;
    if (side) {
      px = x;
      py = 0;
      x += w;
      height = Math.max(height, h);
    } else {
      if (!colX) colX = x;
      px = colX;
      py = colY;
      colY += h;
    }
    views.push({ ...def, u0, u1, v0, v1, s0, s1, x: px, y: py, w, h });
  }
  const width = Math.max(...views.map((v) => v.x + v.w));
  height = Math.max(height, ...views.map((v) => v.y + v.h));
  return { ppm, width, height, views };
}

/** Chão assado (vista de topo só do terreno, com as sombras da torre e das quadras). */
export const GROUND = { cx: 0, cz: -40, size: 760, px: 2048 } as const;

/** Hash FNV-1a da geometria + luz: o bake só vale se bater com o que o site monta. */
export function sceneHash(extra: unknown): string {
  const s = JSON.stringify([towerBoxes(), entornoBoxes(), GROUND, extra]);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0');
}
