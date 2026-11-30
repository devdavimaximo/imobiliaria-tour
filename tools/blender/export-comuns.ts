/**
 * `npm run panos -- --tipologia=comum`, passo 1: as áreas comuns (M-11) como DADOS para o Blender
 * (tools/blender/build_comuns.py). Fontes: `src/data/comuns.json` (ambientes, paredes, móveis e nós do térreo e do
 * rooftop), `src/data/torre.json` (pé-direito do térreo, recuo do vidro, piscina, pavilhão, coroamento),
 * `towerBoxes()`/`entornoBoxes()` (a torre e as quadras do hero) e `assets/manifest.json` (peças da curadoria).
 * Toda a arquitetura sai como caixas prontas ({m, x0..z1}); o Python só desenha, mobilia, ilumina e renderiza.
 * Eixos da torre (x leste, y cima, z norte), como o export do apartamento.
 */
import comuns from '../../src/data/comuns.json';
import torre from '../../src/data/torre.json';
import { SUN_DIR } from '../../src/tower/light';
import { entornoBoxes, ROOF, towerBoxes, type Box } from '../../src/tower/geometry';
import { arquivo, SOL_DIA } from './export-apartment';

type Rect = [number, number, number, number];
type Caixa = { m: string; x0: number; y0: number; z0: number; x1: number; y1: number; z1: number; col?: 'acima' | 'arquitetura' };
type Peca =
  | { tipo: 'asset'; id: string; arquivo: string; r: Rect; y: number; f: string; modo: 'fit' | 'real' | 'altura'; alvo?: number; cabo?: boolean }
  | { tipo: 'proc'; proc: string; r: Rect; y: number; h: number; f?: string; mat?: string; nota?: string };
type Movel = { t: string; r: number[]; f?: string; n?: number; y?: number; aereo?: boolean };

const M = torre.massa, F = torre.fachada, R = torre.rooftopLazer, C = torre.coroamento;
const HW = M.largura / 2, HD = M.profundidade / 2;
/** Vidro do térreo (recuado) e pé-direito interno do térreo (até a laje de transição). */
const GX = HW - F.recuoTerreo, GZ = HD - F.recuoTerreo, PD_TERREO = M.terreo - F.transicao;
/** Piso do rooftop = topo da laje da cobertura (a mesma cota da água na torre). */
const RF = towerBoxes().find((b) => b.m === 'agua')!.y0;
const COBERTURA = RF + C.alturaPilares; // face de baixo da laje flutuante do coroamento
const E = 0.003; // pontas entram 3 mm no vizinho (faces coplanares saem pretas no Cycles)

const cx = (r: Rect) => (r[0] + r[2]) / 2, cz = (r: Rect) => (r[1] + r[3]) / 2;
const rr = (r: number[]) => r as Rect;
const caixa = (m: string, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, col?: Caixa['col']): Caixa =>
  ({ m, x0: Math.min(x0, x1), y0: Math.min(y0, y1), z0: Math.min(z0, z1), x1: Math.max(x0, x1), y1: Math.max(y0, y1), z1: Math.max(z0, z1), ...(col ? { col } : {}) });

/** Retângulo menos buracos (todos alinhados aos eixos) → retângulos. */
function menos(r: Rect, furos: Rect[]): Rect[] {
  let out: Rect[] = [r];
  for (const h of furos) {
    out = out.flatMap((q) => {
      if (h[0] >= q[2] || h[2] <= q[0] || h[1] >= q[3] || h[3] <= q[1]) return [q];
      const res: Rect[] = [];
      if (h[1] > q[1]) res.push([q[0], q[1], q[2], h[1]]);
      if (h[3] < q[3]) res.push([q[0], h[3], q[2], q[3]]);
      const z0 = Math.max(q[1], h[1]), z1 = Math.min(q[3], h[3]);
      if (h[0] > q[0]) res.push([q[0], z0, h[0], z1]);
      if (h[2] < q[2]) res.push([h[2], z0, q[2], z1]);
      return res.filter((s) => s[2] - s[0] > 0.01 && s[3] - s[1] > 0.01);
    });
  }
  return out;
}

