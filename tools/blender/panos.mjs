#!/usr/bin/env node
/**
 * npm run panos -- --tipologia=3q [--all] [--faixa=baixa,media,alta] [--no=living,suite] [--andar=11]
 *                  [--modo=preview|final] [--hora=dia|noite] [--samples=N] [--res=N] [--vista=cidade|hdri] [--tag=x]
 *                  [--planta] [--force] [--blend] [--export-only] [--retry=3]
 *
 * Panoramas 360° dos nós do tour, reprodutível:
 *  1. tools/blender/export-apartment.ts (Vite SSR, mesmas fontes do site) → bake/apartamento-<tip>-<andar>.json
 *  2. Blender headless: tools/blender/build_apartment.py monta o apartamento + a cidade (tools/blender/cidade.py) e
 *     renderiza cada nó (Cycles, equirretangular) → panos-src/<tip>/<no>/<hora>_<faixa>[_preview].png
 *     --hora=noite: hora azul + luzes do decorado (M-10); com --all, só os nós com `noite` em tipologias.json.
 *
 * Faixas de vista: o andar renderizado de cada faixa é `andarTour` em empreendimento.json (5 / 11 / 17); só os nós com
 * `vistaPorFaixa` em tipologias.json (living e sacada) saem nas três, os demais só na média.
 * `--all` = o conjunto de dia da tipologia (PLAN §7.3), com os nós dos frames-capa primeiro (sacada alta = F4, sacada
 * baixa = F5, living média = F3), para dar para conferir antes de o lote terminar.
 *
 * Retomada automática: o que já foi renderizado é pulado (cada arquivo é gravado num .tmp e renomeado no fim); se o
 * Blender cair, a mesma etapa é tentada de novo (--retry, padrão 3). Se o lote parar, rode o MESMO comando de novo.
 * --force refaz tudo.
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
// Áreas comuns (M-11): outro export e outro script do Blender, mesmas flags (ver tools/blender/comuns.mjs).
if (tip === 'comum') {
  await import('./comuns.mjs');
  process.exit(0);
}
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

const { createServer } = await import('vite');
const server = await createServer({ root: ROOT, logLevel: 'error', server: { middlewareMode: true, hmr: false }, appType: 'custom' });
let exportApartment, faixas, nosTip;
try {
  ({ exportApartment } = await server.ssrLoadModule('/tools/blender/export-apartment.ts'));
  const emp = (await server.ssrLoadModule('/src/data/empreendimento.json')).default;
  const tps = (await server.ssrLoadModule('/src/data/tipologias.json')).default;
  faixas = emp.faixasDeVista;
  nosTip = tps.tipologias.find((t) => t.id === tip)?.planta.nos ?? [];
} catch (e) {
  await server.close();
  throw e;
}

// Etapas: [{ andar, faixa, nos }]. Uma etapa = um Blender (a cena é montada uma vez por andar).
const faixaDe = (andar) => faixas.find((f) => andar >= f.andares[0] && andar <= f.andares[1]);
const porId = (id) => faixas.find((f) => f.id === id) ?? (() => { throw new Error(`faixa ${id} não existe`); })();
const media = porId('media');
const hora = args.hora ?? 'dia';
if (!['dia', 'noite'].includes(hora)) throw new Error(`--hora=${hora}: use dia ou noite`);
/** Nós dos frames-capa de cada conjunto, renderizados primeiro (PLAN §6): F3–F5 (3Q dia), F6 (3Q noite), F7 (2Q). */
const CAPA = { '3q:dia': [['alta', 'sacada'], ['baixa', 'sacada'], ['media', 'living']], '3q:noite': [['media', 'living']], '2q:dia': [['media', 'suite']] };
let etapas;
if (args.all) {
  // À noite só os nós marcados com `noite` em tipologias.json (PLAN §7.3: living e sacada do 3Q).
  const nosHora = hora === 'noite' ? nosTip.filter((n) => n.noite) : nosTip;
  const variam = nosHora.filter((n) => n.vistaPorFaixa).map((n) => n.id);
  const resto = nosHora.filter((n) => !n.vistaPorFaixa).map((n) => n.id);
  const capa = (CAPA[`${tip}:${hora}`] ?? []).filter(([f, no]) => (f === 'media' ? [...variam, ...resto] : variam).includes(no));
  etapas = capa.map(([f, no]) => ({ andar: porId(f).andarTour, faixa: f, nos: [no] }));
  const feito = new Set(capa.map(([f, no]) => `${f}:${no}`));
  etapas.push({ andar: media.andarTour, faixa: 'media', nos: [...variam, ...resto].filter((no) => !feito.has(`media:${no}`)) });
  for (const f of ['alta', 'baixa']) etapas.push({ andar: porId(f).andarTour, faixa: f, nos: variam.filter((no) => !feito.has(`${f}:${no}`)) });
  etapas = etapas.filter((e) => e.nos.length);
} else if (args.faixa) {
  etapas = args.faixa.split(',').map((f) => ({ andar: porId(f).andarTour, faixa: f, nos: args.no ? args.no.split(',') : null }));
} else {
  const andar = Number(args.andar ?? media.andarTour);
  etapas = [{ andar, faixa: faixaDe(andar)?.id, nos: args.no ? args.no.split(',') : null }];
}

