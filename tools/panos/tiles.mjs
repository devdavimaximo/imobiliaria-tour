#!/usr/bin/env node
/**
 * npm run tiles -- --set=teste [--only=living,suite] [--force]
 *
 * Equirect (panos-src/<set>/<no>.jpg|png, 2:1) → public/panos/<set>/<no>/:
 *  - preview.jpg  1024×512 borrado, < 60 KB (regra de ouro 5: aparece primeiro)
 *  - thumb.jpg    320×180 (barra de ambientes)
 *  - <nível>/<col>_<row>.jpg  tiles 512 px em 3 níveis: 2048 (4×2), 4096 (8×4), 8192 (16×8)
 *  - tiles.json   níveis e tamanho, lido pelo TourApp (nada hardcoded no componente)
 *
 * Por que equirect em tiles e não cubemap: ver Diário de decisões (M-3).
 * Não refaz um nó cujo tiles.json é mais novo que a fonte (regra 4: panorama é build), a não ser com --force.
 */
import sharp from 'sharp';
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, parse, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..', '..');
const arg = (k, d) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1] ?? d;
const set = arg('set', null);
if (!set || !/^[a-z0-9_-]+$/.test(set)) {
  console.error('uso: npm run tiles -- --set=<conjunto> [--only=no1,no2] [--force]');
  process.exit(1);
}
const only = arg('only', null)?.split(',');
const force = process.argv.includes('--force');
const TILE = 512;
const LEVELS = [2048, 4096, 8192];
const srcDir = join(ROOT, 'panos-src', set);
const outRoot = join(ROOT, 'public', 'panos', set);

const files = (await readdir(srcDir)).filter((f) => /\.(jpe?g|png)$/i.test(f) && (!only || only.includes(parse(f).name)));
if (!files.length) throw new Error(`[tiles] nada em panos-src/${set}/`);

for (const f of files) {
  const no = parse(f).name;
  const src = join(srcDir, f);
  const out = join(outRoot, no);
  const manifest = join(out, 'tiles.json');
  if (!force && existsSync(manifest) && (await stat(manifest)).mtimeMs > (await stat(src)).mtimeMs) {
    console.info(`[tiles] ${set}/${no} em dia`);
    continue;
  }
  const t0 = Date.now();
  const meta = await sharp(src).metadata();
  if (meta.width !== meta.height * 2) throw new Error(`[tiles] ${f}: ${meta.width}×${meta.height} não é 2:1`);
  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });

  const levels = LEVELS.filter((w) => w <= meta.width);
  for (const [i, w] of levels.entries()) {
    const h = w / 2;
    const cols = w / TILE;
    const rows = h / TILE;
    const dir = join(out, String(i));
    await mkdir(dir, { recursive: true });
    const level = await sharp(src).resize(w, h, { kernel: 'lanczos3' }).toBuffer();
    const jobs = [];
    for (let c = 0; c < cols; c++)
      for (let r = 0; r < rows; r++)
        jobs.push(
          sharp(level)
            .extract({ left: c * TILE, top: r * TILE, width: TILE, height: TILE })
            .jpeg({ quality: 82, mozjpeg: true, chromaSubsampling: '4:2:0' })
            .toFile(join(dir, `${c}_${r}.jpg`)),
        );
    await Promise.all(jobs);
  }

  // Preview: o menor JPEG borrado que fique abaixo de 60 KB.
  let q = 70;
  let preview;
  do {
    preview = await sharp(src).resize(1024, 512).blur(1.2).jpeg({ quality: q, mozjpeg: true }).toBuffer();
    q -= 8;
  } while (preview.length > 60_000 && q > 20);
  await writeFile(join(out, 'preview.jpg'), preview);
  // Thumb: faixa central (horizonte), sem os polos distorcidos.
  await sharp(src)
    .extract({ left: Math.round(meta.width * 0.375), top: Math.round(meta.height * 0.36), width: Math.round(meta.width * 0.25), height: Math.round(meta.height * 0.28) })
    .resize(320, 180, { fit: 'cover' })
    .jpeg({ quality: 78, mozjpeg: true })
    .toFile(join(out, 'thumb.jpg'));

  const info = { tile: TILE, width: levels.at(-1), levels: levels.map((w) => ({ width: w, cols: w / TILE, rows: w / 2 / TILE })) };
  await writeFile(manifest, JSON.stringify(info) + '\n');
  console.info(`[tiles] ${set}/${no}: ${levels.length} níveis, preview ${(preview.length / 1024).toFixed(0)} KB · ${((Date.now() - t0) / 1000).toFixed(1)} s`);
}