// ------------------------------------------------------------------ peças
const pendentes = new Set<string>();
function assetOu(id: string, r: Rect, y: number, f: string, modo: 'fit' | 'real' | 'altura', alvo: number | undefined, proc: Omit<Extract<Peca, { tipo: 'proc' }>, 'tipo'>): Peca {
  const arq = arquivo(id);
  if (arq) return { tipo: 'asset', id, arquivo: arq, r, y, f, modo, ...(alvo ? { alvo } : {}) };
  pendentes.add(id);
  return { tipo: 'proc', ...proc, nota: `provisória no lugar de ${id} (download pendente)` };
}
const asset = (id: string, r: Rect, y: number, f: string, modo: 'fit' | 'real' | 'altura', alvo?: number): Peca => {
  const arq = arquivo(id);
  if (!arq) throw new Error(`asset ${id} não baixado (assets/raw)`);
  return { tipo: 'asset', id, arquivo: arq, r, y, f, modo, ...(alvo ? { alvo } : {}) };
};

function pecas(moveis: Movel[], externo: boolean): Peca[] {
  const out: Peca[] = [];
  for (const m of moveis) {
    const r = rr(m.r), f = m.f ?? 's';
    switch (m.t) {
      case 'recepcao': out.push({ tipo: 'proc', proc: 'recepcao', r, y: 0, h: 1.1, f }); break;
      case 'tapete': out.push({ tipo: 'proc', proc: 'tapete', r, y: 0, h: 0.015, mat: 'tapete' }); break;
      case 'sofa': out.push(assetOu('sofa_linho', r, 0, f, 'fit', undefined, { proc: 'sofa', r, y: 0, h: 0.82, f, mat: 'linho' })); break;
      case 'poltrona': out.push(asset('modern_arm_chair_01', r, 0, f, 'real')); break;
      case 'mesa_centro':
        out.push(asset('modern_coffee_table_01', r, 0, 's', 'real'));
        out.push(asset('livros', [cx(r) - 0.2, cz(r) - 0.15, cx(r) + 0.2, cz(r) + 0.15], 0.39, 's', 'fit'));
        break;
      case 'mesa_lateral': out.push(asset('side_table_01', r, 0, 's', 'real')); break;
      case 'luminaria': out.push(asset('luminaria_piso', r, 0, 's', 'altura', 1.6)); break;
      case 'pendente': {
        const y = m.y ?? 1.75;
        out.push(assetOu('pendente_papel', r, y, 's', 'real', undefined, { proc: 'pendente', r: [cx(r) - 0.22, cz(r) - 0.22, cx(r) + 0.22, cz(r) + 0.22], y, h: 0.4, mat: 'papel' }));
        break;
      }
      case 'planta': out.push(asset('monstera', r, 0, 's', 'altura', externo ? 1.35 : 1.55)); break;
      case 'planta_externa': out.push(asset('agave_vaso', r, 0, 's', 'altura', 0.95)); break;
      // Banco monolítico de travertino (proporção do modelo ≈ 1,4 : 1 : 0,35): escala pela altura de assento.
      case 'banco': out.push(asset('banco_travertino', r, 0, f, 'altura', 0.42)); break;
      case 'esteira': out.push(assetOu('esteira', r, 0, f, 'fit', undefined, { proc: 'esteira', r, y: 0, h: 1.4, f })); break;
      case 'rack_halteres': out.push(assetOu('rack_halteres', r, 0, f, 'fit', undefined, { proc: 'rack_halteres', r, y: 0, h: 0.85, f })); break;
      case 'banco_supino': out.push(assetOu('banco_supino', r, 0, f, 'fit', undefined, { proc: 'banco_supino', r, y: 0, h: 0.45, f })); break;
      case 'colchonete': out.push({ tipo: 'proc', proc: 'colchonete', r, y: 0, h: 0.012, mat: 'eva' }); break;
      case 'bike': out.push({ tipo: 'proc', proc: 'bike', r, y: 0, h: 1.18, f }); break;
      case 'kettlebells': out.push({ tipo: 'proc', proc: 'kettlebells', r, y: 0, h: 0.35 }); break;
      case 'bola': out.push({ tipo: 'proc', proc: 'bola', r, y: 0, h: Math.min(r[2] - r[0], r[3] - r[1]) }); break;
      case 'espreguicadeira': out.push(asset('espreguicadeira_teca', r, 0, f, 'fit')); break;
      case 'estar_externo': out.push(asset('estar_fogo', r, 0, f, 'altura', 0.78)); break;
      case 'aparador': {
        out.push({ tipo: 'proc', proc: 'aparador', r, y: 0, h: 0.75, f });
        const lz = r[3] - r[1] >= r[2] - r[0];
        const at = (t: number, s: number): Rect => (lz ? [cx(r) - s, r[1] + (r[3] - r[1]) * t - s, cx(r) + s, r[1] + (r[3] - r[1]) * t + s] : [r[0] + (r[2] - r[0]) * t - s, cz(r) - s, r[0] + (r[2] - r[0]) * t + s, cz(r) + s]);
        out.push(asset('ceramic_vase_01', at(0.2, 0.12), 0.75, 's', 'real'));
        out.push(asset('livros', at(0.5, 0.16), 0.75, 's', 'fit'));
        out.push(asset('ceramic_vase_02', at(0.78, 0.12), 0.75, 's', 'real'));
        break;
      }
      case 'mesa': {
        // Mesa do salão (curadoria item 40: procedural, cadeiras e pendentes do apartamento). n lugares: 2 em cada
        // cabeceira e o resto dividido nas laterais, a cada ~0,6 m.
        const n = m.n ?? 8, lz = r[3] - r[1] >= r[2] - r[0], porLado = (n - 4) / 2;
        out.push({ tipo: 'proc', proc: 'mesa_jantar', r, y: 0, h: 0.75, mat: 'freijo' });
        const cad = (q: Rect, ff: string) => out.push(asset('cadeira_palhinha', q, 0, ff, 'altura', 0.8));
        const [x0, z0, x1, z1] = r;
        for (let i = 0; i < porLado; i++) {
          if (lz) {
            const z = z0 + ((z1 - z0) * (i + 0.5)) / porLado;
            cad([x1 - 0.05, z - 0.24, x1 + 0.5, z + 0.24], 'o');
            cad([x0 - 0.5, z - 0.24, x0 + 0.05, z + 0.24], 'l');
          } else {
            const x = x0 + ((x1 - x0) * (i + 0.5)) / porLado;
            cad([x - 0.24, z1 - 0.05, x + 0.24, z1 + 0.5], 's');
            cad([x - 0.24, z0 - 0.5, x + 0.24, z0 + 0.05], 'n');
          }
        }
        for (const s of [-0.3, 0.3]) {
          if (lz) {
            cad([cx(r) + s - 0.24, z0 - 0.55, cx(r) + s + 0.24, z0 - 0.07], 'n');
            cad([cx(r) + s - 0.24, z1 + 0.07, cx(r) + s + 0.24, z1 + 0.55], 's');
          } else {
            cad([x0 - 0.55, cz(r) + s - 0.24, x0 - 0.07, cz(r) + s + 0.24], 'l');
            cad([x1 + 0.07, cz(r) + s - 0.24, x1 + 0.55, cz(r) + s + 0.24], 'o');
          }
        }
        // Styling: vasos e livros ao longo do tampo.
        for (const t of [0.25, 0.75]) {
          const q: Rect = lz ? [cx(r) - 0.12, z0 + (z1 - z0) * t - 0.12, cx(r) + 0.12, z0 + (z1 - z0) * t + 0.12] : [x0 + (x1 - x0) * t - 0.12, cz(r) - 0.12, x0 + (x1 - x0) * t + 0.12, cz(r) + 0.12];
          out.push(asset(t < 0.5 ? 'ceramic_vase_02' : 'ceramic_vase_04', q, 0.75, 's', 'real'));
        }
        break;
      }
      case 'bancada':
        out.push({ tipo: 'proc', proc: 'bancada', r, y: 0, h: 0.9, f });
        if (m.aereo) out.push({ tipo: 'proc', proc: 'aereo', r, y: 1.55, h: 0.75, f });
        break;
      case 'cuba': out.push({ tipo: 'proc', proc: 'cuba_embutida', r, y: 0.9, h: 0.02 }); break;
      case 'cooktop': out.push({ tipo: 'proc', proc: 'cooktop', r, y: 0.9, h: 0.012 }); break;
      case 'ilha': {
        out.push({ tipo: 'proc', proc: 'ilha', r, y: 0, h: 0.9 });
        const [x0, , x1, z1] = r;
        for (let i = 0; i < 4; i++) {
          const x = x0 + ((x1 - x0) * (i + 0.5)) / 4;
          out.push(asset('banqueta_japandi', [x - 0.2, z1 + 0.05, x + 0.2, z1 + 0.45], 0, 's', 'altura', 0.65));
        }
        out.push(asset('wooden_bowl_01', [cx(r) - 0.16, cz(r) - 0.16, cx(r) + 0.16, cz(r) + 0.16], 0.9, 's', 'real'));
        out.push(asset('jug_01', [cx(r) - 1.0, cz(r) - 0.1, cx(r) - 0.8, cz(r) + 0.1], 0.9, 's', 'real'));
        break;
      }
      default:
        throw new Error(`móvel desconhecido nas áreas comuns: ${m.t}`);
    }
  }
  return out;
}

