import comuns from '../data/comuns.json';
import tipologias from '../data/tipologias.json';
import torre from '../data/torre.json';
import tourData from '../data/tour.json';
import { fmtM2, plantaFrame, plantaSVG, type Frame, type Planta } from '../site/plantaSvg';
import { tipologia, type Tipologia } from '../site/tipologias';
import { frameComum, plantaComumSVG } from './plantaComum';
import { SEP, gerarLinks, inalcancaveis, passagensAbertas, passagensApto, rumo, type Link, type Lugar, type Pt, type Rect } from './grafo';

/**
 * Conjunto do tour resolvido a partir das fontes únicas: posição, nome e variantes de cada nó vêm da planta
 * (`tipologias.json` / `comuns.json`); direção inicial e hotspots, do `tour.json`; links, das portas (`grafo.ts`).
 * String pura + números: roda no navegador e no Node (conferência dos links).
 */
export interface Hotspot { id: string; yaw: number; pitch: number; titulo: string; texto: string }
export interface NoTour {
  id: string;
  nome: string;
  pos: Pt;
  pavimento: string;
  /** varia pela faixa de vista (andar 5 / 11 / 17) */
  faixas: boolean;
  /** tem versão noite (no rooftop: "fim de tarde" × noite) */
  noite: boolean;
  inicial: { yaw: number; pitch: number };
  hotspots: Hotspot[];
  links: Link[];
}
/** Passo do modo guiado (M-14): legenda já preenchida, exceto {andar} (depende da faixa mostrada na hora). */
export interface PassoGuia { no: string; legenda: string; giro: number; contraste: boolean }
export interface Pavimento { id: string; nome: string; svg: string; frame: Frame }
export interface Conjunto {
  id: string;
  grupo: 'apartamento' | 'condominio';
  nome: string;
  tipologia: Tipologia | null;
  panos: string;
  inicio: string;
  nos: NoTour[];
  pavimentos: Pavimento[];
  guiado: PassoGuia[];
}

const OLHO = tipologias.alturaOlho;
const deg = (r: number) => (r * 180) / Math.PI;

function textos(t: Tipologia | null): Record<string, string> {
  return {
    sacada: t ? fmtM2(t.area.sacada) : '',
    peDireito: fmtM2(tipologias.peDireito, 2),
    peDireitoTerreo: fmtM2(torre.massa.terreo - torre.fachada.transicao, 1),
    guardaCorpo: fmtM2(torre.fachada.guardaCorpo, 2),
    pavRooftop: String(torre.massa.ultimoTipo + 1),
  };
}
const fill = (s: string, v: Record<string, string>) => s.replace(/\{(\w+)\}/g, (_, k: string) => v[k] ?? `{${k}}`);

type Cfg = (typeof tourData.conjuntos)[number];
type NoCfg = { inicial: { yaw: number; pitch: number }; hotspots: { id: string; alvo: number[]; titulo: string; texto: string }[] };

function hotspots(pos: Pt, cfg: NoCfg | undefined, v: Record<string, string>): Hotspot[] {
  return (cfg?.hotspots ?? []).slice(0, 3).map((h) => {
    const [x = 0, z = 0, y = OLHO] = h.alvo;
    const d = Math.max(0.3, Math.hypot(x - pos[0], z - pos[1]));
    return { id: h.id, yaw: rumo(pos, [x, z]), pitch: deg(Math.atan2(y - OLHO, d)), titulo: fill(h.titulo, v), texto: fill(h.texto, v) };
  });
}

/** Conferência (dev): de qualquer nó, as setas precisam levar a todos os outros do mesmo pavimento. */
function confere(links: Map<string, Link[]>, onde: string): void {
  if (!import.meta.env?.DEV) return;
  for (const k of links.keys()) {
    const fora = inalcancaveis(links, k);
    if (fora.length) console.warn(`[tour] ${onde}: de ${k} as setas não chegam a ${fora.join(', ')}`);
  }
}

type GuiaCfg = { no: string; legenda: string; giro?: number; contraste?: boolean };
const guiado = (cfg: Cfg, v: Record<string, string>): PassoGuia[] =>
  (((cfg as { guiado?: GuiaCfg[] }).guiado) ?? []).map((g) => ({ no: g.no, legenda: fill(g.legenda, v), giro: g.giro ?? 60, contraste: !!g.contraste }));

const cache = new Map<string, Conjunto>();
export const CONJUNTOS = tourData.conjuntos.map((c) => ({ id: c.id, grupo: c.grupo, nome: c.nome, tipologia: 'tipologia' in c ? c.tipologia : null }));

