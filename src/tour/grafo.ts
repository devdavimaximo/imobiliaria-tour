/**
 * Links entre nós do tour gerados das PLANTAS (CLAUDE.md, armadilhas: nada de seta posicionada no chute).
 *
 * 1. Passagens: portas e trechos `abertos` do `tipologias.json`; nas áreas comuns (`comuns.json`), toda divisa entre
 *    ambientes que não tem parede (paredes de vidro só passam nos `vaos`). Porta de correr na fachada leva para "fora"
 *    (a sacada).
 * 2. Caminhos: de cada nó, pelos ambientes sem nó (hall, closet…), até o primeiro ambiente com nó. Fica o caminho mais
 *    curto até cada destino.
 * 3. Visibilidade: a seta aponta para a PASSAGEM por onde se sai do ambiente, nunca através de parede; se o ponto
 *    seguinte (a porta do destino ou o próprio nó) aparece pelo vão, mira nele. Destinos que saem pela mesma porta e
 *    seguem para o mesmo lado (diferença < 25°) viram uma seta só, a do mais próximo; o resto se alcança a partir dele.
 *    Setas da mesma porta ficam a pelo menos SEP graus uma da outra (os anéis no chão não se sobrepõem).
 * Conferência: `inalcancaveis()` (de qualquer nó, as setas chegam a todos os outros do pavimento).
 */
export type Pt = [number, number];
export type Rect = [number, number, number, number];
export interface Lugar { id: string; rects: Rect[] }
/** p = centro do vão; seg = as duas pontas do vão (para saber o que se vê através dele). */
export interface Passagem { p: Pt; a: string; b: string; seg: [Pt, Pt] }
export interface NoPos { id: string; pos: Pt }
export interface Link { nodeId: string; /** graus, 0 = norte, horário */ yaw: number }

export const FORA = '__fora__';
const EPS = 1e-6;
const dist = (a: Pt, b: Pt) => Math.hypot(b[0] - a[0], b[1] - a[1]);
/** Rumo de a para b: 0 = norte (+z), 90 = leste (+x). Igual ao yaw do panorama (centro da imagem = norte). */
export const rumo = (a: Pt, b: Pt) => (Math.atan2(b[0] - a[0], b[1] - a[1]) * 180) / Math.PI;
const norm180 = (d: number) => ((((d + 180) % 360) + 360) % 360) - 180;
/** Separação mínima (graus) entre setas que saem pela mesma porta. */
export const SEP = 30;
/** O segmento a→b atravessa o vão s (cruzamento próprio)? */
function cruza(a: Pt, b: Pt, s: [Pt, Pt]): boolean {
  const o = (p: Pt, q: Pt, r: Pt) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  return o(a, b, s[0]) * o(a, b, s[1]) < 0 && o(s[0], s[1], a) * o(s[0], s[1], b) < 0;
}

export function lugarDe(lugares: Lugar[], p: Pt): string {
  const l = lugares.find((a) => a.rects.some((r) => p[0] > r[0] + EPS && p[0] < r[2] - EPS && p[1] > r[1] + EPS && p[1] < r[3] - EPS));
  return l?.id ?? FORA;
}

// ------------------------------------------------------------------------------------------- passagens
interface PortaLike { p: Pt; eixo: 'x' | 'z'; w: number; correr?: boolean }
/** Apartamento: portas internas, portas de correr da fachada (→ sacada) e trechos abertos. A porta de entrada fica de fora. */
export function passagensApto(lugares: Lugar[], portas: PortaLike[], abertos: Rect[] = []): Passagem[] {
  const out: Passagem[] = [];
  const lados = (c: Pt, eixo: 'x' | 'z') => {
    const d = 0.2;
    const [p1, p2]: [Pt, Pt] = eixo === 'x' ? [[c[0], c[1] - d], [c[0], c[1] + d]] : [[c[0] - d, c[1]], [c[0] + d, c[1]]];
    return [lugarDe(lugares, p1), lugarDe(lugares, p2)] as const;
  };
  for (const d of portas) {
    const c: Pt = d.eixo === 'x' ? [d.p[0] + d.w / 2, d.p[1]] : [d.p[0], d.p[1] + d.w / 2];
    const [a, b] = lados(c, d.eixo);
    if (a === b || ((a === FORA || b === FORA) && !d.correr)) continue;
    out.push({ p: c, a, b, seg: d.eixo === "x" ? [[d.p[0], d.p[1]], [d.p[0] + d.w, d.p[1]]] : [[d.p[0], d.p[1]], [d.p[0], d.p[1] + d.w]] });
  }
  for (const [x0, z0, x1, z1] of abertos) {
    const c: Pt = [(x0 + x1) / 2, (z0 + z1) / 2];
    const [a, b] = lados(c, Math.abs(z1 - z0) < EPS ? 'x' : 'z');
    if (a !== b && a !== FORA && b !== FORA) out.push({ p: c, a, b, seg: [[x0, z0], [x1, z1]] });
  }
  return out;
}

