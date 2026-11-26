#!/usr/bin/env node
/**
 * npm run fetch:sketchfab [-- <id> …] [--force]
 *
 * Baixa os modelos listados em `assets/sketchfab.json` para `assets/raw/sketchfab/<id>/` e grava `source.json`
 * (fonte, autor, licença, link + campos de curadoria da lista) — o `npm run assets` processa a partir daí.
 *
 * - Licença primeiro (regra 12): lida da API do próprio modelo a cada download; só CC0 e CC-BY passam.
 * - Download exige token de conta (grátis): variável de ambiente SKETCHFAB_TOKEN (Settings → Password & API).
 *   O token nunca é gravado em arquivo.
 * - Prefere o .glb; se a API só oferecer o glTF em .zip, extrai com o `tar` do sistema (Windows 10+, macOS) ou `unzip`.
 * - Já baixado → pula (use --force para baixar de novo). Sem ids, processa a lista inteira.
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const LIST = join(ROOT, 'assets', 'sketchfab.json');
const RAW = join(ROOT, 'assets', 'raw', 'sketchfab');
const API = 'https://api.sketchfab.com/v3';
const UA = { 'User-Agent': 'mirante-asset-pipeline' };
const LICENSES = { cc0: 'CC0', by: 'CC-BY-4.0' };

const args = process.argv.slice(2);
const force = args.includes('--force');
const ids = args.filter((a) => !a.startsWith('--'));

const token = process.env.SKETCHFAB_TOKEN?.trim();
if (!token) {
  console.error('✖ Defina SKETCHFAB_TOKEN (sketchfab.com → Settings → Password & API) antes de rodar.');
  process.exit(1);
}

const list = JSON.parse(await readFile(LIST, 'utf8')).modelos;
const todo = ids.length ? ids : Object.keys(list);

async function getJSON(url, headers = {}) {
  const r = await fetch(url, { headers: { ...UA, ...headers } });
  if (!r.ok) throw new Error(`${r.status} ${r.statusText} — ${url.replace(/\?.*/, '')}`);
  return r.json();
}

async function download(url, dest) {
  const r = await fetch(url, { headers: UA }); // URL assinada: sem o token
  if (!r.ok) throw new Error(`${r.status} ${r.statusText} no download`);
  const buf = Buffer.from(await r.arrayBuffer());
  await writeFile(dest, buf);
  return buf.length;
}

async function unzip(zip, dir) {
  try {
    await run('tar', ['-xf', zip, '-C', dir]);
  } catch {
    await run('unzip', ['-o', '-q', zip, '-d', dir]);
  }
}

const hasModel = async (dir) => existsSync(dir) && (await readdir(dir)).some((f) => /\.(glb|gltf)$/i.test(f));
const MB = (n) => `${(n / 1048576).toFixed(1)} MB`;

async function fetchOne(id) {
  const item = list[id];
  if (!item) throw new Error('não está em assets/sketchfab.json');
  if (!/^[a-z0-9_-]+$/.test(id) || !/^[0-9a-f]{32}$/.test(item.uid)) throw new Error('id ou uid inválido');
  const dir = join(RAW, id);

  const m = await getJSON(`${API}/models/${item.uid}`);
  const licenca = LICENSES[m.license?.slug];
  if (!licenca) throw new Error(`licença "${m.license?.label ?? '?'}" não permitida (só CC0/CC-BY)`);
  if (!m.isDownloadable) throw new Error('modelo não está liberado para download');

  let bytes = 0;
  if (force || !(await hasModel(dir))) {
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
    const dl = await getJSON(`${API}/models/${item.uid}/download`, { Authorization: `Token ${token}` });
    if (dl.glb?.url) {
      bytes = await download(dl.glb.url, join(dir, `${id}.glb`));
    } else if (dl.gltf?.url) {
      const zip = join(dir, '_gltf.zip');
      bytes = await download(dl.gltf.url, zip);
      await unzip(zip, dir);
      await rm(zip);
      // O zip do Sketchfab traz scene.gltf + scene.bin + textures/ na raiz; o pipeline pega o primeiro .gltf da pasta.
      if (!(await hasModel(dir))) throw new Error('zip sem .gltf na raiz');
    } else {
      throw new Error('API não ofereceu glb nem gltf');
    }
  }

  const { uid, ...curadoria } = item;
  const source = {
    ...curadoria,
    fonte: 'Sketchfab',
    tipo: 'modelo',
    id,
    uid,
    nome: m.name,
    autores: [m.user?.displayName || m.user?.username].filter(Boolean),
    usuario: m.user?.username,
    licenca,
    link: m.viewerUrl ?? `https://sketchfab.com/3d-models/${uid}`,
    triangulosOriginal: m.faceCount,
    baixadoEm: new Date().toISOString().slice(0, 10),
  };
  await writeFile(join(dir, 'source.json'), JSON.stringify(source, null, 2) + '\n');
  console.log(`✔ ${id} — "${m.name}" de ${source.autores[0]} (${licenca}) · ${bytes ? MB(bytes) + ' baixados' : 'já existia'}`);
}

let failed = 0;
for (const id of todo) {
  try {
    await fetchOne(id);
  } catch (err) {
    failed++;
    console.error(`✖ ${id}: ${err instanceof Error ? err.message : err}`);
  }
}
process.exit(failed ? 1 : 0);
