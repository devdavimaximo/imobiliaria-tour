import { abs, clamp, float, floor, int, mix, positionWorld, select, step, uniform, uniformArray, vec3 } from 'three/tsl';
import type { Node } from 'three/webgpu';
import torre from '../data/torre.json';
import { TIPOS } from './geometry';

type F = Node<'float'>;
type V3 = Node<'vec3'>;

/**
 * Destaque do espelho de vendas desenhado na PRÓPRIA fachada (sem malha extra, sem draw call a mais):
 * - vidro: a pele de vidro de cada unidade "acende" como janela iluminada quando ela está disponível e passa nos
 *   filtros; o andar fixado ganha um véu claro, o andar sob o mouse um véu mais fraco, a unidade aberta acende forte;
 * - laje: a borda da laje do andar fixado/sob o mouse puxa para o dourado.
 * Andar e unidade saem da posição do fragmento (altura → andar, sinal de x/z → quina), com as medidas de `torre.json`.
 * No hero `on = 0` e nada muda.
 */
const M = torre.massa;
const N = TIPOS * torre.unidades.length;

const u = {
  on: uniform(0),
  hover: uniform(-1),
  sel: uniform(-1),
  unit: uniform(-1),
  lit: uniformArray(new Array<number>(N).fill(0), 'float'),
};

export interface OverlayState { on: boolean; hover: number | null; sel: number | null; unit: number | null; lit: number[] }
export function setOverlay(s: OverlayState): void {
  u.on.value = s.on ? 1 : 0;
  u.hover.value = s.hover ?? -1;
  u.sel.value = s.sel ?? -1;
  u.unit.value = s.unit ?? -1;
  const arr = u.lit.array as number[];
  for (let i = 0; i < N; i++) arr[i] = s.lit[i] ?? 0;
}

const igual = (a: F, b: F): F => float(1).sub(step(0.5, abs(a.sub(b))));

/** Índice do final (0..3, ordem de torre.json) pela quina em que o fragmento está. */
function finalIdx(): F {
  let acc: F = float(0);
  torre.unidades.forEach((q, i) => {
    const dentro = positionWorld.x.mul(q.sx).greaterThan(0).and(positionWorld.z.mul(q.sz).greaterThan(0));
    acc = select(dentro, float(i), acc) as F;
  });
  return acc;
}

/** Partes do destaque do vidro: mistura para o âmbar (0..1) e véu claro a somar. */
function vidroPartes(): { k: F; veu: V3; on: F } {
  const rel = positionWorld.y.sub(M.terreo).div(M.peDireito);
  const fi = floor(rel);
  const dentro = step(0, fi).mul(float(1).sub(step(TIPOS, fi)));
  const idx = int(clamp(fi, 0, TIPOS - 1).mul(torre.unidades.length).add(finalIdx()));
  const andar = fi.add(M.primeiroTipo);
  const lit = u.lit.element(idx) as unknown as F;
  const sel = igual(andar, u.sel as unknown as F), hov = igual(andar, u.hover as unknown as F), uni = igual(float(idx), u.unit as unknown as F);
  const on = dentro.mul(u.on);
  const k = clamp(lit.mul(0.82).add(uni), 0, 1).mul(on) as F;
  const veu = CLARO.mul(sel.mul(0.22).add(hov.mul(0.13)).add(uni.mul(0.55))).mul(on) as V3;
  return { k, veu, on };
}
// Âmbar saturado: o AgX desatura e lava para branco o que passa de ~1, então a janela acesa MISTURA para o âmbar
// (some o reflexo do céu, como vidro com a luz de dentro acesa) em vez de somar.
const AMBAR = vec3(0.95, 0.42, 0.1);
const CLARO = vec3(0.9, 0.82, 0.7);
const ESCURO = vec3(0.02, 0.025, 0.035);

/** Cor final do vidro (materiais assados). */
export function comVidro(base: Node): V3 {
  const { k, veu, on } = vidroPartes();
  // No espelho o vidro apagado escurece (maquete ao anoitecer): as janelas acesas saltam.
  const apagado = mix(base as V3, ESCURO, on.mul(0.5));
  return mix(apagado, AMBAR, k).add(veu) as V3;
}

/** Brilho a SOMAR (fallback de luz em tempo real, como emissive). */
export function vidroGlow(): V3 {
  const { k, veu } = vidroPartes();
  return AMBAR.mul(k).add(veu) as V3;
}

/** Mistura da cor da laje com o dourado (0..1). */
export function lajeK(): F {
  // A laje "do andar" é a que ele pisa: a 0,95 m acima dela já é o andar (a de transição tem 0,9 m).
  const fi = floor(positionWorld.y.add(0.95).sub(M.terreo).div(M.peDireito));
  const dentro = step(0, fi).mul(float(1).sub(step(TIPOS, fi)));
  const andar = fi.add(M.primeiroTipo);
  return igual(andar, u.sel as unknown as F).mul(0.8).add(igual(andar, u.hover as unknown as F).mul(0.45)).mul(dentro).mul(u.on) as F;
}

export const DOURADO = vec3(1.0, 0.74, 0.42);
export const comLaje = (base: Node) => mix(base as V3, DOURADO, lajeK());