const jsons = new Map();
try {
  await mkdir(join(ROOT, 'bake'), { recursive: true });
  for (const e of etapas) {
    if (jsons.has(e.andar)) continue;
    const data = exportApartment(tip, e.andar);
    const json = join(ROOT, 'bake', `apartamento-${tip}-${e.andar}.json`);
    await writeFile(json, JSON.stringify(data));
    jsons.set(e.andar, json);
    console.log(`[panos] ${tip} · andar ${e.andar} (faixa ${data.faixa}) · ${data.nos.length} nós · ${data.pecas.length} peças · provisórias: ${data.provisorias.join(', ') || 'nenhuma'}`);
  }
} finally {
  await server.close();
}
if (args['export-only']) process.exit(0);

const blender = findBlender();
if (!blender) throw new Error('Blender não encontrado (BLENDER_BIN, PATH ou Program Files/Blender Foundation).');
const t0 = Date.now();
for (const [i, e] of etapas.entries()) {
  const py = ['-b', '--factory-startup', '-noaudio', '--python-exit-code', '1', '-P', join(ROOT, 'tools', 'blender', 'build_apartment.py'), '--',
    `--in=${jsons.get(e.andar)}`, `--out=${join(ROOT, 'panos-src', tip)}`, `--modo=${modo}`, `--hora=${hora}`];
  if (e.nos) py.push(`--nos=${e.nos.join(',')}`);
  for (const k of ['samples', 'res', 'vista', 'tag']) if (args[k]) py.push(`--${k}=${args[k]}`);
  if (args.planta) py.push('--planta');
  if (args.force) py.push('--force');
  if (args.blend) py.push(`--blend=${join(ROOT, 'bake', `apartamento-${tip}-${e.andar}.blend`)}`);
  console.log(`[panos] etapa ${i + 1}/${etapas.length}: ${tip} ${hora} · andar ${e.andar} (${e.faixa}) · ${e.nos?.join(', ') ?? 'todos os nós'}`);
  for (let tent = 1; ; tent++) {
    try {
      await run(blender, py);
      break;
    } catch (err) {
      if (tent > retry) throw err;
      console.warn(`[panos] ${err.message}; tentando de novo (${tent}/${retry}), o que já saiu fica`);
      const f = py.indexOf('--force');
      if (f >= 0) py.splice(f, 1); // na nova tentativa, só o que falta
    }
  }
}
console.log(`[panos] pronto em ${Math.round((Date.now() - t0) / 1000)} s → panos-src/${tip}/`);
