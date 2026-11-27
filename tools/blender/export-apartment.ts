/**
 * `npm run panos`, passo 1: o apartamento como DADOS para o Blender (tools/blender/build_apartment.py).
 * Tudo sai das mesmas fontes do site: paredes e vidro das arestas da planta (`edges` de src/site/plantaSvg.ts),
 * ambientes, portas, móveis e nós de `src/data/tipologias.json`, peças de `assets/manifest.json` (itens da curadoria),
 * fachada/sacadas/brises/laje de cima de `towerBoxes()` e o entorno de `entornoBoxes()`.
 * Eixos da torre (x leste, y cima, z norte); o Python converte com o mesmo b() do bake da torre.
 */
import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import tipologias from '../../src/data/tipologias.json';
import torre from '../../src/data/torre.json';
import emp from '../../src/data/empreendimento.json';
import manifest from '../../assets/manifest.json';
import { edges, GX, GZ, HD, HW, onFacade, sacadaQuina, type Movel, type Planta, type Porta, type Rect } from '../../src/site/plantaSvg';
import { andarY, entornoBoxes, ROOF, towerBoxes, type Box } from '../../src/tower/geometry';

const ROOT = resolve(import.meta.dirname, '..', '..');
const M = torre.massa;
const PORTA_H = 2.1;
/** Alturas reais (m) das peças escaladas pela altura: o retângulo da planta é só a pegada. */
const ALT = { cadeira: 0.8, banqueta: 0.65 }; // banqueta: assento de balcão para a ilha de 0,90 m (0,76 é altura de bar)

/** Luz de dia dos interiores (≈ 15 h, sol de noroeste entrando pela fachada norte). Direção que aponta PARA o sol. */
export const SOL_DIA = (() => {
  const az = (-38 * Math.PI) / 180, el = (36 * Math.PI) / 180; // az: a partir do norte, negativo = oeste
  return [Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)] as [number, number, number];
})();

type Line = { h: boolean; c: number; lo: number; hi: number };
const EPS = 1e-6;

/** Une intervalos colineares (paredes de dois ambientes vizinhos viram uma parede só). */
function mergeLines(segs: [number, number, number, number][]): Line[] {
  const groups = new Map<string, Line[]>();
  for (const s of segs) {
    const h = Math.abs(s[1] - s[3]) < EPS;
    const L: Line = h ? { h, c: s[1], lo: Math.min(s[0], s[2]), hi: Math.max(s[0], s[2]) } : { h, c: s[0], lo: Math.min(s[1], s[3]), hi: Math.max(s[1], s[3]) };
    const k = `${h ? 'h' : 'v'}${L.c.toFixed(3)}`;
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(L);
  }
  const out: Line[] = [];
  for (const ls of groups.values()) {
    ls.sort((a, b) => a.lo - b.lo);
    let cur = { ...ls[0]! };
    for (const l of ls.slice(1)) {
      if (l.lo <= cur.hi + EPS) cur.hi = Math.max(cur.hi, l.hi);
      else { out.push(cur); cur = { ...l }; }
    }
    out.push(cur);
  }
  return out;
}

const portaLine = (d: Porta): Line => (d.eixo === 'x' ? { h: true, c: d.p[1], lo: d.p[0], hi: d.p[0] + d.w } : { h: false, c: d.p[0], lo: d.p[1], hi: d.p[1] + d.w });

/** Paredes com os vãos das portas recortados (+ verga acima de cada vão). */
function paredes(p: Planta) {
  const lines = mergeLines(edges(p).filter((s) => !onFacade(s)));
  const portas = [...p.portas, p.entrada].filter((d) => !d.correr && d.w > 0).map(portaLine);
  const pecas: { h: boolean; c: number; lo: number; hi: number; y0: number; y1: number }[] = [];
  for (const L of lines) {
    let parts: [number, number][] = [[L.lo, L.hi]];
    for (const d of portas) {
      if (d.h !== L.h || Math.abs(d.c - L.c) > EPS || d.hi <= L.lo + EPS || d.lo >= L.hi - EPS) continue;
      parts = parts.flatMap(([a, b]) => (d.hi <= a || d.lo >= b ? [[a, b]] : [...(d.lo > a ? [[a, d.lo]] : []), ...(d.hi < b ? [[d.hi, b]] : [])]) as [number, number][]);
      pecas.push({ ...L, lo: Math.max(d.lo, L.lo), hi: Math.min(d.hi, L.hi), y0: PORTA_H, y1: tipologias.peDireito });
    }
    for (const [a, b] of parts) if (b - a > 0.01) pecas.push({ ...L, lo: a, hi: b, y0: 0, y1: tipologias.peDireito });
  }
  return pecas;
}

