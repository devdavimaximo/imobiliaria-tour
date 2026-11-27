import torre from '../data/torre.json';

/**
 * Planta de uma tipologia (ou do pavimento tipo inteiro) desenhada como SVG a partir dos DADOS (`tipologias.json`):
 * ambientes em retângulos (metros, eixos da torre), portas, móveis e nós do tour. As áreas saem da mesma geometria,
 * então o número escrito na planta sempre bate com o desenho. Gera string pura (sem DOM): serve ao site, ao tour e às
 * capturas no Node.
 * Eixos (iguais aos de `src/tower/geometry.ts`): x = fachada longa (+x = leste), z = fachada curta (+z = norte, rua),
 * origem no centro da laje. No SVG o norte fica para cima.
 */
export type Rect = [number, number, number, number]; // x0, z0, x1, z1
export type AmbTipo = 'social' | 'intimo' | 'servico' | 'banho' | 'circulacao';
export interface Ambiente { id: string; nome: string; tipo: AmbTipo; rects: Rect[]; rotulo?: [number, number]; no?: string }
/** Porta numa parede: `p` = canto inicial do vão, `eixo` = direção da parede, `w` = vão, `lado` = para onde abre (±1 no eixo perpendicular), `dob` = dobradiça no fim do vão. */
export interface Porta { p: [number, number]; eixo: 'x' | 'z'; w: number; lado: 1 | -1; dob?: boolean; correr?: boolean }
export type MovelTipo = 'casal' | 'solteiro' | 'sofa' | 'poltrona' | 'mesa' | 'bancada' | 'ilha' | 'armario' | 'box' | 'vaso' | 'pia' | 'cuba' | 'churrasqueira' | 'tanque' | 'escrivaninha' | 'tapete' | 'planta' | 'espreguicadeira' | 'cooktop';
/** Móvel: retângulo [x0, z0, x1, z1]; `f` = lado da "frente" (cabeceira oposta, encosto oposto), em direção cardeal. */
export interface Movel { t: MovelTipo; r: Rect; f?: 'n' | 's' | 'l' | 'o'; n?: number }
export interface NoTour { id: string; nome: string; pos: [number, number] }
export interface Planta {
  /** Final de referência (as coordenadas são desta unidade; a outra do mesmo tipo é a rotação de 180°). */
  final: string;
  ambientes: Ambiente[];
  portas: Porta[];
  moveis: Movel[];
  nos?: NoTour[];
  /** Porta de entrada (no corredor do hall do pavimento). */
  entrada: Porta;
  /** Trechos sem parede entre ambientes (cozinha aberta, passagem livre): [x0, z0, x1, z1] colineares a uma aresta. */
  abertos?: [number, number, number, number][];
}

const M = torre.massa, F = torre.fachada, S = torre.sacadaCanto;
export const HW = M.largura / 2, HD = M.profundidade / 2;
/** Linha da pele de vidro (face interna do apartamento). */
export const GX = HW - F.recuoPele, GZ = HD - F.recuoPele;
/** Núcleo (hall, elevadores, escada) e corredor do hall do pavimento. */
export const NUCLEO: Rect = [-4.4, -3.6, 4.4, 3.6];
export const CORREDOR: Rect = [-5.8, -1, 5.8, 1];

const area = (r: Rect) => (r[2] - r[0]) * (r[3] - r[1]);
export const areaAmb = (a: Ambiente) => a.rects.reduce((s, r) => s + area(r), 0);

/** Sacada em L da quina (sx, sz): do vidro até o guarda-corpo, como em `towerBoxes()`. */
export function sacadaQuina(sx: number, sz: number): { poly: [number, number][]; area: number; floreira: Rect[] } {
  const xe = sx * (HW + S.balanco), ze = sz * (HD + S.balanco), xm = sx * S.inicioFaceLonga, zr = sz * (HD - S.retornoFaceCurta);
  const poly: [number, number][] = [[xm, sz * GZ], [xm, ze], [xe, ze], [xe, zr], [sx * GX, zr], [sx * GX, sz * GZ]];
  const a = Math.abs((xe - xm) * (ze - sz * GZ)) + Math.abs((xe - sx * GX) * (sz * GZ - zr));
  // Faixa de 1,1 m entre o vidro e a borda da laje fora da sacada: floreira técnica (não conta área).
  const floreira: Rect[] = [norm([sx * GX, 0, sx * HW, zr]), norm([0, sz * GZ, xm, sz * HD])];
  return { poly, area: a, floreira };
}
const norm = (r: Rect): Rect => [Math.min(r[0], r[2]), Math.min(r[1], r[3]), Math.max(r[0], r[2]), Math.max(r[1], r[3])];

