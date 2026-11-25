/**
 * Luz de fim de tarde — fonte única para o bake (tools/blender) e para o site (materiais assados e entorno).
 * Referencial do three: y para cima, +z = fachada principal (rua).
 */
const s = { x: -90, y: 32, z: 70 };
const len = Math.hypot(s.x, s.y, s.z);
/** Direção (normalizada) que aponta PARA o sol: ≈ 16° de elevação, vindo de oeste-noroeste da fachada principal. */
export const SUN_DIR: [number, number, number] = [s.x / len, s.y / len, s.z / len];

export const LIGHT = {
  /** Cor do sol (sRGB) e força no Cycles (W/m²: branco difuso de frente = 1,0 por unidade de força). */
  sunColor: '#ffb36e',
  sunStrength: 0.62,
  /** Tamanho angular do sol (sombra levemente macia). */
  sunAngleDeg: 1.2,
  /** Céu do Cycles = o mesmo degradê do fundo do site (horizonte quente → alto azul acinzentado). */
  skyHorizon: '#eeac77',
  skyZenith: '#5a7597',
  skyGround: '#6f604f',
  skyStrength: 0.22,
  /**
   * Ganho do atlas no site: cor = albedo × irradiância assada × GAIN. Calibrado para a luz provisória da M-4
   * (sol 5,2 / hemisfério 1,7 no three ≈ 1,65 × albedo de frente para o sol).
   */

} as const;

/** Ganho do atlas no site (cor = albedo × irradiância × GAIN): só runtime, fora do hash do bake. */
export const GAIN = 4.4;

/** Albedo (sRGB) de cada material: tinge a luz rebatida no bake e é a cor base no site. */
export const ALBEDO = {
  concreto: '#e6ded1',
  laje: '#efe9de',
  vidro: '#3d505c',
  caixilho: '#2a2a2a',
  madeira: '#94603b',
  guarda: '#bcd2d8',
  agua: '#4d8ea6',
  quadra: '#b3a998',
  arvore: '#4f5a3a',
  chao: '#8d877c',
} as const;