interface Parede { de: Pt; ate: Pt; mat: string; vaos?: [number, number][] }
/** Áreas comuns: divisas entre ambientes sem parede (paredes de vidro passam só nos vãos). */
export function passagensAbertas(lugares: Lugar[], paredes: Parede[]): Passagem[] {
  const out: Passagem[] = [];
  const sub = (lo: number, hi: number, cuts: [number, number][]) => {
    let segs: [number, number][] = [[lo, hi]];
    for (const [a, b] of cuts) segs = segs.flatMap(([l, h]) => (b <= l + EPS || a >= h - EPS ? [[l, h]] : [...(a > l + EPS ? [[l, a]] : []), ...(b < h - EPS ? [[b, h]] : [])] as [number, number][]));
    return segs.filter(([l, h]) => h - l > 0.5); // vão menor que 50 cm não é passagem
  };
  for (let i = 0; i < lugares.length; i++)
    for (let j = i + 1; j < lugares.length; j++)
      for (const r of lugares[i]!.rects)
        for (const q of lugares[j]!.rects) {
          // Divisa vertical (x constante) ou horizontal (z constante) com sobreposição positiva.
          const cands: { h: boolean; c: number; lo: number; hi: number }[] = [];
          for (const c of [r[0], r[2]]) if (Math.abs(c - q[0]) < EPS || Math.abs(c - q[2]) < EPS) cands.push({ h: false, c, lo: Math.max(r[1], q[1]), hi: Math.min(r[3], q[3]) });
          for (const c of [r[1], r[3]]) if (Math.abs(c - q[1]) < EPS || Math.abs(c - q[3]) < EPS) cands.push({ h: true, c, lo: Math.max(r[0], q[0]), hi: Math.min(r[2], q[2]) });
          for (const L of cands) {
            if (L.hi - L.lo < EPS) continue;
            const cuts: [number, number][] = [];
            for (const w of paredes) {
              const h = Math.abs(w.de[1] - w.ate[1]) < EPS, c = h ? w.de[1] : w.de[0];
              if (h !== L.h || Math.abs(c - L.c) > 0.05) continue;
              const [a, b] = h ? [w.de[0], w.ate[0]] : [w.de[1], w.ate[1]];
              const lo = Math.min(a, b), hi = Math.max(a, b);
              if (w.mat === 'vidro' && w.vaos?.length) cuts.push(...sub(lo, hi, w.vaos));
              else cuts.push([lo, hi]);
            }
            for (const [lo, hi] of sub(L.lo, L.hi, cuts)) {
              const m = (lo + hi) / 2;
              out.push({ p: L.h ? [m, L.c] : [L.c, m], a: lugares[i]!.id, b: lugares[j]!.id, seg: L.h ? [[lo, L.c], [hi, L.c]] : [[L.c, lo], [L.c, hi]] });
            }
          }
        }
  return out;
}