export function areasPlanta(p: Planta) {
  const q = torre.unidades.find((u) => u.final === p.final)!;
  const interna = p.ambientes.reduce((s, a) => s + areaAmb(a), 0);
  const sacada = sacadaQuina(q.sx, q.sz).area;
  return { interna, sacada, privativa: interna + sacada };
}

export const fmtM2 = (v: number, casas = 1) => v.toLocaleString('pt-BR', { minimumFractionDigits: casas, maximumFractionDigits: casas });

// ------------------------------------------------------------------------------------------------ desenho
export const COR = {
  papel: '#f7f4ee', parede: '#24262b', vidro: '#7d8c93', deck: '#e4d9c6', deckLinha: '#cdbfa8', flor: '#dfe3d6',
  social: '#efe7da', intimo: '#ece6dd', servico: '#e9e8e4', banho: '#e3e7e8', circulacao: '#f1ede6',
  movel: '#fbfaf7', movelLinha: '#8b8478', texto: '#2b2622', mudo: '#7a7167', acento: '#a07c45', nucleo: '#d9d4cb',
} as const;
const WALL = 0.13, FACE = 0.2;

interface Opts { escala?: number; pad?: number; rotulos?: boolean; nos?: boolean; interativo?: boolean; pavimento?: boolean; id?: string; px?: boolean }
export type Xf = (x: number, z: number) => [number, number];

/** A outra unidade da mesma tipologia: a planta girada 180° em torno do centro da laje (`k = -1`). */
export function rot(p: Planta, k: 1 | -1): Planta {
  if (k === 1) return p;
  const R = (r: Rect): Rect => [-r[2], -r[3], -r[0], -r[1]];
  const fl = { n: 's', s: 'n', l: 'o', o: 'l' } as const;
  const P = (d: Porta): Porta => {
    const w = d.w;
    const p0: [number, number] = d.eixo === 'x' ? [-d.p[0] - w, -d.p[1]] : [-d.p[0], -d.p[1] - w];
    return { ...d, p: p0, lado: (-d.lado) as 1 | -1, dob: !d.dob };
  };
  const opp = { '01': '03', '02': '04', '03': '01', '04': '02' } as Record<string, string>;
  return {
    final: opp[p.final]!,
    ambientes: p.ambientes.map((a) => ({ ...a, rects: a.rects.map(R), rotulo: a.rotulo && [-a.rotulo[0], -a.rotulo[1]] })),
    portas: p.portas.map(P),
    moveis: p.moveis.map((m) => ({ ...m, r: R(m.r), f: m.f && fl[m.f] })),
    nos: p.nos?.map((n) => ({ ...n, pos: [-n.pos[0], -n.pos[1]] })),
    entrada: P(p.entrada),
    abertos: p.abertos?.map(([a, b, c, d]) => [-c, -d, -a, -b] as Seg),
  };
}

const n2 = (v: number) => +v.toFixed(3);
const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;');

function drawSacada(sx: number, sz: number, T: Xf, s: number, pre: string): string {
  const { poly, floreira } = sacadaQuina(sx, sz);
  const pts = poly.map(([x, z]) => T(x, z).map(n2).join(',')).join(' ');
  let o = `<polygon points="${pts}" fill="${COR.deck}"/>`;
  // Ripas do deck, paralelas à fachada longa.
  const [a, b] = [poly[1]!, poly[3]!];
  const z0 = Math.min(a[1], b[1], poly[0]![1]), z1 = Math.max(a[1], b[1], poly[0]![1]);
  const x0 = Math.min(...poly.map((q) => q[0])), x1 = Math.max(...poly.map((q) => q[0]));
  const clip = `${pre}-cs${sx}${sz}`.replace(/-1/g, 'm1');
  o += `<clipPath id="${clip}"><polygon points="${pts}"/></clipPath><g clip-path="url(#${clip})" stroke="${COR.deckLinha}" stroke-width="${n2(0.02 * s)}">`;
  for (let z = z0; z <= z1; z += 0.3) { const [p0, p1] = [T(x0, z), T(x1, z)]; o += `<line x1="${n2(p0[0])}" y1="${n2(p0[1])}" x2="${n2(p1[0])}" y2="${n2(p1[1])}"/>`; }
  o += '</g>';
  // Guarda-corpo de vidro nas bordas externas.
  const rail = [poly[1]!, poly[2]!, poly[3]!].map(([x, z]) => T(x, z).map(n2).join(',')).join(' ');
  o += `<polyline points="${rail}" fill="none" stroke="${COR.vidro}" stroke-width="${n2(0.07 * s)}"/>`;
  for (const f of floreira) o += rectEl(f, T, COR.flor);
  return o;
}

