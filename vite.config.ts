import { defineConfig, type Plugin } from 'vite';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

/**
 * Dois three no mesmo build (CLAUDE.md, Stack): a torre usa three 0.187 (three/webgpu); o Photo Sphere Viewer 5.15.1
 * pede three ^0.185 e o npm instalou o 0.185.1 aninhado em @photo-sphere-viewer/core. Os plugins do PSV importam
 * 'three' sem dependência própria, então todo 'three' importado de dentro de @photo-sphere-viewer/* vai para o aninhado;
 * o resto vai para three/webgpu. O tour fica num chunk separado (import dinâmico em src/tour/open.ts).
 */
const require = createRequire(import.meta.url);
const psvThree = resolve(import.meta.dirname, 'node_modules/@photo-sphere-viewer/core/node_modules/three/build/three.module.js');
const towerThree = require.resolve('three/webgpu');
const fromPsv = (importer?: string) => !!importer && /[\\/]@photo-sphere-viewer[\\/]/.test(importer);
const resolveThree = (id: string, importer?: string) => (id === 'three' ? (fromPsv(importer) ? psvThree : towerThree) : null);

const threeSplit = (): Plugin => ({ name: 'mirante-three-split', enforce: 'pre', resolveId: (id, importer) => resolveThree(id, importer) });

export default defineConfig({
  plugins: [threeSplit()],
  optimizeDeps: {
    // O pré-bundle do dev não passa pelos plugins do Vite: mesmo resolvedor aqui.
    rolldownOptions: { plugins: [{ name: 'mirante-three-split-deps', resolveId: (id: string, importer?: string) => resolveThree(id, importer) }] },
  },
  // Chunk 3D com a torre (three/webgpu + luzes/sombras/PMREM) ≈ 1,2 MB (330 kB gzip); dentro do orçamento de 6/3 MB até o hero.
  build: { target: 'es2022', chunkSizeWarningLimit: 1300 },
});