const ambienteDe = (p: Planta, x: number, z: number) => p.ambientes.find((a) => a.rects.some((r) => x >= r[0] - EPS && x <= r[2] + EPS && z >= r[1] - EPS && z <= r[3] + EPS));
const centro = (r: Rect): [number, number] => [(r[0] + r[2]) / 2, (r[1] + r[3]) / 2];

// ------------------------------------------------------------------ peças (móveis da planta → assets / procedurais)
type Peca =
  | { tipo: 'asset'; id: string; arquivo: string; r: Rect; y: number; f: string; modo: 'fit' | 'real' | 'altura'; alvo?: number; cabo?: boolean; nota?: string }
  | { tipo: 'proc'; proc: string; r: Rect; y: number; h: number; f?: string; mat?: string; nota?: string; extra?: Record<string, unknown> };

const assetsById = new Map(manifest.assets.map((a) => [a.id, a as typeof a & { bruto?: string; pendente?: string }]));
export function arquivo(id: string): string | null {
  const a = assetsById.get(id);
  if (!a || a.pendente || !a.bruto) return null;
  const dir = join(ROOT, a.bruto);
  if (!existsSync(dir)) return null;
  const f = readdirSync(dir).find((n) => /\.(glb|gltf)$/i.test(n));
  return f ? join(a.bruto, f).replaceAll('\\', '/') : null;
}
const pendentes = new Set<string>();
/** Asset se baixado; senão a peça procedural provisória (registrada em `provisorias`). */
function assetOu(id: string, r: Rect, y: number, f: string, modo: 'fit' | 'real' | 'altura', alvo: number | undefined, proc: Omit<Extract<Peca, { tipo: 'proc' }>, 'tipo'>): Peca {
  const arq = arquivo(id);
  if (arq) return { tipo: 'asset', id, arquivo: arq, r, y, f, modo, ...(alvo ? { alvo } : {}) };
  pendentes.add(id);
  return { tipo: 'proc', ...proc, nota: `provisória no lugar de ${id} (download pendente)` };
}