// ------------------------------------------------------------------ térreo
function terreo(pav: (typeof comuns.pavimentos)[number]) {
  const H = PD_TERREO, cx_: Caixa[] = [];
  const vidros: { h: boolean; c: number; lo: number; hi: number; inward: number }[] = [];
  const pv = (h: boolean, c: number, lo: number, hi: number, inward: number) => {
    cx_.push(h ? caixa('vidro', lo, 0, c - 0.01, hi, H + E, c + 0.01) : caixa('vidro', c - 0.01, 0, lo, c + 0.01, H + E, hi));
    vidros.push({ h, c, lo, hi, inward });
  };
  // Pele do térreo em 4 panos finos (a caixa de vidro maciça da torre deixaria a câmera DENTRO do vidro).
  pv(true, GZ, -GX, GX, -1); pv(true, -GZ, -GX, GX, 1); pv(false, GX, -GZ, GZ, -1); pv(false, -GX, -GZ, GZ, 1);
  // Porta de entrada: montantes e travessa pretos rente ao vidro.
  const en = pav.entrada!;
  for (const x of en.x) cx_.push(caixa('metal_preto', x - 0.03, 0, en.z - 0.07, x + 0.03, 2.9, en.z - 0.01));
  cx_.push(caixa('metal_preto', en.x[0], 2.87, en.z - 0.07, en.x[1], 2.93, en.z - 0.01));
  cx_.push(caixa('metal_preto', (en.x[0] + en.x[1]) / 2 - 0.012, 0.9, en.z - 0.12, (en.x[0] + en.x[1]) / 2 + 0.012, 1.9, en.z - 0.07));

  // Piso externo do lote (até o gramado da cidade) e pisos/forros internos por ambiente.
  const meia = [HW + torre.sacadaCanto.balanco, HD + torre.sacadaCanto.balanco];
  cx_.push(caixa('piso_externo', -meia[0]! - 6, -0.02, -meia[1]! - 6, meia[0]! + 6, 0.004, meia[1]! + 6));
  for (const a of pav.ambientes) {
    for (const r of a.rects as Rect[]) {
      cx_.push(caixa(a.piso, r[0], 0, r[1], r[2], 0.012, r[3]));
      const fy = (a as { forro?: number }).forro ?? H;
      cx_.push(caixa('teto', r[0], fy - 0.03, r[1], r[2], fy, r[3], 'acima'));
    }
  }
  // Núcleo (elevadores e escada) em travertino; vergas nas pontas do hall dos elevadores (forro rebaixado).
  for (const r of pav.nucleo as Rect[]) cx_.push(caixa('travertino', r[0], 0, r[1], r[2], H + E, r[3]));
  const cor = pav.ambientes.find((a) => a.id === 'elevadores')!;
  const [k0, kz0, k1, kz1] = cor.rects[0] as Rect, fy = (cor as { forro?: number }).forro ?? H;
  cx_.push(caixa('travertino', k0, fy, kz0 - E, k0 + 0.12, H + E, kz1 + E), caixa('travertino', k1 - 0.12, fy, kz0 - E, k1, H + E, kz1 + E));
  // Paredes (off = faixa de espessura em relação à linha, para alinhar com a face do núcleo).
  for (const w of pav.paredes!) {
    const h = w.de[1] === w.ate[1], c = h ? w.de[1]! : w.de[0]!, [o0, o1] = w.off as [number, number];
    const lo = Math.min(h ? w.de[0]! : w.de[1]!, h ? w.ate[0]! : w.ate[1]!), hi = Math.max(h ? w.de[0]! : w.de[1]!, h ? w.ate[0]! : w.ate[1]!);
    // Ponta que encosta no vidro para 1 cm antes dele; a que encosta no núcleo entra 3 mm.
    const a0 = Math.abs(Math.abs(lo) - (h ? GX : GZ)) < 1e-6 ? lo + 0.02 : lo - E, a1 = Math.abs(Math.abs(hi) - (h ? GX : GZ)) < 1e-6 ? hi - 0.02 : hi + E;
    let parts: [number, number][] = [[a0, a1]];
    for (const [v0, v1] of (w as { vaos?: number[][] }).vaos ?? []) parts = parts.flatMap(([p, q]) => [[p, Math.min(q, v0!)], [Math.max(p, v1!), q]] as [number, number][]).filter(([p, q]) => q - p > 0.01);
    for (const [p, q] of parts) {
      cx_.push(h ? caixa(w.mat, p, 0, c + o0, q, H + E, c + o1) : caixa(w.mat, c + o0, 0, p, c + o1, H + E, q));
      if (w.mat === 'vidro') {
        // Divisória de vidro: perfis pretos no chão, no forro e a cada ~1,25 m.
        const n = Math.max(1, Math.round((q - p) / 1.25));
        for (let i = 0; i <= n; i++) {
          const t = p + ((q - p) * i) / n;
          cx_.push(h ? caixa('metal_preto', t - 0.02, 0, c + o0 - 0.015, t + 0.02, H + E, c + o1 + 0.015) : caixa('metal_preto', c + o0 - 0.015, 0, t - 0.02, c + o1 + 0.015, H + E, t + 0.02));
        }
        for (const [y0, y1] of [[0, 0.06], [H - 0.06, H + E]]) cx_.push(h ? caixa('metal_preto', p, y0!, c + o0 - 0.015, q, y1!, c + o1 + 0.015) : caixa('metal_preto', c + o0 - 0.015, y0!, p, c + o1 + 0.015, y1!, q));
      }
    }
  }
  // Revestimentos: ripado de freijó (salão) e espelho (academia), colados na face indicada.
  const ripas: Caixa[] = [];
  for (const rv of pav.revestimentos!) {
    const h = rv.de[1] === rv.ate[1], c = h ? rv.de[1]! : rv.de[0]!, s = { n: 1, s: -1, l: 1, o: -1 }[rv.lado as 'n']!;
    const lo = Math.min(h ? rv.de[0]! : rv.de[1]!, h ? rv.ate[0]! : rv.ate[1]!), hi = Math.max(h ? rv.de[0]! : rv.de[1]!, h ? rv.ate[0]! : rv.ate[1]!);
    const [y0, y1] = (rv as { y?: number[] }).y ?? [0, H];
    const at = (u0: number, u1: number, d0: number, d1: number, yy0: number, yy1: number, m: string) =>
      (h ? caixa(m, u0, yy0, c + s * d0, u1, yy1, c + s * d1) : caixa(m, c + s * d0, yy0, u0, c + s * d1, yy1, u1));
    if (rv.mat === 'ripado') {
      ripas.push(at(lo, hi, 0, 0.012, 0, H + E, 'escuro'));
      for (let u = lo + 0.03; u + 0.04 <= hi - 0.01; u += 0.085) ripas.push(at(u, u + 0.04, 0.012, 0.045, 0.012, H - 0.01, 'freijo'));
    } else {
      cx_.push(at(lo, hi, 0, 0.012, y0!, y1!, rv.mat));
      cx_.push(at(lo, hi, 0, 0.016, y0! - 0.025, y0!, 'metal_preto'), at(lo, hi, 0, 0.016, y1!, y1! + 0.025, 'metal_preto'));
    }
  }
  cx_.push(...ripas);
  // Elevadores: portas de inox na face norte do hall dos elevadores; porta da escada na face sul.
  const el = pav.elevadores!;
  for (const [x0, x1] of el.portas) {
    cx_.push(caixa('inox', x0!, 0, el.face - 0.025, x1!, 2.3, el.face));
    cx_.push(caixa('escuro', (x0! + x1!) / 2 - 0.004, 0.005, el.face - 0.028, (x0! + x1!) / 2 + 0.004, 2.3, el.face - 0.024));
    cx_.push(caixa('metal_preto', x0! - 0.05, 0, el.face - 0.03, x1! + 0.05, 2.38, el.face - 0.024));
  }
  cx_.push(caixa('laca_branca', el.escada.x[0]!, 0, el.escada.face, el.escada.x[1]!, 2.1, el.escada.face + 0.03));
  return { peDireito: H, y0: 0, caixas: cx_, vidros, sol: SOL_DIA, ambientes: pav.ambientes.map((a) => ({ id: a.id, nome: a.nome, tipo: a.tipo, rects: a.rects, forro: (a as { forro?: number }).forro ?? H })) };
}