function rectEl(r: Rect, T: Xf, fill: string, extra = ''): string {
  const [ax, ay] = T(r[0], r[3]), [bx, by] = T(r[2], r[1]);
  return `<rect x="${n2(ax)}" y="${n2(ay)}" width="${n2(bx - ax)}" height="${n2(by - ay)}" fill="${fill}"${extra}/>`;
}

function movelEl(m: Movel, T: Xf, s: number): string {
  const sw = n2(0.025 * s);
  const st = `fill="${COR.movel}" stroke="${COR.movelLinha}" stroke-width="${sw}"`;
  const [x0, z0, x1, z1] = m.r;
  const R = (r: Rect, extra = st) => { const [ax, ay] = T(r[0], r[3]), [bx, by] = T(r[2], r[1]); return `<rect x="${n2(ax)}" y="${n2(ay)}" width="${n2(bx - ax)}" height="${n2(by - ay)}" ${extra}/>`; };
  const f = m.f ?? 's';
  // Faixa junto ao lado oposto à frente (cabeceira, encosto) com espessura t.
  const back = (t: number): Rect => (f === 'n' ? [x0, z0, x1, z0 + t] : f === 's' ? [x0, z1 - t, x1, z1] : f === 'l' ? [x0, z0, x0 + t, z1] : [x1 - t, z0, x1, z1]);
  const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
  const circ = (x: number, z: number, r: number, extra = st) => { const [px, py] = T(x, z); return `<circle cx="${n2(px)}" cy="${n2(py)}" r="${n2(r * s)}" ${extra}/>`; };
  switch (m.t) {
    case 'casal': case 'solteiro': {
      let o = R(m.r);
      // Travesseiros na cabeceira.
      const hb = back(0.42), n = m.t === 'casal' ? 2 : 1;
      const along = f === 'n' || f === 's';
      for (let i = 0; i < n; i++) {
        const a0 = along ? x0 + ((x1 - x0) * i) / n + 0.08 : z0 + ((z1 - z0) * i) / n + 0.08;
        const a1 = along ? x0 + ((x1 - x0) * (i + 1)) / n - 0.08 : z0 + ((z1 - z0) * (i + 1)) / n - 0.08;
        const r: Rect = along ? [a0, hb[1] + 0.08, a1, hb[3] - 0.08] : [hb[0] + 0.08, a0, hb[2] - 0.08, a1];
        o += R(r);
      }
      // Dobra da manta.
      const fold = back(m.t === 'casal' ? 1.25 : 1.15);
      const [p, q] = f === 'n' ? [T(x0, fold[3]), T(x1, fold[3])] : f === 's' ? [T(x0, fold[1]), T(x1, fold[1])] : f === 'l' ? [T(fold[2], z0), T(fold[2], z1)] : [T(fold[0], z0), T(fold[0], z1)];
      return o + `<line x1="${n2(p[0])}" y1="${n2(p[1])}" x2="${n2(q[0])}" y2="${n2(q[1])}" stroke="${COR.movelLinha}" stroke-width="${sw}"/>`;
    }
    case 'sofa': case 'poltrona': return R(m.r) + R(back(0.22));
    case 'espreguicadeira': return R(m.r) + R(back(0.5));
    case 'mesa': {
      let o = '';
      const n = m.n ?? 4, horiz = x1 - x0 >= z1 - z0, per = Math.ceil(n / 2);
      for (let i = 0; i < per; i++) {
        if (horiz) { const x = x0 + ((x1 - x0) * (i + 0.5)) / per; o += R([x - 0.22, z1, x + 0.22, z1 + 0.4]) + R([x - 0.22, z0 - 0.4, x + 0.22, z0]); }
        else { const z = z0 + ((z1 - z0) * (i + 0.5)) / per; o += R([x1, z - 0.22, x1 + 0.4, z + 0.22]) + R([x0 - 0.4, z - 0.22, x0, z + 0.22]); }
      }
      return o + R(m.r);
    }
    case 'armario': { const [a, b] = [T(x0, z0), T(x1, z1)]; return R(m.r) + `<line x1="${n2(a[0])}" y1="${n2(a[1])}" x2="${n2(b[0])}" y2="${n2(b[1])}" stroke="${COR.movelLinha}" stroke-width="${sw}"/>`; }
    case 'box': { const [a, b] = [T(x0, z0), T(x1, z1)], [c, d] = [T(x0, z1), T(x1, z0)]; return R(m.r) + `<path d="M${n2(a[0])} ${n2(a[1])}L${n2(b[0])} ${n2(b[1])}M${n2(c[0])} ${n2(c[1])}L${n2(d[0])} ${n2(d[1])}" stroke="${COR.movelLinha}" stroke-width="${sw}"/>`; }
    case 'vaso': return R(back(0.18)) + circ(cx, cz, Math.min(x1 - x0, z1 - z0) * 0.36);
    case 'pia': case 'tanque': return R(m.r) + circ(cx, cz, Math.min(x1 - x0, z1 - z0) * 0.3);
    case 'cuba': return R(m.r) + circ(x0 + (x1 - x0) * 0.3, cz, Math.min(x1 - x0, z1 - z0) * 0.25) + (x1 - x0 > 1.2 ? circ(x0 + (x1 - x0) * 0.7, cz, Math.min(x1 - x0, z1 - z0) * 0.25) : '');
    case 'cooktop': { let o = R(m.r); for (const dx of [0.28, 0.72]) for (const dz of [0.28, 0.72]) o += circ(x0 + (x1 - x0) * dx, z0 + (z1 - z0) * dz, 0.08); return o; }
    case 'churrasqueira': return R(m.r, `fill="#cfc6b8" stroke="${COR.movelLinha}" stroke-width="${sw}"`) + R(back(0.35), `fill="#8d8478" stroke="none"`);
    case 'tapete': return R(m.r, `fill="none" stroke="${COR.movelLinha}" stroke-width="${sw}" stroke-dasharray="${n2(0.08 * s)} ${n2(0.06 * s)}"`);
    case 'planta': return circ(cx, cz, (x1 - x0) / 2, `fill="#cdd5c2" stroke="#8f9a82" stroke-width="${sw}"`);
    default: return R(m.r);
  }
}