export function conjunto(id: string): Conjunto | null {
  if (cache.has(id)) return cache.get(id)!;
  const cfg = tourData.conjuntos.find((c) => c.id === id) as Cfg | undefined;
  if (!cfg) return null;
  const nosCfg = cfg.nos as unknown as Record<string, NoCfg>;
  let out: Conjunto;

  if (cfg.grupo === 'apartamento') {
    const t = tipologia((cfg as { tipologia: string }).tipologia)!;
    const raw = tipologias.tipologias.find((x) => x.id === t.id)!.planta.nos;
    const v = textos(t);
    const p: Planta = t.planta;
    const lugares: Lugar[] = p.ambientes.map((a) => ({ id: a.id, rects: a.rects }));
    const links = gerarLinks(lugares, passagensApto(lugares, p.portas, (p.abertos ?? []) as Rect[]), raw.map((n) => ({ id: n.id, pos: n.pos as Pt })));
    confere(links, cfg.id);
    out = {
      id: cfg.id, grupo: 'apartamento', nome: cfg.nome, tipologia: t, panos: cfg.panos, inicio: cfg.inicio,
      nos: raw.map((n) => ({
        id: n.id, nome: n.nome, pos: n.pos as Pt, pavimento: 'apto',
        faixas: !!('vistaPorFaixa' in n && n.vistaPorFaixa), noite: !!('noite' in n && n.noite),
        inicial: nosCfg[n.id]?.inicial ?? { yaw: 0, pitch: -4 },
        hotspots: hotspots(n.pos as Pt, nosCfg[n.id], v),
        links: links.get(n.id) ?? [],
      })),
      pavimentos: [{ id: 'apto', nome: t.nome, svg: plantaSVG([p], { rotulos: false, px: true, pad: 0.5 }), frame: plantaFrame([p], { pad: 0.5 }) }],
      guiado: guiado(cfg, v),
    };
  } else {
    const v = textos(null);
    const nos: NoTour[] = [];
    const pavimentos: Pavimento[] = [];
    for (const pav of comuns.pavimentos) {
      const lugares: Lugar[] = pav.ambientes.filter((a) => 'rects' in a).map((a) => ({ id: a.id, rects: (a as unknown as { rects: Rect[] }).rects }));
      const paredes = ("paredes" in pav ? pav.paredes : []) as unknown as { de: Pt; ate: Pt; mat: string; vaos?: [number, number][] }[];
      const links = gerarLinks(lugares, passagensAbertas(lugares, paredes), pav.nos.map((n) => ({ id: n.id, pos: n.pos as Pt })));
      confere(links, `${cfg.id}/${pav.id}`);
      for (const n of pav.nos)
        nos.push({
          id: n.id, nome: n.nome, pos: n.pos as Pt, pavimento: pav.id, faixas: false, noite: n.horas.includes('noite'),
          inicial: nosCfg[n.id]?.inicial ?? { yaw: 0, pitch: -4 },
          hotspots: hotspots(n.pos as Pt, nosCfg[n.id], v),
          links: links.get(n.id) ?? [],
        });
      pavimentos.push({ id: pav.id, nome: pav.nome, svg: plantaComumSVG(pav.id as 'terreo' | 'rooftop'), frame: frameComum() });
    }
    // Entre pavimentos, pelo elevador: o 1º nó de cada pavimento em comuns.json (o de chegada) ganha uma seta para o nó de
    // chegada dos outros, apontando para o núcleo (centro da torre = origem dos eixos). Afasta-se SEP graus se cair sobre outra seta.
    const chegada = comuns.pavimentos.map((p) => nos.find((n) => n.id === p.nos[0]?.id)!).filter(Boolean);
    for (const a of chegada)
      for (const b of chegada) {
        if (a === b) continue;
        let yaw = rumo(a.pos, [0, 0]);
        const perto = a.links.find((l) => Math.abs(((yaw - l.yaw + 540) % 360) - 180) < SEP);
        if (perto) yaw = perto.yaw + (((yaw - perto.yaw + 540) % 360) - 180 >= 0 ? SEP : -SEP);
        a.links.push({ nodeId: b.id, yaw });
      }
    out = { id: cfg.id, grupo: 'condominio', nome: cfg.nome, tipologia: null, panos: cfg.panos, inicio: cfg.inicio, nos, pavimentos, guiado: guiado(cfg, v) };
  }
  cache.set(id, out);
  return out;
}