// ------------------------------------------------------------------ rooftop
function rooftop() {
  const P = R.piscina, V = R.pavilhao, cx_: Caixa[] = [];
  const pool: Rect = [P.x0, P.z0, P.x1, P.z1];
  // Água recuada da borda de pedra (15 cm); o lado norte fica a 15 cm dos pilares do coroamento (z = HD − 1).
  const agua: Rect = [P.x0 + 0.15, P.z0 + 0.15, P.x1 - 0.15, P.z1 - 0.15];
  const fundo = RF - 1.35;
  // Laje da cobertura com o vão da piscina.
  for (const r of menos([-HW, -HD, HW, HD], [pool])) cx_.push(caixa('laje', r[0], ROOF, r[1], r[2], RF, r[3]));
  // Borda de pedra, tanque revestido de pastilha, água.
  // Borda de pedra só no lábio (de −2 a +3 cm); abaixo dele, as paredes de pastilha. Sem sobreposição: duas faces no
  // mesmo plano sairiam pretas. A água fica 3 mm para dentro do tanque pelo mesmo motivo.
  for (const r of menos(pool, [agua])) cx_.push(caixa('pedra_clara', r[0], RF - 0.02, r[1], r[2], RF + 0.03, r[3]));
  cx_.push(caixa('pastilha', agua[0], fundo - 0.1, agua[1], agua[2], fundo, agua[3]));
  for (const r of menos(pool, [agua])) cx_.push(caixa('pastilha', r[0], fundo - 0.1, r[1], r[2], RF - 0.02, r[3]));
  cx_.push(caixa('agua_piscina', agua[0] + E, fundo + E, agua[1] + E, agua[2] - E, RF - 0.05, agua[3] - E));
  // Deck de madeira no resto (fora do pavilhão e da piscina).
  const pav: Rect = [V.x0, V.z0, V.x1, V.z1];
  for (const r of menos([-HW, -HD, HW, HD], [pool, pav])) cx_.push(caixa('deck_claro', r[0], RF, r[1], r[2], RF + 0.025, r[3]));
  // Pavilhão: piso, quatro panos de vidro (a torre o desenha como caixa maciça), forro e laje.
  cx_.push(caixa('porcelanato', V.x0, RF, V.z0, V.x1, RF + 0.02, V.z1));
  const vidros: { h: boolean; c: number; lo: number; hi: number; inward: number; y0: number; y1: number }[] = [];
  const pv = (h: boolean, c: number, lo: number, hi: number, inward: number) => {
    cx_.push(h ? caixa('vidro', lo, RF, c - 0.01, hi, RF + V.altura, c + 0.01) : caixa('vidro', c - 0.01, RF, lo, c + 0.01, RF + V.altura, hi));
    vidros.push({ h, c, lo, hi, inward, y0: RF, y1: RF + V.altura });
  };
  pv(true, V.z1, V.x0, V.x1, -1); pv(true, V.z0, V.x0, V.x1, 1); pv(false, V.x1, V.z0, V.z1, -1); pv(false, V.x0, V.z0, V.z1, 1);
  cx_.push(caixa('teto', V.x0, RF + V.altura - 0.03, V.z0, V.x1, RF + V.altura, V.z1, 'acima'));
  cx_.push(caixa('laje', V.x0 - 0.1, RF + V.altura, V.z0 - 0.1, V.x1 + 0.1, RF + V.altura + 0.25, V.z1 + 0.1, 'acima'));
  // Guarda-corpo de vidro também na face sul (a torre só tem norte, leste e oeste; no hero a face sul não aparece).
  cx_.push(caixa('guarda', -HW, RF, -HD - 0.03, HW, RF + F.guardaCorpo, -HD + 0.03));
  // Sol do fim de tarde: o mesmo azimute do hero (F1), mais baixo (6°), para a luz rasante entrar sob a cobertura.
  const az = Math.atan2(SUN_DIR[0], SUN_DIR[2]), el = (6 * Math.PI) / 180;
  const sol: [number, number, number] = [Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)];
  return {
    peDireito: V.altura, y0: RF, caixas: cx_, vidros, sol, cobertura: COBERTURA, piscina: { agua, nivel: RF - 0.05, fundo },
    pavilhao: pav,
    ambientes: [{ id: 'pavilhao', nome: 'Pavilhão do rooftop', tipo: 'social', rects: [pav], forro: V.altura }],
  };
}