function portaEl(d: Porta, T: Xf, s: number, fill: string): string {
  const [px, pz] = d.p, w = d.w;
  const gap: Rect = d.eixo === 'x' ? [px, pz - WALL, px + w, pz + WALL] : [px - WALL, pz, px + WALL, pz + w];
  let o = rectEl(gap, T, fill);
  const sw = n2(0.025 * s);
  if (d.correr) {
    const a: Rect = d.eixo === 'x' ? [px, pz - 0.03, px + w * 0.55, pz + 0.03] : [px - 0.03, pz, px + 0.03, pz + w * 0.55];
    const b: Rect = d.eixo === 'x' ? [px + w * 0.45, pz + 0.02, px + w, pz + 0.08] : [px + 0.02, pz + w * 0.45, px + 0.08, pz + w];
    return o + rectEl(a, T, COR.parede) + rectEl(b, T, COR.parede);
  }
  const hinge: [number, number] = d.eixo === 'x' ? [d.dob ? px + w : px, pz] : [px, d.dob ? pz + w : pz];
  const leaf: [number, number] = d.eixo === 'x' ? [hinge[0], pz + d.lado * w] : [px + d.lado * w, hinge[1]];
  const other: [number, number] = d.eixo === 'x' ? [d.dob ? px : px + w, pz] : [px, d.dob ? pz : pz + w];
  const [h0, l0, e0] = [T(...hinge), T(...leaf), T(...other)];
  // Sentido do arco: produto vetorial (folha → hinge → outro lado), no espaço do SVG.
  const cross = (l0[0] - h0[0]) * (e0[1] - h0[1]) - (l0[1] - h0[1]) * (e0[0] - h0[0]);
  o += `<line x1="${n2(h0[0])}" y1="${n2(h0[1])}" x2="${n2(l0[0])}" y2="${n2(l0[1])}" stroke="${COR.parede}" stroke-width="${n2(0.04 * s)}"/>`;
  o += `<path d="M${n2(l0[0])} ${n2(l0[1])}A${n2(w * s)} ${n2(w * s)} 0 0 ${cross > 0 ? 1 : 0} ${n2(e0[0])} ${n2(e0[1])}" fill="none" stroke="${COR.movelLinha}" stroke-width="${sw}" stroke-dasharray="${n2(0.05 * s)} ${n2(0.04 * s)}"/>`;
  return o;
}