function pecas(p: Planta): Peca[] {
  const out: Peca[] = [];
  const naSacada = (r: Rect) => Math.abs(r[3]) > GZ + 0.01 || Math.abs(r[1]) > GZ + 0.01 || Math.abs(r[2]) > GX + 0.01 || Math.abs(r[0]) > GX + 0.01;
  const flip = { n: 's', s: 'n', l: 'o', o: 'l' } as Record<string, string>;
  const cadeirasEm = (m: Movel, f0 = 'cadeira_palhinha') => {
    const [x0, z0, x1, z1] = m.r, n = m.n ?? 4, horiz = x1 - x0 >= z1 - z0, per = Math.ceil(n / 2);
    for (let i = 0; i < per; i++) {
      if (horiz) {
        const x = x0 + ((x1 - x0) * (i + 0.5)) / per;
        out.push({ tipo: 'asset', id: f0, arquivo: arquivo(f0)!, r: [x - 0.24, z1 - 0.05, x + 0.24, z1 + 0.5], y: 0, f: 's', modo: 'altura', alvo: ALT.cadeira });
        out.push({ tipo: 'asset', id: f0, arquivo: arquivo(f0)!, r: [x - 0.24, z0 - 0.5, x + 0.24, z0 + 0.05], y: 0, f: 'n', modo: 'altura', alvo: ALT.cadeira });
      } else {
        const z = z0 + ((z1 - z0) * (i + 0.5)) / per;
        out.push({ tipo: 'asset', id: f0, arquivo: arquivo(f0)!, r: [x1 - 0.05, z - 0.24, x1 + 0.5, z + 0.24], y: 0, f: 'o', modo: 'altura', alvo: ALT.cadeira });
        out.push({ tipo: 'asset', id: f0, arquivo: arquivo(f0)!, r: [x0 - 0.5, z - 0.24, x0 + 0.05, z + 0.24], y: 0, f: 'l', modo: 'altura', alvo: ALT.cadeira });
      }
    }
  };
  /** Lado do retângulo encostado numa parede do ambiente (para armário aéreo, cadeira da escrivaninha…). */
  const ladoParede = (r: Rect): string => {
    const a = ambienteDe(p, ...centro(r));
    const box = a ? a.rects.reduce((m, q) => [Math.min(m[0], q[0]), Math.min(m[1], q[1]), Math.max(m[2], q[2]), Math.max(m[3], q[3])] as Rect) : r;
    const d = { s: r[1] - box[1], n: box[3] - r[3], o: r[0] - box[0], l: box[2] - r[2] };
    return Object.entries(d).sort((a2, b2) => a2[1] - b2[1])[0]![0];
  };

  for (const m of p.moveis) {
    const amb = ambienteDe(p, ...centro(m.r));
    const sac = naSacada(m.r);
    const f = m.f ?? 's';
    switch (m.t) {
      case 'casal':
        out.push(assetOu('cama_casal', m.r, 0, f, 'fit', undefined, { proc: 'cama', r: m.r, y: 0, h: 0.55, f }));
        break;
      case 'solteiro':
        // Manta de cor por quarto (oliva no 2, terracota no 3): sem ela o quarto inteiro ficava branco e madeira.
        out.push(assetOu('cama_solteiro', m.r, 0, f, 'fit', undefined, { proc: 'cama', r: m.r, y: 0, h: 0.5, f, mat: amb?.id === 'quarto3' ? 'almofada' : 'almofada_oliva' }));
        break;
      case 'sofa':
        if (sac) {
          // estar_fogo é um conjunto (sofá + poltronas + mesa): vai para a quina da sacada, em escala real pela altura.
          const sx = Math.sign(m.r[0] + m.r[2]), sz = Math.sign(m.r[1] + m.r[3]);
          const q: Rect = [Math.min(sx * (GX + 0.25), sx * (HW + torre.sacadaCanto.balanco - 0.25)), Math.min(sz * (GZ + 0.25), sz * (HD + torre.sacadaCanto.balanco - 0.25)), Math.max(sx * (GX + 0.25), sx * (HW + torre.sacadaCanto.balanco - 0.25)), Math.max(sz * (GZ + 0.25), sz * (HD + torre.sacadaCanto.balanco - 0.25))];
          out.push(assetOu('estar_fogo', q, 0, f, 'altura', 0.78, { proc: 'sofa', r: m.r, y: 0, h: 0.8, f, mat: 'linho' }));
        }
        else out.push(assetOu('sofa_linho', m.r, 0, f, 'fit', undefined, { proc: 'sofa', r: m.r, y: 0, h: 0.82, f, mat: 'linho' }));
        break;
      case 'poltrona':
        // Poltronas da sacada (2Q): o conjunto estar_fogo na quina, como o sofá da sacada do 3Q. Antes a espreguiçadeira
        // era encaixada no quadrado de 0,8 m da poltrona e saía em miniatura (escala 0,4).
        if (sac) {
          if (!out.some((q) => q.tipo === 'asset' && q.id === 'estar_fogo')) {
            const sx = Math.sign(m.r[0] + m.r[2]), sz = Math.sign(m.r[1] + m.r[3]);
            const q: Rect = [Math.min(sx * (GX + 0.25), sx * (HW + torre.sacadaCanto.balanco - 0.25)), Math.min(sz * (GZ + 0.25), sz * (HD + torre.sacadaCanto.balanco - 0.25)), Math.max(sx * (GX + 0.25), sx * (HW + torre.sacadaCanto.balanco - 0.25)), Math.max(sz * (GZ + 0.25), sz * (HD + torre.sacadaCanto.balanco - 0.25))];
            out.push(assetOu('estar_fogo', q, 0, f, 'altura', 0.78, { proc: 'sofa', r: m.r, y: 0, h: 0.8, f, mat: 'linho' }));
          }
        }
        else out.push(assetOu('modern_arm_chair_01', m.r, 0, f, 'real', undefined, { proc: 'sofa', r: m.r, y: 0, h: 0.8, f }));
        break;
      case 'mesa':
        if ((m.n ?? 0) >= 4) {
          out.push({ tipo: 'proc', proc: sac ? 'mesa_externa' : 'mesa_jantar', r: m.r, y: 0, h: 0.75, mat: sac ? 'teca' : 'freijo', ...(sac ? { nota: 'provisória no lugar de mesa_teca_externa (download pendente)' } : {}) });
          if (sac) pendentes.add('mesa_teca_externa');
          cadeirasEm(m);
          if (!sac) {
            const [cx, cz] = centro(m.r);
            out.push(assetOu('pendente_papel', [cx - 0.25, cz - 0.25, cx + 0.25, cz + 0.25], 0, 's', 'real', undefined, { proc: 'pendente', r: [cx - 0.22, cz - 0.22, cx + 0.22, cz + 0.22], y: 1.75, h: 0.4, mat: 'papel' }));
            out.push({ tipo: 'asset', id: 'ceramic_vase_02', arquivo: arquivo('ceramic_vase_02')!, r: [cx - 0.12, cz - 0.12, cx + 0.12, cz + 0.12], y: 0.75, f: 's', modo: 'real' });
          }
        } else {
          out.push({ tipo: 'asset', id: 'modern_coffee_table_01', arquivo: arquivo('modern_coffee_table_01')!, r: m.r, y: 0, f: 's', modo: 'real' });
          const [cx, cz] = centro(m.r);
          out.push({ tipo: 'asset', id: 'livros', arquivo: arquivo('livros')!, r: [cx - 0.2, cz - 0.15, cx + 0.2, cz + 0.15], y: 0.39, f: 's', modo: 'fit' });
        }
        break;
      case 'tapete':
        // Bouclé greige (o off-white saía branco chapado ocupando todo o pé do panorama do living).
        out.push({ tipo: 'proc', proc: 'tapete', r: m.r, y: 0, h: 0.015, mat: 'tapete' });
        break;
      case 'planta':
        out.push(sac ? { tipo: 'asset', id: 'agave_vaso', arquivo: arquivo('agave_vaso')!, r: m.r, y: 0, f: 's', modo: 'altura', alvo: 0.95 } : { tipo: 'asset', id: 'monstera', arquivo: arquivo('monstera')!, r: m.r, y: 0, f: 's', modo: 'altura', alvo: 1.35 });
        break;
      case 'bancada': {
        out.push({ tipo: 'proc', proc: sac ? 'bancada_gourmet' : 'bancada', r: m.r, y: 0, h: 0.9, f: ladoParede(m.r) });
        // Aéreo na bancada da cozinha. No 2Q a cozinha é linear dentro do living (não há ambiente "cozinha"): a bancada
        // com cooktop é que diz que é a cozinha. Sem ilha para o styling, os utensílios vão para a própria bancada.
        const dentro = (c: Movel) => { const [cx, cz] = centro(c.r); return cx > m.r[0] && cx < m.r[2] && cz > m.r[1] && cz < m.r[3]; };
        const temCooktop = !sac && p.moveis.some((c) => c.t === 'cooktop' && dentro(c));
        if (amb?.id === 'cozinha' || temCooktop) out.push({ tipo: 'proc', proc: 'aereo', r: m.r, y: 1.55, h: 0.75, f: ladoParede(m.r) });
        if (temCooktop && amb?.id !== 'cozinha' && !p.moveis.some((c) => c.t === 'ilha')) {
          const [x0, z0, x1, z1] = m.r, lx = x1 - x0 >= z1 - z0, cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
          const livre = p.moveis.filter((c) => (c.t === 'cuba' || c.t === 'cooktop') && dentro(c)).map((c) => c.r);
          // Ponta da bancada sem cuba nem cooktop: tábua e jarra ali.
          const t0 = lx ? x0 : z0, t1 = lx ? x1 : z1;
          const ocup = livre.map((r) => (lx ? [r[0], r[2]] : [r[1], r[3]]) as [number, number]).sort((a, b) => a[0] - b[0]);
          const vaos: [number, number][] = [];
          let cur = t0;
          for (const [a, b] of ocup) { if (a - cur > 0.5) vaos.push([cur, a]); cur = Math.max(cur, b); }
          if (t1 - cur > 0.5) vaos.push([cur, t1]);
          // Tábua no maior vão livre, jarra no segundo (ou na outra ponta do mesmo vão, se só houver um).
          vaos.sort((a, b) => (b[1] - b[0]) - (a[1] - a[0]));
          const [va, vb] = vaos[0] ?? [t0, t0 + 0.6];
          const at = (u0: number, u1: number, s: number): Rect => (lx ? [u0, cz - s, u1, cz + s] : [cx - s, u0, cx + s, u1]);
          out.push({ tipo: 'asset', id: 'wooden_cutting_board', arquivo: arquivo('wooden_cutting_board')!, r: at(va + 0.08, va + 0.4, 0.14), y: 0.9, f: 's', modo: 'real' });
          const jm = vaos[1] ? (vaos[1][0] + vaos[1][1]) / 2 : vb - 0.2;
          out.push({ tipo: 'asset', id: 'jug_01', arquivo: arquivo('jug_01')!, r: at(jm - 0.1, jm + 0.1, 0.1), y: 0.9, f: 's', modo: 'real' });
        }
        break;
      }
      case 'cuba':
        if (amb?.tipo === 'banho') out.push({ tipo: 'proc', proc: 'bancada_banho', r: m.r, y: 0, h: 0.85, f: ladoParede(m.r) });
        else out.push({ tipo: 'proc', proc: 'cuba_embutida', r: m.r, y: 0.9, h: 0.02 });
        break;
      case 'cooktop':
        out.push({ tipo: 'proc', proc: 'cooktop', r: m.r, y: 0.9, h: 0.012 });
        break;
      case 'ilha': {
        out.push({ tipo: 'proc', proc: 'ilha', r: m.r, y: 0, h: 0.9 });
        // Banquetas do lado do living (3 unidades), viradas para a ilha.
        const [x0, , x1, z1] = m.r;
        for (let i = 0; i < 3; i++) {
          const x = x0 + ((x1 - x0) * (i + 0.5)) / 3;
          out.push({ tipo: 'asset', id: 'banqueta_japandi', arquivo: arquivo('banqueta_japandi')!, r: [x - 0.2, z1 + 0.05, x + 0.2, z1 + 0.45], y: 0, f: 's', modo: 'altura', alvo: ALT.banqueta });
        }
        const [cx, cz] = centro(m.r);
        out.push({ tipo: 'asset', id: 'wooden_bowl_01', arquivo: arquivo('wooden_bowl_01')!, r: [cx - 0.16, cz - 0.16, cx + 0.16, cz + 0.16], y: 0.9, f: 's', modo: 'real' });
        out.push({ tipo: 'asset', id: 'wooden_cutting_board', arquivo: arquivo('wooden_cutting_board')!, r: [cx + 0.45, cz - 0.15, cx + 0.9, cz + 0.12], y: 0.9, f: 's', modo: 'real' });
        out.push({ tipo: 'asset', id: 'jug_01', arquivo: arquivo('jug_01')!, r: [cx - 0.75, cz - 0.1, cx - 0.5, cz + 0.1], y: 0.9, f: 's', modo: 'real' });
        break;
      }
      case 'armario': {
        const proc = amb?.id === 'lavanderia' ? 'maquina' : amb?.id === 'despensa' ? 'prateleiras' : 'armario';
        const h = proc === 'maquina' ? 0.88 : amb?.id === 'cozinha' ? 2.3 : 2.45;
        out.push({ tipo: 'proc', proc, r: m.r, y: 0, h, f: ladoParede(m.r) });
        break;
      }
      case 'tanque':
        out.push({ tipo: 'proc', proc: 'tanque', r: m.r, y: 0, h: 0.85 });
        break;
      case 'box':
        out.push({ tipo: 'proc', proc: 'box', r: m.r, y: 0, h: 2.05 });
        break;
      case 'vaso':
        out.push({ tipo: 'proc', proc: 'vaso', r: m.r, y: 0, h: 0.4, f });
        break;
      case 'escrivaninha': {
        const lado = ladoParede(m.r);
        out.push({ tipo: 'proc', proc: 'escrivaninha', r: m.r, y: 0, h: 0.75, f: lado });
        // Cadeira do lado oposto à parede, virada para ela.
        const [cx, cz] = centro(m.r);
        const off = { n: [0, -0.55], s: [0, 0.55], l: [-0.55, 0], o: [0.55, 0] }[lado as 'n'] as [number, number];
        out.push({ tipo: 'asset', id: 'cadeira_palhinha', arquivo: arquivo('cadeira_palhinha')!, r: [cx + off[0] - 0.24, cz + off[1] - 0.24, cx + off[0] + 0.24, cz + off[1] + 0.24], y: 0, f: lado, modo: 'altura', alvo: ALT.cadeira });
        // Styling da mesa: livros numa ponta, vaso na outra.
        const [x0, z0, x1, z1] = m.r, lx = x1 - x0 >= z1 - z0;
        const ponta = (t: number, s: number): Rect => (lx ? [x0 + (x1 - x0) * t - s, cz - s, x0 + (x1 - x0) * t + s, cz + s] : [cx - s, z0 + (z1 - z0) * t - s, cx + s, z0 + (z1 - z0) * t + s]);
        out.push({ tipo: 'asset', id: 'livros', arquivo: arquivo('livros')!, r: ponta(0.2, 0.14), y: 0.75, f: 's', modo: 'fit' });
        out.push({ tipo: 'asset', id: 'ceramic_vase_04', arquivo: arquivo('ceramic_vase_04')!, r: ponta(0.82, 0.1), y: 0.75, f: 's', modo: 'real' });
        break;
      }
      case 'churrasqueira':
        out.push({ tipo: 'proc', proc: 'churrasqueira', r: m.r, y: 0, h: 0.9, f });
        break;
      case 'espreguicadeira':
        out.push({ tipo: 'asset', id: 'espreguicadeira_teca', arquivo: arquivo('espreguicadeira_teca')!, r: m.r, y: 0, f: flip[f] === 'n' ? 'n' : f, modo: 'fit' });
        break;
      default:
        break;
    }
  }

  // Styling que a planta não desenha: luminária ao lado do sofá, almofadas, criados-mudos e pendentes de cabeceira,
  // toalhas, cortinas nas janelas dos quartos.
  for (const m of p.moveis) {
    if (m.t === 'sofa' && !naSacada(m.r)) {
      const [x0, z0, x1, z1] = m.r;
      out.push({ tipo: 'asset', id: 'luminaria_piso', arquivo: arquivo('luminaria_piso')!, r: [x1 + 0.05, z0, x1 + 0.45, z0 + 0.4], y: 0, f: 's', modo: 'altura', alvo: 1.6 });
      const [cx, cz] = centro(m.r);
      out.push({ tipo: 'asset', id: 'throw_pillows_01', arquivo: arquivo('throw_pillows_01')!, r: [cx - 0.5, cz - 0.3, cx + 0.5, cz + 0.3], y: 0.42, f: m.f ?? 's', modo: 'real' });
      void x0; void z1;
    }
    if (m.t === 'casal') {
      const f = m.f ?? 's', [x0, z0, x1, z1] = m.r;
      // Cabeceira = lado oposto a f; criados-mudos dos dois lados dela.
      const ns = f === 'l' || f === 'o';
      const hx = f === 'l' ? x0 : f === 'o' ? x1 : 0, hz = f === 'n' ? z0 : f === 's' ? z1 : 0;
      const lados: Rect[] = ns
        ? [[f === 'l' ? hx : hx - 0.5, z0 - 0.5, f === 'l' ? hx + 0.5 : hx, z0 - 0.05], [f === 'l' ? hx : hx - 0.5, z1 + 0.05, f === 'l' ? hx + 0.5 : hx, z1 + 0.5]]
        : [[x0 - 0.5, f === 'n' ? hz : hz - 0.5, x0 - 0.05, f === 'n' ? hz + 0.5 : hz], [x1 + 0.05, f === 'n' ? hz : hz - 0.5, x1 + 0.5, f === 'n' ? hz + 0.5 : hz]];
      for (const r of lados) {
        if (!ambienteDe(p, ...centro(r))) continue;
        out.push({ tipo: 'asset', id: 'side_table_01', arquivo: arquivo('side_table_01')!, r, y: 0, f, modo: 'real' });
        const [cx, cz] = centro(r);
        out.push({ tipo: 'asset', id: 'modern_ceiling_lamp_01', arquivo: arquivo('modern_ceiling_lamp_01')!, r: [cx - 0.2, cz - 0.2, cx + 0.2, cz + 0.2], y: 0.95, f: 's', modo: 'real', cabo: true, nota: 'pendente de cabeceira (cabo até o forro)' });
      }
    }
    if (m.t === 'casal' || m.t === 'solteiro') {
      // Quadro na parede da cabeceira (lado oposto a f), acima dela, centrado na cama.
      const f = m.f ?? 's', head = flip[f]!, [x0, z0, x1, z1] = m.r, [cx, cz] = centro(m.r);
      const w = m.t === 'casal' ? 1.1 : 0.6, h = m.t === 'casal' ? 0.6 : 0.75, e = 0.03;
      const r: Rect = head === 'n' ? [cx - w / 2, z1 - e, cx + w / 2, z1] : head === 's' ? [cx - w / 2, z0, cx + w / 2, z0 + e] : head === 'l' ? [x1 - e, cz - w / 2, x1, cz + w / 2] : [x0, cz - w / 2, x0 + e, cz + w / 2];
      out.push({ tipo: 'proc', proc: 'quadro', r, y: 1.2, h });
    }
    if (m.t === 'box') {
      // Toalhas dobradas na ponta livre da bancada do mesmo banho (antes ficavam soltas num canto, flutuando).
      const a = ambienteDe(p, ...centro(m.r));
      const cuba = a && p.moveis.find((c) => c.t === 'cuba' && ambienteDe(p, ...centro(c.r)) === a);
      if (cuba) {
        // A cuba é um cilindro central de raio 0,36 × lado menor (build_apartment.py): a toalha cabe no espaço até ela.
        const [x0, z0, x1, z1] = cuba.r, alongX = x1 - x0 >= z1 - z0;
        const len = alongX ? x1 - x0 : z1 - z0, raio = 0.36 * Math.min(x1 - x0, z1 - z0);
        const prof = Math.min(0.3, (len - 2 * raio) / 2 - 0.07);
        const tr: Rect = alongX ? [x0 + 0.04, z0 + 0.06, x0 + 0.04 + prof, z1 - 0.06] : [x0 + 0.06, z0 + 0.04, x1 - 0.06, z0 + 0.04 + prof];
        out.push(assetOu('toalha_dobrada', tr, 0.83, 's', 'fit', undefined, { proc: 'toalha', r: tr, y: 0.83, h: 0.08, mat: 'felpa' }));
      }
    }
  }
  return out;
}

