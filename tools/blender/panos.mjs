#!/usr/bin/env node
/**
 * npm run panos -- --tipologia=3q [--no=living,suite] [--andar=11] [--modo=preview|final] [--samples=48] [--res=1536]
 *                  [--planta] [--force] [--blend] [--export-only]
 *
 * Panoramas 360° dos nós do tour, reprodutível:
 *  1. tools/blender/export-apartment.ts (Vite SSR, mesmas fontes do site) → bake/apartamento-<tip>.json
 *  2. Blender headless: tools/blender/build_apartment.py monta o apartamento e renderiza cada nó (Cycles,
 *     equirretangular) → panos-src/<tip>/<no>/dia_<faixa>[_preview].png (+ planta_*.png vista de cima com --planta)
 *
 * Retomada automática: o que já foi renderizado é pulado (cada arquivo é gravado num .tmp e renomeado no fim).
 * Se o lote parar no meio, rode o MESMO comando de novo. --force refaz tudo.
 * Andar padrão: 11 (faixa média). O render final e as outras faixas/hora entram na M-9 e na M-10.
 */
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..', '..');
const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const [k, v] = a.replace(/^--/, '').split('=');
  return [k, v ?? 'true'];
}));
const tip = args.tipologia ?? '3q';
const andar = Number(args.andar ?? 11);
const modo = args.modo ?? 'preview';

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

const json = join(ROOT, 'bake', `apartamento-${tip}.json`);
{
  const { createServer } = await import('vite');
  const server = await createServer({ root: ROOT, logLevel: 'error', server: { middlewareMode: true, hmr: false }, appType: 'custom' });
  try {
    const { exportApartment } = await server.ssrLoadModule('/tools/blender/export-apartment.ts');
    const data = exportApartment(tip, andar);
    await mkdir(join(ROOT, 'bake'), { recursive: true });
    await writeFile(json, JSON.stringify(data));
    console.log(`[panos] ${tip} · andar ${andar} (faixa ${data.faixa}) · ${data.nos.length} nós · ${data.pecas.length} peças · provisórias: ${data.provisorias.join(', ') || 'nenhuma'}`);
  } finally {
    await server.close();
  }
}
if (args['export-only']) process.exit(0);

const blender = findBlender();
if (!blender) throw new Error('Blender não encontrado (BLENDER_BIN, PATH ou Program Files/Blender Foundation).');
const py = ['-b', '--factory-startup', '-noaudio', '-P', join(ROOT, 'tools', 'blender', 'build_apartment.py'), '--',
  `--in=${json}`, `--out=${join(ROOT, 'panos-src', tip)}`, `--modo=${modo}`];
if (args.no) py.push(`--nos=${args.no}`);
for (const k of ['samples', 'res']) if (args[k]) py.push(`--${k}=${args[k]}`);
if (args.planta) py.push('--planta');
if (args.force) py.push('--force');
if (args.blend) py.push(`--blend=${join(ROOT, 'bake', `apartamento-${tip}.blend`)}`);
const t0 = Date.now();
await run(blender, py);
console.log(`[panos] pronto em ${Math.round((Date.now() - t0) / 1000)} s → panos-src/${tip}/`);
