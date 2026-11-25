/**
 * `npm run bake`, passo 1: a cena do hero como dados (as mesmas listas de caixas do site) para o Blender.
 * Roda no Node via Vite SSR (tools/blender/bake.mjs).
 */
import { GROUND, bakeLayout, entornoBoxes, sceneHash, towerBoxes } from '../../src/tower/geometry';
import { ALBEDO, LIGHT, SUN_DIR } from '../../src/tower/light';

export function exportTower() {
  const layout = bakeLayout();
  return {
    hash: sceneHash({ LIGHT, SUN_DIR, ALBEDO, layout }),
    layout,
    ground: GROUND,
    sun: SUN_DIR,
    light: LIGHT,
    albedo: ALBEDO,
    tower: towerBoxes(),
    entorno: entornoBoxes(),
  };
}