/** Janelas (segmentos de fachada) dos ambientes íntimos recebem cortina. */
function cortinas(p: Planta) {
  const out: { h: boolean; c: number; lo: number; hi: number; lado: number }[] = [];
  for (const a of p.ambientes) {
    if (a.tipo !== 'intimo') continue;
    for (const r of a.rects) {
      if (Math.abs(Math.abs(r[3]) - GZ) < EPS) out.push({ h: true, c: r[3], lo: r[0], hi: r[2], lado: -Math.sign(r[3]) });
      if (Math.abs(Math.abs(r[1]) - GZ) < EPS) out.push({ h: true, c: r[1], lo: r[0], hi: r[2], lado: -Math.sign(r[1]) });
      if (Math.abs(Math.abs(r[2]) - GX) < EPS) out.push({ h: false, c: r[2], lo: r[1], hi: r[3], lado: -Math.sign(r[2]) });
      if (Math.abs(Math.abs(r[0]) - GX) < EPS) out.push({ h: false, c: r[0], lo: r[1], hi: r[3], lado: -Math.sign(r[0]) });
    }
  }
  return out;
}

/** Vidro da pele: o da unidade é claro; o resto do perímetro do andar é vidro de vizinho (interior não modelado). */
function vidros(p: Planta) {
  const meus = mergeLines(edges(p).filter(onFacade));
  const perim: Line[] = [
    { h: true, c: GZ, lo: -GX, hi: GX }, { h: true, c: -GZ, lo: -GX, hi: GX },
    { h: false, c: GX, lo: -GZ, hi: GZ }, { h: false, c: -GX, lo: -GZ, hi: GZ },
  ];
  const viz: Line[] = [];
  for (const L of perim) {
    let parts: [number, number][] = [[L.lo, L.hi]];
    for (const m of meus) if (m.h === L.h && Math.abs(m.c - L.c) < EPS) parts = parts.flatMap(([a, b]) => (m.hi <= a || m.lo >= b ? [[a, b]] : [...(m.lo > a ? [[a, m.lo]] : []), ...(m.hi < b ? [[m.hi, b]] : [])]) as [number, number][]);
    for (const [a, b] of parts) if (b - a > 0.01) viz.push({ ...L, lo: a, hi: b });
  }
  return { meus, vizinhos: viz };
}