export type Seg = [number, number, number, number];
const EPS = 1e-6;
/** Subtrai intervalos [a, b] de [lo, hi]. */
function subtract(lo: number, hi: number, cuts: [number, number][]): [number, number][] {
  let out: [number, number][] = [[lo, hi]];
  for (const [a, b] of cuts) out = out.flatMap(([l, h]) => (b <= l + EPS || a >= h - EPS ? [[l, h]] : [...(a > l + EPS ? [[l, a]] : []), ...(b < h - EPS ? [[b, h]] : [])] as [number, number][]));
  return out;
}

/**
 * Paredes: arestas de cada retângulo, menos os trechos colados a outro retângulo do MESMO ambiente e os trechos
 * `abertos`. Arestas na linha da pele viram vidro.
 */
export function edges(p: Planta): Seg[] {
  const out = new Map<string, Seg>();
  const key = (s: Seg) => s.map((v) => v.toFixed(2)).join(':');
  for (const a of p.ambientes) for (const r of a.rects) {
    const lines: { h: boolean; c: number; lo: number; hi: number }[] = [
      { h: true, c: r[1], lo: r[0], hi: r[2] }, { h: true, c: r[3], lo: r[0], hi: r[2] },
      { h: false, c: r[0], lo: r[1], hi: r[3] }, { h: false, c: r[2], lo: r[1], hi: r[3] },
    ];
    for (const L of lines) {
      const cuts: [number, number][] = [];
      for (const r2 of a.rects) if (r2 !== r) {
        if (L.h && (Math.abs(r2[1] - L.c) < EPS || Math.abs(r2[3] - L.c) < EPS)) cuts.push([r2[0], r2[2]]);
        if (!L.h && (Math.abs(r2[0] - L.c) < EPS || Math.abs(r2[2] - L.c) < EPS)) cuts.push([r2[1], r2[3]]);
      }
      for (const o of p.abertos ?? []) {
        if (L.h && Math.abs(o[1] - L.c) < EPS && Math.abs(o[3] - L.c) < EPS) cuts.push([o[0], o[2]]);
        if (!L.h && Math.abs(o[0] - L.c) < EPS && Math.abs(o[2] - L.c) < EPS) cuts.push([o[1], o[3]]);
      }
      for (const [lo, hi] of subtract(L.lo, L.hi, cuts)) {
        const s: Seg = L.h ? [lo, L.c, hi, L.c] : [L.c, lo, L.c, hi];
        out.set(key(s), s);
      }
    }
  }
  return [...out.values()];
}

export const onFacade = (s: Seg) =>
  (Math.abs(s[1] - s[3]) < EPS && Math.abs(Math.abs(s[1]) - GZ) < EPS) || (Math.abs(s[0] - s[2]) < EPS && Math.abs(Math.abs(s[0]) - GX) < EPS);

/** Enquadramento do desenho: metros (eixos da torre) → px do SVG. O minimapa do tour usa o mesmo `T` para os nós. */
export interface Frame { T: Xf; W: number; H: number; s: number }
export function plantaFrame(tipos: Planta[], o: Opts = {}): Frame {
  const s = o.escala ?? 40, pad = o.pad ?? 0.6;
  const insts: Planta[] = o.pavimento ? tipos.flatMap((p) => [p, rot(p, -1)]) : tipos;
  // Limites: as unidades + suas sacadas (+ o núcleo no pavimento).
  const xs: number[] = [], zs: number[] = [];
  for (const p of insts) {
    const q = torre.unidades.find((u) => u.final === p.final)!;
    for (const a of p.ambientes) for (const r of a.rects) xs.push(r[0], r[2]), zs.push(r[1], r[3]);
    for (const [x, z] of sacadaQuina(q.sx, q.sz).poly) xs.push(x), zs.push(z);
  }
  if (o.pavimento) xs.push(-HW - S.balanco, HW + S.balanco), zs.push(-HD - S.balanco, HD + S.balanco);
  const minX = Math.min(...xs) - pad, maxX = Math.max(...xs) + pad, minZ = Math.min(...zs) - pad, maxZ = Math.max(...zs) + pad;
  return { T: (x, z) => [(x - minX) * s, (maxZ - z) * s], W: (maxX - minX) * s, H: (maxZ - minZ) * s, s };
}

