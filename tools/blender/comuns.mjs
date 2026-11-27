#!/usr/bin/env node
/**
 * npm run panos -- --tipologia=comum [--all] [--pavimento=terreo|rooftop] [--hora=dia|noite] [--no=hall,salao]
 *                  [--modo=preview|final] [--samples=N] [--res=N] [--planta] [--force] [--blend] [--export-only] [--retry=3]
 *
 * Panoramas das áreas comuns (M-11), chamado pelo panos.mjs quando a tipologia é "comum":
 *  1. tools/blender/export-comuns.ts (Vite SSR; src/data/comuns.json + torre.json) → bake/comuns-<pavimento>.json
 *  2. Blender headless: tools/blender/build_comuns.py → panos-src/comum/<no>/<hora>_unica[_preview].png
 * `--all` = o conjunto do condomínio (PLAN §7.3): rooftop de dia (fim de tarde, F8) primeiro, depois hall, academia e
 * salão, por último o rooftop à noite. Retomada: o que existe é pulado; se o Blender cair, a etapa é tentada de novo.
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
const modo = args.modo ?? 'preview';
const retry = Number(args.retry ?? 3);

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

const etapas = args.all
  ? [{ pav: 'rooftop', hora: 'dia' }, { pav: 'terreo', hora: 'dia' }, { pav: 'rooftop', hora: 'noite' }]
  : (args.pavimento ? args.pavimento.split(',') : ['terreo', 'rooftop']).map((pav) => ({ pav, hora: args.hora ?? 'dia' }));
for (const e of etapas) if (!['dia', 'noite'].includes(e.hora)) throw new Error(`--hora=${e.hora}: use dia ou noite`);

const { createServer } = await import('vite');
const server = await createServer({ root: ROOT, logLevel: 'error', server: { middlewareMode: true, hmr: false }, appType: 'custom' });
const jsons = new Map();
try {
  const { exportComuns } = await server.ssrLoadModule('/tools/blender/export-comuns.ts');
  await mkdir(join(ROOT, 'bake'), { recursive: true });
  for (const { pav } of etapas) {
    if (jsons.has(pav)) continue;
    const data = exportComuns(pav);
    const json = join(ROOT, 'bake', `comuns-${pav}.json`);
    await writeFile(json, JSON.stringify(data));
    jsons.set(pav, json);
    console.log(`[comuns] ${pav} · ${data.nos.map((n) => n.id).join(', ')} · ${data.caixas.length} caixas · ${data.pecas.length} peças · provisórias: ${data.provisorias.join(', ') || 'nenhuma'}`);
  }
} finally {
  await server.close();
}
if (args['export-only']) process.exit(0);

const blender = findBlender();
if (!blender) throw new Error('Blender não encontrado (BLENDER_BIN, PATH ou Program Files/Blender Foundation).');
const t0 = Date.now();
for (const [i, e] of etapas.entries()) {
  const py = ['-b', '--factory-startup', '-noaudio', '--python-exit-code', '1', '-P', join(ROOT, 'tools', 'blender', 'build_comuns.py'), '--',
    `--in=${jsons.get(e.pav)}`, `--out=${join(ROOT, 'panos-src', 'comum')}`, `--modo=${modo}`, `--hora=${e.hora}`];
  if (args.no) py.push(`--nos=${args.no}`);
  for (const k of ['samples', 'res']) if (args[k]) py.push(`--${k}=${args[k]}`);
  if (args.planta) py.push('--planta');
  if (args.force) py.push('--force');
  if (args.blend) py.push(`--blend=${join(ROOT, 'bake', `comuns-${e.pav}.blend`)}`);
  console.log(`[comuns] etapa ${i + 1}/${etapas.length}: ${e.pav} ${e.hora}${args.no ? ` · ${args.no}` : ''}`);
  for (let tent = 1; ; tent++) {
    try {
      await run(blender, py);
      break;
    } catch (err) {
      if (tent > retry) throw err;
      console.warn(`[comuns] ${err.message}; tentando de novo (${tent}/${retry}), o que já saiu fica`);
      const f = py.indexOf('--force');
      if (f >= 0) py.splice(f, 1);
    }
  }
}
console.log(`[comuns] pronto em ${Math.round((Date.now() - t0) / 1000)} s → panos-src/comum/`);
