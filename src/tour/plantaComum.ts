import comuns from '../data/comuns.json';
import torre from '../data/torre.json';
import { COR, type Frame, type Xf } from '../site/plantaSvg';

/**
 * Plantas do condomínio para o minimapa do tour: térreo (ambientes, núcleo e paredes de `comuns.json`) e rooftop
 * (piscina e pavilhão de `torre.json`). Mesmos eixos e paleta das plantas dos apartamentos; string pura.
 */
type Rect = [number, number, number, number];
const HW = torre.massa.largura / 2, HD = torre.massa.profundidade / 2, RT = torre.fachada.recuoTerreo;
const S = 40, PAD = 0.8;
const n2 = (v: number) => +v.toFixed(2);
const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;');

export function frameComum(): Frame {
  const T: Xf = (x, z) => [(x + HW + PAD) * S, (HD + PAD - z) * S];
  return { T, W: (2 * HW + 2 * PAD) * S, H: (2 * HD + 2 * PAD) * S, s: S };
}

export function plantaComumSVG(pav: 'terreo' | 'rooftop'): string {
  const { T, W, H } = frameComum();
  const rect = (r: Rect, fill: string, extra = '') => {
    const [ax, ay] = T(r[0], r[3]), [bx, by] = T(r[2], r[1]);
    return `<rect x="${n2(ax)}" y="${n2(ay)}" width="${n2(bx - ax)}" height="${n2(by - ay)}" fill="${fill}"${extra}/>`;
  };
  const line = (a: [number, number], b: [number, number], cor: string, w: number) => {
    const [p, q] = [T(...a), T(...b)];
    return `<line x1="${n2(p[0])}" y1="${n2(p[1])}" x2="${n2(q[0])}" y2="${n2(q[1])}" stroke="${cor}" stroke-width="${n2(w * S)}" stroke-linecap="square"/>`;
  };
  const label = (x: number, z: number, t: string, fs = 0.5) => {
    const [tx, ty] = T(x, z);
    return `<text x="${n2(tx)}" y="${n2(ty)}" text-anchor="middle" font-size="${n2(fs * S)}" fill="${COR.texto}" font-family="Segoe UI, system-ui, sans-serif">${esc(t)}</text>`;
  };
  let o = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n2(W)} ${n2(H)}" width="${n2(W)}" height="${n2(H)}">`;
  o += `<rect width="${n2(W)}" height="${n2(H)}" fill="${COR.papel}"/>`;

  if (pav === 'terreo') {
    const p = comuns.pavimentos.find((x) => x.id === 'terreo')!;
    const vidro: Rect = [-HW + RT, -HD + RT, HW - RT, HD - RT];
    o += rect([-HW, -HD, HW, HD], COR.deck); // terraço coberto (recuo sob a laje de transição)
    for (const a of p.ambientes as unknown as { tipo: string; rects: Rect[] }[]) for (const r of a.rects) o += rect(r, COR[a.tipo as keyof typeof COR] ?? COR.social);
    for (const r of (p.nucleo ?? []) as Rect[]) o += rect(r, COR.nucleo);
    // Pele de vidro do térreo (com o vão da entrada) e paredes internas.
    const e = p.entrada!;
    o += line([vidro[0], vidro[1]], [vidro[2], vidro[1]], COR.vidro, 0.12) + line([vidro[0], vidro[1]], [vidro[0], vidro[3]], COR.vidro, 0.12) + line([vidro[2], vidro[1]], [vidro[2], vidro[3]], COR.vidro, 0.12);
    o += line([vidro[0], vidro[3]], [e.x[0]!, vidro[3]], COR.vidro, 0.12) + line([e.x[1]!, vidro[3]], [vidro[2], vidro[3]], COR.vidro, 0.12);
    for (const w of p.paredes ?? []) {
      if (w.mat === 'vidro') {
        const cuts = (w.vaos ?? []) as [number, number][];
        let x0 = w.de[0]!;
        for (const [a, b] of cuts) { o += line([x0, w.de[1]!], [a, w.ate[1]!], COR.vidro, 0.08); x0 = b; }
        o += line([x0, w.de[1]!], [w.ate[0]!, w.ate[1]!], COR.vidro, 0.08);
      } else o += line(w.de as [number, number], w.ate as [number, number], COR.parede, 0.15);
    }
    for (const r of (p.nucleo ?? []) as Rect[]) {
      const [ax, ay] = T(r[0], r[3]), [bx, by] = T(r[2], r[1]);
      o += `<rect x="${n2(ax)}" y="${n2(ay)}" width="${n2(bx - ax)}" height="${n2(by - ay)}" fill="none" stroke="${COR.parede}" stroke-width="${n2(0.18 * S)}"/>`;
    }
    o += label(7.7, 1.6, 'Hall') + label(7.7, -3.6, 'Academia') + label(-7.7, -0.3, 'Salão') + label(0, -0.15, 'Elevadores', 0.4);
    o += label(-12.5, -6.2, 'Terraço', 0.4) + label(7.4, HD - 0.9, 'Entrada', 0.4);
  } else {
    const R = torre.rooftopLazer;
    o += rect([-HW, -HD, HW, HD], COR.deck);
    o += rect([R.piscina.x0, R.piscina.z0, R.piscina.x1, R.piscina.z1], '#bcd3d4');
    o += rect([R.pavilhao.x0, R.pavilhao.z0, R.pavilhao.x1, R.pavilhao.z1], COR.social, ` stroke="${COR.vidro}" stroke-width="${n2(0.12 * S)}"`);
    o += line([-HW, HD], [HW, HD], COR.vidro, 0.1) + line([-HW, -HD], [HW, -HD], COR.vidro, 0.1);
    o += line([-HW, -HD], [-HW, HD], COR.vidro, 0.1) + line([HW, -HD], [HW, HD], COR.vidro, 0.1);
    o += label((R.piscina.x0 + R.piscina.x1) / 2, (R.piscina.z0 + R.piscina.z1) / 2 - 0.2, 'Piscina');
    o += label(0, (R.pavilhao.z0 + R.pavilhao.z1) / 2 - 0.2, 'Pavilhão') + label(10.5, 6, 'Deck', 0.42);
  }
  // Norte.
  const [nx, ny] = [W - 0.9 * S, 0.9 * S];
  o += `<g transform="translate(${n2(nx)} ${n2(ny)})" font-family="Segoe UI, system-ui, sans-serif"><path d="M0 ${n2(-0.45 * S)}L${n2(0.2 * S)} ${n2(0.25 * S)}L0 ${n2(0.1 * S)}L${n2(-0.2 * S)} ${n2(0.25 * S)}Z" fill="${COR.texto}"/><text y="${n2(0.62 * S)}" text-anchor="middle" font-size="${n2(0.26 * S)}" fill="${COR.mudo}">N</text></g>`;
  return o + '</svg>';
}