export function exportComuns(pavId: string) {
  const pav = comuns.pavimentos.find((p) => p.id === pavId);
  if (!pav) throw new Error(`pavimento ${pavId} não existe em comuns.json`);
  pendentes.clear();
  const base = pavId === 'terreo' ? terreo(pav) : rooftop();
  // Torre: tudo menos o que esta cena refaz (térreo: a caixa de vidro do térreo; rooftop: laje da cobertura, água e a
  // caixa de vidro do pavilhão). Acima de 2,5 m do piso vai para "acima" (some da vista de conferência de cima).
  let torreBoxes: (Box & { col?: string })[] = towerBoxes()
    .filter((b) => (pavId === 'terreo' ? !(b.m === 'vidro' && b.y0 === 0) : !((b.m === 'laje' && b.y0 === ROOF) || b.m === 'agua' || (b.m === 'vidro' && b.y0 === RF))));
  if (pavId === 'rooftop') {
    // O tanque (1,35 m) desce abaixo da laje da cobertura: a laje do 19º e a caixa da pele de vidro são furadas no
    // vão da piscina (senão a face de cima delas fica dentro da água e o fundo sai preto). Nada disso aparece de fora.
    const P = R.piscina, pool: Rect = [P.x0, P.z0, P.x1, P.z1], corte = RF - 1.5;
    torreBoxes = torreBoxes.flatMap((b) => {
      if (b.y1 <= corte || b.y0 >= RF || b.x1 <= pool[0] || b.x0 >= pool[2] || b.z1 <= pool[1] || b.z0 >= pool[3]) return [b];
      const baixo = b.y0 < corte ? [{ ...b, y1: corte }] : [];
      const y0 = Math.max(b.y0, corte);
      return [...baixo, ...menos([b.x0, b.z0, b.x1, b.z1], [pool]).map((r) => ({ ...b, x0: r[0], z0: r[1], x1: r[2], z1: r[3], y0 }))];
    });
  }
  torreBoxes = torreBoxes.map((b) => (b.y0 >= base.y0 + 2.5 ? { ...b, col: 'acima' } : b));
  const ps = pecas(pav.moveis as Movel[], pavId === 'rooftop');
  return {
    conjunto: 'comum',
    pavimento: pavId,
    faixa: 'unica',
    alturaOlho: comuns.alturaOlho,
    torreMeia: [HW + torre.sacadaCanto.balanco, HD + torre.sacadaCanto.balanco],
    ...base,
    pecas: ps,
    provisorias: [...pendentes],
    nos: pav.nos.map((n) => ({ id: n.id, nome: n.nome, pos: n.pos, horas: n.horas })),
    torre: torreBoxes,
    entorno: entornoBoxes(),
  };
}
