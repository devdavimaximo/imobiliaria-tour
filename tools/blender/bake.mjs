/**
 * npm run bake [-- --samples=256] [--export-only] [--pack-only]
 *
 * Luz assada da torre e do chão do hero, reprodutível:
 *  1. tools/export-tower.ts (Vite SSR, as mesmas listas de caixas do site) → bake/scene.json
 *  2. Blender headless: tools/blender/bake_tower.py → bake/light_*.png, depth_*.png, ground.png
 *  3. sharp: atlas → public/textures/torre/{luz,luz_low}.webp, prof.png, {chao,chao_low}.webp + src/data/bake.json
 * Blender: variável BLENDER_BIN, PATH, ou a versão mais nova em "Program Files/Blender Foundation".
 * Só refazer quando a torre, o entorno ou a luz mudarem (o hash em bake.json confere isso no site).
 */
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import sharp from 'sharp';

sharp.cache(false);
const ROOT = resolve(import.meta.dirname, '..', '..');
const BAKE = join(ROOT, 'bake');
const OUT = join(ROOT, 'public', 'textures', 'torre');
const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const [k, v] = a.replace(/^--/, '').split('=');
  return [k, v ?? 'true'];
}));
const samples = Number(args.samples ?? 256);

const run = (cmd, argv) => new Promise((res, rej) => {
  const p = spawn(cmd, argv, { stdio: 'inherit' });
  p.on('error', rej);
  p.on('exit', (c) => (c === 0 ? res() : rej(new Error(`${cmd} saiu com código ${c}`))));
});

function findBlender() {
  const exe = process.platform === 'win32' ? 'blender.exe' : 'blender';
  const base = process.env.ProgramFiles && join(process.env.ProgramFiles, 'Blender Foundation');
  const versions = base && existsSync(base) ? readdirSync(base).sort((a, b) => b.localeCompare(a, undefined, { numeric: true })).map((d) => join(base, d)) : [];
  const path = (process.env.PATH ?? '').split(process.platform === 'win32' ? ';' : ':');
  return [process.env.BLENDER_BIN, ...path.map((d) => join(d, exe)), ...versions.map((d) => join(d, exe)), '/Applications/Blender.app/Contents/MacOS/Blender'].find((p) => p && existsSync(p));
}

async function exportScene() {
  const { createServer } = await import('vite');
  const server = await createServer({ root: ROOT, logLevel: 'error', server: { middlewareMode: true, hmr: false }, appType: 'custom' });
  try {
    const { exportTower } = await server.ssrLoadModule('/tools/blender/export-tower.ts');
    const scene = exportTower();
    await mkdir(BAKE, { recursive: true });
    await writeFile(join(BAKE, 'scene.json'), JSON.stringify(scene));
    console.log(`✔ cena ${scene.hash}: ${scene.tower.length} caixas na torre, ${scene.entorno.length} no entorno, atlas ${scene.layout.width}×${scene.layout.height}`);
    return scene;
  } finally {
    await server.close();
  }
}

async function pack(scene) {
  const { width, height, views } = scene.layout;
  await mkdir(OUT, { recursive: true });
  const atlas = async (prefix, channels) => sharp({ create: { width, height, channels: 3, background: channels === 1 ? { r: 0, g: 0, b: 0 } : { r: 40, g: 36, b: 34 } } })
    .composite(await Promise.all(views.map(async (v) => ({ input: await sharp(join(BAKE, `${prefix}_${v.id}.png`)).removeAlpha().png().toBuffer(), left: v.x, top: v.y }))));
  const luz = await (await atlas('light', 3)).png().toBuffer();
  const files = {};
  const save = async (name, pipeline) => {
    const info = await pipeline.toFile(join(OUT, name));
    files[name] = info.size;
  };
  await save('luz.webp', sharp(luz).webp({ quality: 88, effort: 6 }));
  await save('luz_low.webp', sharp(luz).resize(Math.round(width / 2), Math.round(height / 2), { kernel: 'lanczos3' }).webp({ quality: 85, effort: 6 }));
  // Profundidade: sem perdas e sem reamostrar (o site lê com filtro nearest).
  await save('prof.png', (await atlas('depth', 1)).toColourspace('b-w').png({ compressionLevel: 9, palette: false }));
  const ground = join(BAKE, 'ground.png');
  await save('chao.webp', sharp(ground).removeAlpha().webp({ quality: 86, effort: 6 }));
  await save('chao_low.webp', sharp(ground).removeAlpha().resize(1024, 1024, { kernel: 'lanczos3' }).webp({ quality: 84, effort: 6 }));

  const stats = await sharp(luz).stats();
  const max = Math.max(...stats.channels.slice(0, 3).map((c) => c.max));
  if (max >= 254) console.warn('⚠ atlas de luz saturou em 255: baixe LIGHT.sunStrength ou suba GAIN.');
  const info = existsSync(join(BAKE, 'bake-info.json')) ? JSON.parse(await readFile(join(BAKE, 'bake-info.json'), 'utf8')) : {};
  const meta = { hash: scene.hash, layout: scene.layout, ground: scene.ground, ...info };
  await writeFile(join(ROOT, 'src', 'data', 'bake.json'), JSON.stringify(meta, null, 2) + '\n');
  for (const [k, v] of Object.entries(files)) console.log(`  public/textures/torre/${k}  ${(v / 1024).toFixed(0)} KB`);
  console.log(`✔ src/data/bake.json (cena ${scene.hash}, pico do atlas ${max}/255)`);
}

const scene = await exportScene();
if (args['export-only']) process.exit(0);
if (!args['pack-only']) {
  const blender = findBlender();
  if (!blender) {
    console.error('✖ Blender não encontrado. Instale o Blender (≥ 4.2) ou defina BLENDER_BIN.');
    process.exit(1);
  }
  console.log(`▶ Blender: ${blender}`);
  const t0 = Date.now();
  const extra = args.only ? [`--only=${args.only}`] : [];
  await run(blender, ['-b', '--factory-startup', '-noaudio', '-P', join(ROOT, 'tools', 'blender', 'bake_tower.py'), '--', `--in=${join(BAKE, 'scene.json')}`, `--out=${BAKE}`, `--samples=${samples}`, ...extra]);
  console.log(`✔ bake em ${((Date.now() - t0) / 60000).toFixed(1)} min`);
}
await pack(scene);