export function exportApartment(tipId: string, andar: number) {
  const t = tipologias.tipologias.find((x) => x.id === tipId);
  if (!t) throw new Error(`tipologia ${tipId} não existe`);
  const p = t.planta as unknown as Planta;
  const u = torre.unidades.find((x) => x.final === p.final)!;
  const y0 = andarY(andar);
  const faixa = emp.faixasDeVista.find((f) => andar >= f.andares[0]! && andar <= f.andares[1]!)!.id;

  // Torre: tudo menos a pele de vidro (a do andar da unidade é refeita com vãos; as outras viram dois blocos).
  const y1 = y0 + M.peDireito;
  const torreBoxes: Box[] = towerBoxes().filter((b) => b.m !== 'vidro' || b.y1 - b.y0 < M.terreo);
  const ins = torre.fachada.recuoPele;
  torreBoxes.push({ m: 'vidro', x0: -HW + ins, y0: M.terreo, z0: -HD + ins, x1: HW - ins, y1: y0 - 0.005, z1: HD - ins });
  torreBoxes.push({ m: 'vidro', x0: -HW + ins, y0: y1 - M.laje, z0: -HD + ins, x1: HW - ins, y1: ROOF, z1: HD - ins });

  const sac = sacadaQuina(u.sx, u.sz);
  const pcs = pecas(p);
  return {
    tipologia: tipId,
    final: p.final,
    andar,
    faixa,
    y0,
    peDireito: tipologias.peDireito,
    alturaOlho: tipologias.alturaOlho,
    portaH: PORTA_H,
    sol: SOL_DIA,
    /** Face de baixo da laje de cima (forro da sacada, onde ficam os spots da noite). */
    tetoSacada: y0 + M.peDireito - M.laje,
    /** Meia largura/profundidade da torre com as sacadas (x leste, z norte): o jardim do lote fica fora disso. */
    torreMeia: [HW + torre.sacadaCanto.balanco, HD + torre.sacadaCanto.balanco],
    ambientes: p.ambientes.map((a) => ({ id: a.id, nome: a.nome, tipo: a.tipo, rects: a.rects })),
    sacada: { poly: sac.poly, area: sac.area },
    paredes: paredes(p),
    vidros: vidros(p),
    portas: [...p.portas, p.entrada].map((d) => ({ ...d, entrada: d === p.entrada })),
    cortinas: cortinas(p),
    pecas: pcs,
    provisorias: [...pendentes],
    nos: (p.nos ?? []).map((n) => ({ id: n.id, nome: n.nome, pos: n.pos })),
    torre: torreBoxes,
    entorno: entornoBoxes(),
  };
}