// ------------------------------------------------------------------------------------------- links
export function gerarLinks(lugares: Lugar[], passagens: Passagem[], nos: NoPos[]): Map<string, Link[]> {
  const nosEm = new Map<string, NoPos[]>();
  for (const n of nos) {
    const l = lugarDe(lugares, n.pos);
    nosEm.set(l, [...(nosEm.get(l) ?? []), n]);
  }
  const res = new Map<string, Link[]>();
  for (const n of nos) {
    const inicio = lugarDe(lugares, n.pos);
    // Melhor caminho até cada destino: custo e os dois primeiros pontos (a porta de saída e o seguinte).
    const best = new Map<string, { custo: number; via: Pt[]; saida: Passagem }>();
    const walk = (lugar: string, at: Pt, custo: number, via: Pt[], vis: Set<string>, saida?: Passagem) => {
      for (const ps of passagens) {
        const prox = ps.a === lugar ? ps.b : ps.b === lugar ? ps.a : null;
        if (!prox || vis.has(prox)) continue;
        const c = custo + dist(at, ps.p), v = [...via, ps.p];
        const alvos = nosEm.get(prox);
        if (alvos?.length) {
          for (const t of alvos) {
            const total = c + dist(ps.p, t.pos);
            if (total < (best.get(t.id)?.custo ?? Infinity)) best.set(t.id, { custo: total, via: [...v, t.pos], saida: saida ?? ps });
          }
          continue; // não atravessa ambiente que tem nó
        }
        walk(prox, ps.p, c, v, new Set([...vis, prox]), saida ?? ps);
      }
    };
    walk(inicio, n.pos, 0, [], new Set([inicio]));

    const links: Link[] = [];
    const vizinhos = (nosEm.get(inicio) ?? []).filter((t) => t.id !== n.id);
    for (const t of vizinhos) links.push({ nodeId: t.id, yaw: rumo(n.pos, t.pos) });
    // Agrupa por porta de saída e, dentro dela, pelo lado para onde o caminho segue.
    const porPorta = new Map<string, { id: string; custo: number; ang: number; porta: Pt; vista: number | null }[]>();
    for (const [id, b] of best) {
      const [p1, w2] = [b.via[0]!, b.via[1]!];
      // Dois nós no mesmo ambiente (living e cozinha integrados): cada porta "pertence" ao mais próximo dela; o outro
      // chega lá pelo vizinho, sem repetir as setas.
      if (vizinhos.some((t) => dist(t.pos, p1) < dist(n.pos, p1))) continue;
      const ang = norm180(rumo(p1, w2) - rumo(n.pos, p1));
      const k = p1.map((v) => v.toFixed(2)).join(':');
      // Se o ponto seguinte (a porta do destino, ou o próprio nó) aparece através do vão, a seta mira nele.
      const vista = cruza(n.pos, w2, b.saida.seg) ? rumo(n.pos, w2) : null;
      porPorta.set(k, [...(porPorta.get(k) ?? []), { id, custo: b.custo, ang, porta: p1, vista }]);
    }
    for (const grupo of porPorta.values()) {
      grupo.sort((a, b) => a.ang - b.ang);
      const clusters: (typeof grupo)[] = [];
      for (const g of grupo) {
        const last = clusters.at(-1);
        if (last && g.ang - last.at(-1)!.ang < 25) last.push(g);
        else clusters.push([g]);
      }
      const yaw0 = rumo(n.pos, grupo[0]!.porta);
      const setas = clusters.map((c, i) => {
        const m = c.reduce((a, b) => (b.custo < a.custo ? b : a));
        return { nodeId: m.id, yaw: yaw0 + norm180((m.vista ?? yaw0 + (i - (clusters.length - 1) / 2) * SEP) - yaw0) };
      });
      // Separação mínima entre as setas da mesma porta (os anéis no chão não podem se sobrepor), centrada na porta.
      setas.sort((a, b) => a.yaw - b.yaw);
      for (let i = 1; i < setas.length; i++) setas[i]!.yaw = Math.max(setas[i]!.yaw, setas[i - 1]!.yaw + SEP);
      if (setas.length > 1) {
        const meio = (setas[0]!.yaw + setas.at(-1)!.yaw) / 2, alvo = setas.reduce((s, x) => s + x.yaw, 0) / setas.length;
        const d = Math.max(-SEP, Math.min(SEP, alvo - meio));
        for (const x of setas) x.yaw += d;
      }
      links.push(...setas);
    }
    res.set(n.id, links);
  }
  return res;
}

/** Nós que não se alcançam só pelas setas a partir de `inicio` (deve ser vazio dentro de um pavimento). */
export function inalcancaveis(links: Map<string, Link[]>, inicio: string): string[] {
  const vis = new Set([inicio]);
  const fila = [inicio];
  while (fila.length) for (const l of links.get(fila.shift()!) ?? []) if (!vis.has(l.nodeId)) vis.add(l.nodeId), fila.push(l.nodeId);
  return [...links.keys()].filter((k) => !vis.has(k));
}