/** Desenha uma unidade (ou o pavimento com `pavimento: true`, que leva as 4 unidades e o núcleo). */
export function plantaSVG(tipos: Planta[], o: Opts = {}): string {
  const insts: Planta[] = o.pavimento ? tipos.flatMap((p) => [p, rot(p, -1)]) : tipos;
  const { T, W, H, s } = plantaFrame(tipos, o);
  // `px`: tamanho intrínseco em px (o minimapa do tour carrega o SVG como imagem e mede por ele).
  let svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n2(W)} ${n2(H)}"${o.px ? ` width="${n2(W)}" height="${n2(H)}"` : ''} class="pl"${o.id ? ` id="${o.id}"` : ''}>`;
  svg += `<rect width="${n2(W)}" height="${n2(H)}" fill="${COR.papel}"/>`;

  if (o.pavimento) {
    // Laje e núcleo.
    svg += rectEl([-HW, -HD, HW, HD], T, COR.flor);
    svg += rectEl([-GX, -GZ, GX, GZ], T, COR.papel);
    svg += rectEl(NUCLEO, T, COR.nucleo) + rectEl(CORREDOR, T, COR.circulacao);
  }
  for (const p of insts) {
    const q = torre.unidades.find((u) => u.final === p.final)!;
    svg += drawSacada(q.sx, q.sz, T, s, o.id ?? 'pl');
  }
  // Pisos.
  for (const p of insts) for (const a of p.ambientes) {
    const attrs = o.interativo ? ` data-amb="${a.id}"` : '';
    svg += `<g class="pl__amb pl__amb--${a.tipo}"${attrs}>` + a.rects.map((r) => rectEl(r, T, COR[a.tipo])).join('') + '</g>';
  }
  // Móveis.
  for (const p of insts) svg += `<g class="pl__mov" pointer-events="none">${p.moveis.map((m) => movelEl(m, T, s)).join('')}</g>`;
  // Paredes internas e fachada de vidro.
  for (const p of insts) {
    for (const e of edges(p)) {
      const [a, b] = [T(e[0], e[1]), T(e[2], e[3])];
      if (onFacade(e)) {
        svg += `<line x1="${n2(a[0])}" y1="${n2(a[1])}" x2="${n2(b[0])}" y2="${n2(b[1])}" stroke="${COR.vidro}" stroke-width="${n2(0.09 * s)}"/>`;
        svg += `<line x1="${n2(a[0])}" y1="${n2(a[1])}" x2="${n2(b[0])}" y2="${n2(b[1])}" stroke="${COR.papel}" stroke-width="${n2(0.03 * s)}"/>`;
      } else {
        svg += `<line x1="${n2(a[0])}" y1="${n2(a[1])}" x2="${n2(b[0])}" y2="${n2(b[1])}" stroke="${COR.parede}" stroke-width="${n2(WALL * s)}" stroke-linecap="square"/>`;
      }
    }
    for (const d of [...p.portas, p.entrada]) {
      const amb = p.ambientes.find((a) => a.rects.some((r) => d.eixo === 'x' ? d.p[0] >= r[0] - 1e-6 && d.p[0] + d.w <= r[2] + 1e-6 && (r[1] === d.p[1] || r[3] === d.p[1]) : d.p[1] >= r[1] - 1e-6 && d.p[1] + d.w <= r[3] + 1e-6 && (r[0] === d.p[0] || r[2] === d.p[0])));
      svg += portaEl(d, T, s, amb ? COR[amb.tipo] : COR.papel);
    }
  }
  if (o.pavimento) {
    // Paredes do núcleo, por cima.
    const [a, b] = [T(NUCLEO[0], NUCLEO[3]), T(NUCLEO[2], NUCLEO[1])];
    svg += `<rect x="${n2(a[0])}" y="${n2(a[1])}" width="${n2(b[0] - a[0])}" height="${n2(b[1] - a[1])}" fill="none" stroke="${COR.parede}" stroke-width="${n2(FACE * s)}"/>`;
    const [c0] = [T(0, 0)];
    // Sem rótulos (espelho de vendas): quem escreve número e status das unidades é o HTML por cima.
    if (o.rotulos !== false) {
    svg += `<text x="${n2(c0[0])}" y="${n2(c0[1] - 2.0 * s)}" text-anchor="middle" font-size="${n2(0.42 * s)}" fill="${COR.mudo}" font-family="Segoe UI, system-ui, sans-serif">Elevadores</text>`;
    svg += `<text x="${n2(c0[0])}" y="${n2(c0[1] + 0.15 * s)}" text-anchor="middle" font-size="${n2(0.42 * s)}" fill="${COR.mudo}" font-family="Segoe UI, system-ui, sans-serif">Hall</text>`;
    svg += `<text x="${n2(c0[0])}" y="${n2(c0[1] + 2.4 * s)}" text-anchor="middle" font-size="${n2(0.42 * s)}" fill="${COR.mudo}" font-family="Segoe UI, system-ui, sans-serif">Escada · serviço</text>`;
    for (const p of insts) {
      const q = torre.unidades.find((u) => u.final === p.final)!;
      const [tx, ty] = T(q.sx * 9.6, q.sz * 10.4);
      svg += `<text x="${n2(tx)}" y="${n2(ty)}" text-anchor="middle" font-size="${n2(0.62 * s)}" fill="${COR.acento}" font-family="Segoe UI, system-ui, sans-serif" font-weight="600" letter-spacing="2">FINAL ${q.final}</text>`;
    }
    }
  }
  if (o.rotulos !== false) {
    for (const p of insts) for (const a of p.ambientes) {
      const big = a.rects.reduce((m, r) => (area(r) > area(m) ? r : m));
      const [lx, lz] = a.rotulo ?? [(big[0] + big[2]) / 2, (big[1] + big[3]) / 2];
      const [tx, ty] = T(lx, lz);
      const fs = (a.tipo === 'banho' || a.tipo === 'circulacao' || a.tipo === 'servico' ? 0.26 : 0.32) * s;
      svg += `<g class="pl__lbl" pointer-events="none" font-family="Segoe UI, system-ui, sans-serif" text-anchor="middle">`;
      svg += `<text x="${n2(tx)}" y="${n2(ty)}" font-size="${n2(fs)}" fill="${COR.texto}">${esc(a.nome)}</text>`;
      svg += `<text x="${n2(tx)}" y="${n2(ty + fs * 1.2)}" font-size="${n2(fs * 0.85)}" fill="${COR.mudo}">${fmtM2(areaAmb(a))} m²</text></g>`;
    }
    if (!o.pavimento) for (const p of insts) {
      const q = torre.unidades.find((u) => u.final === p.final)!;
      const sa = sacadaQuina(q.sx, q.sz).area;
      const [x, z] = [q.sx * (GX + 1.7), q.sz * (GZ + 1.55)];
      const [tx, ty] = T(x, z);
      svg += `<g font-family="Segoe UI, system-ui, sans-serif" text-anchor="middle" pointer-events="none"><text x="${n2(tx)}" y="${n2(ty)}" font-size="${n2(0.32 * s)}" fill="${COR.texto}">Sacada gourmet</text><text x="${n2(tx)}" y="${n2(ty + 0.38 * s)}" font-size="${n2(0.27 * s)}" fill="${COR.mudo}">${fmtM2(sa)} m²</text></g>`;
    }
  }
  if (o.nos) for (const p of insts) for (const nd of p.nos ?? []) {
    const [tx, ty] = T(...nd.pos);
    svg += `<circle class="pl__no" data-no="${nd.id}" cx="${n2(tx)}" cy="${n2(ty)}" r="${n2(0.13 * s)}" fill="${COR.acento}" stroke="#fff" stroke-width="${n2(0.04 * s)}"/>`;
  }
  // Norte.
  const [nx, ny] = [W - 0.9 * s, 0.9 * s];
  svg += `<g transform="translate(${n2(nx)} ${n2(ny)})" font-family="Segoe UI, system-ui, sans-serif"><path d="M0 ${n2(-0.45 * s)}L${n2(0.2 * s)} ${n2(0.25 * s)}L0 ${n2(0.1 * s)}L${n2(-0.2 * s)} ${n2(0.25 * s)}Z" fill="${COR.texto}"/><text y="${n2(0.62 * s)}" text-anchor="middle" font-size="${n2(0.26 * s)}" fill="${COR.mudo}">N</text></g>`;
  return svg + '</svg>';
}
