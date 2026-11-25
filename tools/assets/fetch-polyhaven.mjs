#!/usr/bin/env node
/**
 * npm run fetch:polyhaven -- <slug> [<slug>…] [--res 2k] [--force]
 *
 * Baixa um asset da API pública do Poly Haven (https://api.polyhaven.com, CC0) para `assets/raw/polyhaven/<slug>/`
 * e grava `source.json` (fonte, autores, licença, link, tamanho real) — o `npm run assets` só processa pastas
 * com `source.json` e licença CC0/CC-BY (regra 12).
 *
 * O que baixa por tipo:
 *  - textura: Diffuse (--res, padrão 2k), nor_gl e arm (AO/Rough/Metal) em 1k — o pipeline usa no máx. 2048 para cor
 *             e 1024 para normal/ORM.
 *  - hdri:    .hdr em --res (padrão 1k) — só iluminação (PMREM), não céu de fundo.
 *  - modelo:  glTF em --res (padrão 1k) + todos os arquivos que ele inclui.
 */
import { mkdir, writeFile, access, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const RAW = join(ROOT, 'assets', 'raw', 'polyhaven');
const API = 'https://api.polyhaven.com';
// A API pede um User-Agent identificável; nome genérico do projeto, sem dados pessoais.
const HEADERS = { 'User-Agent': 'casa-aurora-asset-pipeline' };
const TYPES = ['hdri', 'textura', 'modelo']; // índice = campo `type` da API (0, 1, 2)

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const v = args[i + 1];
  args.splice(i, v && !v.startsWith('--') ? 2 : 1);
  return v && !v.startsWith('--') ? v : true;
};
const resArg = flag('res');
const force = flag('force') === true;
const slugs = args.filter((a) => !a.startsWith('--'));

if (slugs.length === 0) {
  console.error('uso: npm run fetch:polyhaven -- <slug> [<slug>…] [--res 2k] [--force]');
  process.exit(1);
}

async function getJSON(url) {
  const r = await fetch(url, { headers: HEADERS });
  if (!r.ok) throw new Error(`${r.status} ${r.statusText} — ${url}`);
  return r.json();
}

async function exists(p) {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

async function download(url, dest, expectedSize) {
  if (!force && (await exists(dest))) return 0;
  const r = await fetch(url, { headers: HEADERS });
  if (!r.ok) throw new Error(`${r.status} ${r.statusText} — ${url}`);
  const buf = Buffer.from(await r.arrayBuffer());
  if (expectedSize && buf.length !== expectedSize) throw new Error(`tamanho inesperado (${buf.length} ≠ ${expectedSize}) — ${url}`);
  await mkdir(dirname(dest), { recursive: true });
  await writeFile(dest, buf);
  return buf.length;
}

/** Escolhe a resolução pedida ou a maior disponível abaixo dela. */
function pickRes(table, want) {
  const order = ['8k', '4k', '2k', '1k'];
  const keys = Object.keys(table);
  const from = Math.max(0, order.indexOf(want));
  for (const r of order.slice(from)) if (keys.includes(r)) return r;
  return keys.sort()[0];
}

const MB = (n) => `${(n / 1048576).toFixed(2)} MB`;

async function fetchOne(slug) {
  if (!/^[a-z0-9_-]+$/.test(slug)) throw new Error(`slug inválido: ${slug}`);
  const info = await getJSON(`${API}/info/${slug}`);
  const files = await getJSON(`${API}/files/${slug}`);
  const tipo = TYPES[info.type];
  const dir = join(RAW, slug);
  const got = [];
  let bytes = 0;

  if (tipo === 'textura') {
    const maps = { albedo: ['Diffuse', resArg ?? '2k'], normal: ['nor_gl', '1k'], orm: ['arm', '1k'] };
    for (const [role, [key, res]] of Object.entries(maps)) {
      const table = files[key];
      if (!table) throw new Error(`${slug}: mapa "${key}" não existe`);
      const r = pickRes(table, res);
      const f = table[r].jpg ?? table[r].png;
      const ext = f.url.split('.').pop();
      const name = `${role}.${ext}`;
      bytes += await download(f.url, join(dir, name), f.size);
      got.push(name);
    }
  } else if (tipo === 'hdri') {
    const r = pickRes(files.hdri, resArg ?? '1k');
    const f = files.hdri[r].hdr;
    bytes += await download(f.url, join(dir, `${slug}.hdr`), f.size);
    got.push(`${slug}.hdr`);
  } else {
    const r = pickRes(files.gltf, resArg ?? '1k');
    const g = files.gltf[r].gltf;
    bytes += await download(g.url, join(dir, `${slug}.gltf`), g.size);
    got.push(`${slug}.gltf`);
    for (const [rel, inc] of Object.entries(g.include ?? {})) {
      bytes += await download(inc.url, join(dir, rel), inc.size);
      got.push(rel);
    }
  }

  // Campos de curadoria escritos à mão (uso, simplificar, escala, tamanhos…) sobrevivem a um novo download.
  const prev = await readFile(join(dir, 'source.json'), 'utf8').then(JSON.parse, () => ({}));
  const source = {
    ...prev,
    fonte: 'Poly Haven',
    tipo,
    slug,
    nome: info.name,
    autores: Object.keys(info.authors ?? {}),
    licenca: 'CC0', // tudo no Poly Haven é CC0 (https://polyhaven.com/license)
    link: `https://polyhaven.com/a/${slug}`,
    // Tamanho real em metros (texturas): o pipeline e os materiais usam para a escala do ladrilho.
    ...(info.dimensions ? { dimensoesM: info.dimensions.map((mm) => Math.round(mm) / 1000) } : {}),
    arquivos: got,
    baixadoEm: new Date().toISOString().slice(0, 10),
  };
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'source.json'), JSON.stringify(source, null, 2) + '\n');
  console.log(`✔ ${slug} (${tipo}) → assets/raw/polyhaven/${slug}/ · ${got.length} arquivos · ${bytes ? MB(bytes) + ' baixados' : 'já existia'}`);
}

let failed = 0;
for (const slug of slugs) {
  try {
    await fetchOne(slug);
  } catch (err) {
    failed++;
    console.error(`✖ ${slug}: ${err instanceof Error ? err.message : err}`);
  }
}
process.exit(failed ? 1 : 0);
