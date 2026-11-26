#!/usr/bin/env node
/**
 * npm run assets [-- --only <id>] [--force]
 *
 * Processa `assets/raw/**` (cada pasta com `source.json`) para `public/`, em duas versões: alto (tiers alto/médio)
 * e baixo (tier baixo, campo `urlLow` do Assets).
 *
 *  - textura → public/textures/<id>/{albedo,normal,orm}[_low].ktx2
 *              cor 2048/1024 (ETC1S, sRGB) · normal 1024/512 (ETC1S q255, linear) · ORM 1024/512 (ETC1S, linear)
 *              tamanhos por asset: `tamanhos: { albedo: [alto, baixo], normal: [...], orm: [...] }` no source.json
 *  - hdri    → public/hdri/<id>.hdr (original 1k) + <id>_low.hdr (512×256, reamostrado aqui)
 *  - modelo  → public/models/<id>[_low].glb: dedup/prune/weld → simplificação (meshoptimizer;
 *              `simplificar: { alto, baixo, erro }` no source.json, padrão 1 / 0,5 / 0,01; `texturaMax: [alto, baixo]`,
 *              padrão 2048 / 1024; `removerNos: [nome…]` descarta nós; `juntar: true` mescla malhas por material)
 *              → `rotacaoY` (graus, alinha modelo girado na planta) → pivô no chão,
 *              centralizado, escala em metros (`escala` no source.json) → texturas KTX2 → Meshopt.
 *              Primitivas que não são triângulos (arestas exportadas como linhas) são descartadas.
 *
 *  - destino "blender" (source.json): fonte do render dos panoramas (build_apartment.py / render_panos.py), não vai
 *              para public/; só entra no manifest e nos créditos, com o caminho do bruto. Não precisa do ktx.
 *
 * Licença primeiro (regra 12): pasta sem `source.json`, ou com licença diferente de CC0/CC-BY, é recusada.
 * Ao fim, atualiza `assets/manifest.json` (mescla: entradas cujo bruto não está nesta máquina são mantidas, já que
 * `assets/raw/` não vai para o git) e regera a tabela de `assets/CREDITS.md`.
 *
 * Requer o `ktx` (KTX-Software ≥ 4.3): PATH, variável KTX_BIN ou a pasta padrão de instalação.
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import sharp from 'sharp';

const run = promisify(execFile);
// Sem cache de arquivos: no Windows o sharp segura o handle e a próxima escrita no mesmo caminho falha.
sharp.cache(false);
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const RAW = join(ROOT, 'assets', 'raw');
const PUBLIC = join(ROOT, 'public');
const MANIFEST = join(ROOT, 'assets', 'manifest.json');
const CREDITS = join(ROOT, 'assets', 'CREDITS.md');
const LICENSES = /^(CC0|CC-BY(-[\d.]+)?)$/;

const args = process.argv.slice(2);
const force = args.includes('--force');
const onlyIdx = args.indexOf('--only');
const only = onlyIdx >= 0 ? args[onlyIdx + 1] : undefined;

// ------------------------------------------------------------------ ktx

function findKtx() {
  const exe = process.platform === 'win32' ? 'ktx.exe' : 'ktx';
  const candidates = [
    process.env.KTX_BIN,
    ...(process.env.PATH ?? '').split(process.platform === 'win32' ? ';' : ':').map((p) => join(p, exe)),
    process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'KTX-Software', 'bin', exe),
    process.env.ProgramFiles && join(process.env.ProgramFiles, 'KTX-Software', 'bin', exe),
    '/usr/local/bin/ktx',
    '/opt/homebrew/bin/ktx',
  ].filter(Boolean);
  return candidates.find((p) => existsSync(p));
}

const KTX = findKtx();
/** O ktx só é exigido quando há textura/modelo para o site (assets de destino "blender" não passam por ele). */
function ktx() {
  if (!KTX) throw new Error('`ktx` (KTX-Software) não encontrado. Instale em https://github.com/KhronosGroup/KTX-Software/releases ou defina KTX_BIN.');
  return KTX;
}

/** Perfis de codificação. `linear` = dados (normal, ORM); senão cor sRGB. */
const ENCODE = {
  color: ['--format', 'R8G8B8_SRGB', '--assign-tf', 'srgb', '--encode', 'basis-lz', '--clevel', '4', '--qlevel', '192'],
  data: ['--format', 'R8G8B8_UNORM', '--assign-tf', 'linear', '--encode', 'basis-lz', '--clevel', '4', '--qlevel', '160'],
  // ETC1S no qlevel máximo: ~3,5× menor que UASTC+RDO+zstd; em concreto/pedra/madeira a diferença não aparece.
  normal: ['--format', 'R8G8B8_UNORM', '--assign-tf', 'linear', '--encode', 'basis-lz', '--clevel', '4', '--qlevel', '255'],
};

/** Imagem (qualquer formato que o sharp leia) → KTX2 com mipmaps, no tamanho pedido (quadrado ou proporcional). */
async function toKtx2(input, out, size, profile, tmp) {
  const png = join(tmp, `${basename(out, '.ktx2')}-${size}.png`);
  const img = sharp(input).removeAlpha();
  const meta = await img.metadata();
  const scale = Math.min(1, size / Math.max(meta.width ?? size, meta.height ?? size));
  // Potência de 2 em cada eixo (mipmaps limpos, exigência de alguns drivers mobile para compressão).
  const pot = (n) => 2 ** Math.round(Math.log2(Math.max(4, n)));
  await img.resize(pot((meta.width ?? size) * scale), pot((meta.height ?? size) * scale), { fit: 'fill', kernel: 'lanczos3' }).png().toFile(png);
  await mkdir(dirname(out), { recursive: true });
  await run(ktx(), ['create', ...ENCODE[profile], '--generate-mipmap', png, out]);
  return (await stat(out)).size;
}

// ------------------------------------------------------------------ HDR (RGBE)

async function readHDR(file) {
  const buf = await readFile(file);
  let pos = 0;
  const line = () => {
    const s = pos;
    while (buf[pos] !== 0x0a) pos++;
    return buf.toString('latin1', s, pos++);
  };
  const header = [];
  for (let l = line(); l !== ''; l = line()) header.push(l);
  const m = /-Y (\d+) \+X (\d+)/.exec(line());
  if (!m) throw new Error(`${file}: resolução HDR não suportada`);
  const h = Number(m[1]);
  const w = Number(m[2]);
  const rgbe = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    if (buf[pos] !== 2 || buf[pos + 1] !== 2) throw new Error(`${file}: só HDR com RLE novo`);
    pos += 4;
    for (let c = 0; c < 4; c++) {
      for (let x = 0; x < w; ) {
        let n = buf[pos++];
        if (n > 128) {
          n -= 128;
          const v = buf[pos++];
          while (n--) rgbe[(y * w + x++) * 4 + c] = v;
        } else {
          while (n--) rgbe[(y * w + x++) * 4 + c] = buf[pos++];
        }
      }
    }
  }
  return { w, h, rgbe, header };
}

/** Reduz um HDR à metade N vezes (média em linear) e grava sem RLE (o HDRLoader do three lê "flat"). */
async function downscaleHDR(src, out, targetW) {
  let { w, h, rgbe, header } = await readHDR(src);
  let f = new Float32Array(w * h * 3);
  for (let i = 0; i < w * h; i++) {
    const e = rgbe[i * 4 + 3];
    const k = e ? 2 ** (e - 136) : 0;
    f[i * 3] = rgbe[i * 4] * k;
    f[i * 3 + 1] = rgbe[i * 4 + 1] * k;
    f[i * 3 + 2] = rgbe[i * 4 + 2] * k;
  }
  while (w > targetW) {
    const nw = w >> 1;
    const nh = h >> 1;
    const g = new Float32Array(nw * nh * 3);
    for (let y = 0; y < nh; y++)
      for (let x = 0; x < nw; x++)
        for (let c = 0; c < 3; c++) {
          const a = (yy, xx) => f[((y * 2 + yy) * w + x * 2 + xx) * 3 + c];
          g[(y * nw + x) * 3 + c] = (a(0, 0) + a(0, 1) + a(1, 0) + a(1, 1)) / 4;
        }
    f = g;
    w = nw;
    h = nh;
  }
  const px = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const r = f[i * 3];
    const gg = f[i * 3 + 1];
    const b = f[i * 3 + 2];
    const mx = Math.max(r, gg, b);
    if (mx < 1e-32) continue;
    const e = Math.ceil(Math.log2(mx) + 1e-9);
    const k = 256 / 2 ** e;
    px[i * 4] = Math.min(255, Math.floor(r * k));
    px[i * 4 + 1] = Math.min(255, Math.floor(gg * k));
    px[i * 4 + 2] = Math.min(255, Math.floor(b * k));
    px[i * 4 + 3] = e + 128;
  }
  const head = header.filter((l) => !l.startsWith('EXPOSURE')).join('\n') + `\n\n-Y ${h} +X ${w}\n`;
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, Buffer.concat([Buffer.from(head, 'latin1'), Buffer.from(px)]));
  return (await stat(out)).size;
}

// ------------------------------------------------------------------ céu (V2-7)

/** Céus processados nesta execução → mesclados em src/data/skies.json. */
const skies = {};
const SKIES_JSON = join(ROOT, 'src', 'data', 'skies.json');

function rgbeToFloat(rgbe, n) {
  const f = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const e = rgbe[i * 4 + 3];
    const k = e ? 2 ** (e - 136) : 0;
    f[i * 3] = rgbe[i * 4] * k;
    f[i * 3 + 1] = rgbe[i * 4 + 1] * k;
    f[i * 3 + 2] = rgbe[i * 4 + 2] * k;
  }
  return f;
}

const lum = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const toSrgb = (x) => (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);

/**
 * HDR 4k "puresky" → (1) HDR 512/256 para a luz ambiente (PMREM; o 1k não ganha nada depois do borrão e pesa 2×),
 * (2) webp do hemisfério de cima (+ 4 % abaixo do horizonte) em 4096/2048 para o fundo, codificado como
 * sRGB(linear × escala) com o sol e o topo das nuvens estourando em 1. O shader desfaz: linear = sRGB⁻¹(px) / escala,
 * então fundo, reflexo e luz ambiente ficam na MESMA grandeza radiométrica do HDR (sem tone mapping duplo).
 * Metadados: escala, sol (pixel mais brilhante, no referencial do `equirectUV` do three), cor média do horizonte e do
 * zênite e luminância média (normaliza a luz ambiente entre horas).
 */
async function processSky(src, { oHi, oLo, sHi, sLo }) {
  const { w, h, rgbe } = await readHDR(src);
  const f = rgbeToFloat(rgbe, w * h);
  // Sol: pixel mais brilhante do hemisfério de cima.
  let best = -1;
  let bi = 0;
  for (let y = 0; y < h / 2; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const L = lum(f[i * 3], f[i * 3 + 1], f[i * 3 + 2]);
      if (L > best) (best = L), (bi = i);
    }
  const sx = bi % w;
  const sy = Math.floor(bi / w);
  const sunAzDeg = ((sx + 0.5) / w - 0.5) * 360;
  const sunElDeg = 90 - ((sy + 0.5) / h) * 180;
  // Médias por faixa de elevação (ponderadas por cos(el), área real da esfera).
  const band = (el0, el1) => {
    const acc = [0, 0, 0];
    let wsum = 0;
    for (let y = 0; y < h; y++) {
      const el = 90 - ((y + 0.5) / h) * 180;
      if (el < el0 || el > el1) continue;
      const c = Math.cos((el * Math.PI) / 180);
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 3;
        // Corta o sol (não é "cor do céu").
        if (lum(f[i], f[i + 1], f[i + 2]) > best * 0.05 && best > 50) continue;
        acc[0] += f[i] * c;
        acc[1] += f[i + 1] * c;
        acc[2] += f[i + 2] * c;
        wsum += c;
      }
    }
    return acc.map((v) => v / wsum);
  };
  const horizon = band(0, 6);
  const zenith = band(45, 90);
  const whole = band(-90, 90);
  // Escala: o percentil 99,5 da luminância do céu (sem o sol) vira 0,92.
  const half = Math.floor(h / 2);
  const Ls = [];
  for (let i = 0; i < w * half; i += 7) Ls.push(lum(f[i * 3], f[i * 3 + 1], f[i * 3 + 2]));
  Ls.sort((a, b) => a - b);
  const scale = 0.92 / Ls[Math.floor(Ls.length * 0.995)];
  // Webp: recorte até 4 % abaixo do horizonte.
  const rows = Math.round(h * 0.54);
  const writeSky = async (out, targetW) => {
    const px = Buffer.alloc(w * rows * 3);
    for (let i = 0; i < w * rows; i++)
      for (let c = 0; c < 3; c++) px[i * 3 + c] = Math.round(Math.min(1, toSrgb(Math.max(0, f[i * 3 + c] * scale))) * 255);
    await mkdir(dirname(out), { recursive: true });
    await sharp(px, { raw: { width: w, height: rows, channels: 3 } })
      .resize(targetW, Math.round((rows * targetW) / w), { kernel: 'lanczos3' })
      .webp({ quality: 88, smartSubsample: true })
      .toFile(out);
  };
  await writeSky(sHi, Math.min(4096, w));
  await writeSky(sLo, Math.min(2048, w));
  await downscaleHDR(src, oHi, 512);
  await downscaleHDR(src, oLo, 256);
  const r4 = (a) => a.map((v) => Number(v.toPrecision(4)));
  return {
    scale: Number(scale.toPrecision(5)),
    /** Fração da altura da equirect que o webp cobre (do zênite para baixo). */
    rows: rows / h,
    sunAzDeg: Number(sunAzDeg.toFixed(2)),
    sunElDeg: Number(sunElDeg.toFixed(2)),
    horizon: r4(horizon),
    zenith: r4(zenith),
    meanLum: Number(lum(...whole).toPrecision(4)),
  };
}

// ------------------------------------------------------------------ modelos (glTF)

let gltf = null;
async function gltfKit() {
  if (gltf) return gltf;
  const [core, ext, fn, mo] = await Promise.all([
    import('@gltf-transform/core'),
    import('@gltf-transform/extensions'),
    import('@gltf-transform/functions'),
    import('meshoptimizer'),
  ]);
  await Promise.all([mo.MeshoptEncoder.ready, mo.MeshoptDecoder.ready, mo.MeshoptSimplifier.ready]);
  const io = new core.NodeIO()
    .registerExtensions(ext.ALL_EXTENSIONS)
    .registerDependencies({ 'meshopt.encoder': mo.MeshoptEncoder, 'meshopt.decoder': mo.MeshoptDecoder });
  gltf = { core, ext, fn, mo, io };
  return gltf;
}

function countTriangles(doc) {
  let t = 0;
  for (const mesh of doc.getRoot().listMeshes())
    for (const p of mesh.listPrimitives()) {
      if (p.getMode() !== 4) continue;
      const idx = p.getIndices();
      t += (idx ? idx.getCount() : p.getAttribute('POSITION').getCount()) / 3;
    }
  return Math.round(t);
}

const SRGB_SLOTS = /baseColor|emissive|sheenColor|specularColor|diffuse/i;

async function processModel(input, out, { ratio, error, maxTex, escala, rotacaoY, juntar, removerNos }, tmp) {
  const { ext, fn, mo, io } = await gltfKit();
  const doc = await io.read(input);
  // Só triângulos: exportadores como o SketchUp mandam as arestas como linhas (mode 1), que viram draw call extra.
  for (const mesh of doc.getRoot().listMeshes())
    for (const p of mesh.listPrimitives()) if (p.getMode() < 4) p.dispose();
  // `removerNos`: nomes de nós do arquivo original que não entram (ex.: mesa de um conjunto que não vai ser usada).
  if (removerNos?.length) {
    const nomes = new Set(removerNos);
    for (const node of doc.getRoot().listNodes()) if (nomes.has(node.getName())) node.dispose();
  }
  const steps = [fn.dedup(), fn.prune(), fn.weld()];
  // `juntar`: achata a hierarquia e mescla as malhas que dividem material (1 draw call por material).
  // Para modelos que chegam picados em dezenas de nós (pedrinhas, folhas soltas…).
  if (juntar) steps.push(fn.flatten(), fn.join({ keepMeshes: false, keepNamed: false }));
  if (ratio < 1) steps.push(fn.simplify({ simplifier: mo.MeshoptSimplifier, ratio, error }));
  await doc.transform(...steps);

  // `rotacaoY` (graus) alinha aos eixos um modelo que veio girado na planta; depois: pivô no chão, centro em XZ, metros.
  const scene = doc.getRoot().getDefaultScene() ?? doc.getRoot().listScenes()[0];
  const wrap = (name) => {
    const node = doc.createNode(name);
    for (const child of scene.listChildren()) {
      scene.removeChild(child);
      node.addChild(child);
    }
    scene.addChild(node);
    return node;
  };
  if (rotacaoY) {
    const r = (rotacaoY * Math.PI) / 360;
    wrap('rotacao').setRotation([0, Math.sin(r), 0, Math.cos(r)]);
  }
  const { min, max } = fn.getBounds(scene);
  const s = escala ?? 1;
  wrap('raiz').setScale([s, s, s]).setTranslation([(-(min[0] + max[0]) / 2) * s, -min[1] * s, (-(min[2] + max[2]) / 2) * s]);

  // Texturas → KTX2 (cor sRGB, resto linear; normal em UASTC).
  const textures = doc.getRoot().listTextures();
  if (textures.length) {
    doc.createExtension(ext.KHRTextureBasisu).setRequired(true);
    for (const [i, tex] of textures.entries()) {
      const slots = fn.listTextureSlots(tex);
      const profile = slots.some((n) => SRGB_SLOTS.test(n)) ? 'color' : slots.some((n) => /normal/i.test(n)) ? 'normal' : 'data';
      const tag = `${basename(out, '.glb')}-tex${i}`;
      const src = join(tmp, tag);
      await writeFile(src, tex.getImage());
      const ktx = join(tmp, `${tag}.ktx2`);
      await toKtx2(src, ktx, profile === 'color' ? maxTex : maxTex / 2, profile, tmp);
      tex.setImage(new Uint8Array(await readFile(ktx))).setMimeType('image/ktx2');
      if (tex.getURI()) tex.setURI(tex.getURI().replace(/\.[^.]+$/, '.ktx2'));
    }
  }

  await doc.transform(fn.prune(), fn.reorder({ encoder: mo.MeshoptEncoder }), fn.quantize());
  doc.createExtension(ext.EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: ext.EXTMeshoptCompression.EncoderMethod.QUANTIZE });
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, await io.writeBinary(doc));
  return { bytes: (await stat(out)).size, triangulos: countTriangles(doc) };
}

// ------------------------------------------------------------------ fontes

async function findSources(dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const d = join(dir, e.name);
    if (existsSync(join(d, 'source.json'))) out.push(d);
    else out.push(...(await findSources(d)));
  }
  return out;
}

async function newestMtime(dir) {
  let t = 0;
  for (const e of await readdir(dir, { withFileTypes: true, recursive: true })) {
    if (e.isFile()) t = Math.max(t, (await stat(join(e.parentPath ?? e.path, e.name))).mtimeMs);
  }
  return t;
}

async function dirBytes(dir) {
  let n = 0;
  for (const e of await readdir(dir, { withFileTypes: true, recursive: true })) if (e.isFile()) n += (await stat(join(e.parentPath ?? e.path, e.name))).size;
  return n;
}

async function upToDate(outputs, srcTime) {
  if (force) return false;
  for (const o of outputs) {
    if (!existsSync(o)) return false;
    if ((await stat(o)).mtimeMs < srcTime) return false;
  }
  return true;
}

const rel = (p) => relative(PUBLIC, p).replaceAll('\\', '/');
const KB = (n) => `${Math.round(n / 1024)} KB`;

async function processSource(dir, tmp) {
  const src = JSON.parse(await readFile(join(dir, 'source.json'), 'utf8'));
  const id = src.id ?? src.slug ?? basename(dir);
  if (!/^[a-z0-9_-]+$/.test(id)) throw new Error(`id inválido: ${id}`);
  if (!LICENSES.test(src.licenca ?? '')) throw new Error(`${id}: licença "${src.licenca}" não permitida (só CC0/CC-BY)`);
  if (src.licenca.startsWith('CC-BY') && !(src.autores ?? []).length) throw new Error(`${id}: CC-BY exige autor no source.json`);
  if (!src.link) throw new Error(`${id}: source.json sem link da página de origem`);

  const srcTime = await newestMtime(dir);
  const entry = {
    id,
    tipo: src.tipo,
    fonte: src.fonte,
    nome: src.nome ?? id,
    autores: src.autores ?? [],
    link: src.link,
    licenca: src.licenca,
    ...(src.uso ? { uso: src.uso } : {}),
    ...(src.ambiente ? { ambiente: src.ambiente } : {}),
    ...(src.estilo ? { estilo: src.estilo } : {}),
    ...(src.dimensoesM ? { dimensoesM: src.dimensoesM } : {}),
  };

  if (src.destino === 'blender') {
    const bytes = await dirBytes(dir);
    const bruto = relative(ROOT, dir).replaceAll('\\', '/');
    console.log(`· blender ${src.tipo} ${id}: ${KB(bytes)} em ${bruto}`);
    return { ...entry, destino: 'blender', ...(src.itens ? { itens: src.itens } : {}), bruto, bytes: { alto: 0, baixo: 0 }, brutoBytes: bytes };
  }

  if (src.tipo === 'textura') {
    const base = join(PUBLIC, 'textures', id);
    const sz = src.tamanhos ?? {};
    const plan = [
      ['albedo', 'color', ...(sz.albedo ?? [2048, 1024])],
      ['normal', 'normal', ...(sz.normal ?? [1024, 512])],
      ['orm', 'data', ...(sz.orm ?? [1024, 512])],
    ];
    const files = {};
    const bytes = { alto: 0, baixo: 0 };
    const outs = plan.flatMap(([m]) => [join(base, `${m}.ktx2`), join(base, `${m}_low.ktx2`)]);
    const fresh = await upToDate(outs, srcTime);
    for (const [map, profile, hi, lo] of plan) {
      const input = (await readdir(dir)).find((f) => f.startsWith(`${map}.`));
      if (!input) throw new Error(`${id}: falta ${map}.* em ${relative(ROOT, dir)}`);
      const oHi = join(base, `${map}.ktx2`);
      const oLo = join(base, `${map}_low.ktx2`);
      if (!fresh) {
        await toKtx2(join(dir, input), oHi, hi, profile, tmp);
        await toKtx2(join(dir, input), oLo, lo, profile, tmp);
      }
      bytes.alto += (await stat(oHi)).size;
      bytes.baixo += (await stat(oLo)).size;
      files[map] = { alto: rel(oHi), baixo: rel(oLo) };
    }
    console.log(`${fresh ? '·' : '✔'} textura ${id}: alto ${KB(bytes.alto)} · baixo ${KB(bytes.baixo)}`);
    return { ...entry, arquivos: files, bytes };
  }

  if (src.tipo === 'hdri' && src.ceu) {
    const input = (await readdir(dir)).find((f) => f.endsWith('.hdr'));
    if (!input) throw new Error(`${id}: falta .hdr`);
    const oHi = join(PUBLIC, 'hdri', `${id}.hdr`);
    const oLo = join(PUBLIC, 'hdri', `${id}_low.hdr`);
    const sHi = join(PUBLIC, 'sky', `${id}.webp`);
    const sLo = join(PUBLIC, 'sky', `${id}_low.webp`);
    const meta = await processSky(join(dir, input), { oHi, oLo, sHi, sLo });
    const sizes = await Promise.all([oHi, oLo, sHi, sLo].map(async (p) => (await stat(p)).size));
    const bytes = { alto: sizes[0] + sizes[2], baixo: sizes[1] + sizes[3] };
    skies[id] = meta;
    console.log(`✔ céu ${id}: alto ${KB(bytes.alto)} · baixo ${KB(bytes.baixo)} · sol az ${meta.sunAzDeg.toFixed(1)}° el ${meta.sunElDeg.toFixed(1)}°`);
    return { ...entry, arquivos: { alto: rel(oHi), baixo: rel(oLo), ceu: { alto: rel(sHi), baixo: rel(sLo) } }, bytes };
  }

  if (src.tipo === 'hdri') {
    const input = (await readdir(dir)).find((f) => f.endsWith('.hdr'));
    if (!input) throw new Error(`${id}: falta .hdr`);
    const oHi = join(PUBLIC, 'hdri', `${id}.hdr`);
    const oLo = join(PUBLIC, 'hdri', `${id}_low.hdr`);
    const fresh = await upToDate([oHi, oLo], srcTime);
    if (!fresh) {
      await mkdir(dirname(oHi), { recursive: true });
      await copyFile(join(dir, input), oHi);
      await downscaleHDR(join(dir, input), oLo, 512);
    }
    const bytes = { alto: (await stat(oHi)).size, baixo: (await stat(oLo)).size };
    console.log(`${fresh ? '·' : '✔'} hdri ${id}: alto ${KB(bytes.alto)} · baixo ${KB(bytes.baixo)}`);
    return { ...entry, arquivos: { alto: rel(oHi), baixo: rel(oLo) }, bytes };
  }

  if (src.tipo === 'modelo') {
    const input = (await readdir(dir)).find((f) => /\.(glb|gltf)$/i.test(f));
    if (!input) throw new Error(`${id}: falta .glb/.gltf`);
    const oHi = join(PUBLIC, 'models', `${id}.glb`);
    const oLo = join(PUBLIC, 'models', `${id}_low.glb`);
    const simp = src.simplificar ?? {};
    // `texturaMax: [alto, baixo]` — teto da textura de cor (normal/ORM = metade); objetos pequenos não precisam de 2048.
    const [texHi, texLo] = src.texturaMax ?? [2048, 1024];
    const geo = { escala: src.escala, rotacaoY: src.rotacaoY, juntar: src.juntar, removerNos: src.removerNos };
    const hi = await processModel(join(dir, input), oHi, { ratio: simp.alto ?? 1, error: simp.erro ?? 0.01, maxTex: texHi, ...geo }, tmp);
    const lo = await processModel(join(dir, input), oLo, { ratio: simp.baixo ?? 0.5, error: simp.erro ?? 0.01, maxTex: texLo, ...geo }, tmp);
    if (hi.triangulos > 30000) console.warn(`⚠ ${id}: ${hi.triangulos} triângulos no alto (orçamento: 30 k por móvel) — ajuste simplificar.alto`);
    console.log(`✔ modelo ${id}: alto ${KB(hi.bytes)} / ${hi.triangulos} tri · baixo ${KB(lo.bytes)} / ${lo.triangulos} tri`);
    return { ...entry, arquivos: { alto: rel(oHi), baixo: rel(oLo) }, bytes: { alto: hi.bytes, baixo: lo.bytes }, triangulos: { alto: hi.triangulos, baixo: lo.triangulos } };
  }

  throw new Error(`${id}: tipo desconhecido "${src.tipo}"`);
}

// ------------------------------------------------------------------ manifest + créditos

async function writeCredits(assets) {
  const md = await readFile(CREDITS, 'utf8').catch(() => '# Créditos de assets de terceiros\n');
  const head = md.split(/\n\| Asset \|/)[0].trimEnd();
  // Linhas escritas à mão (sem `id`, ex.: panoramas de teste da M-3) continuam na tabela.
  const manual = md.split('\n').filter((l) => l.startsWith('| ') && !l.startsWith('| Asset |') && !/\(`[a-z0-9_-]+`\)/.test(l));
  const rows = [...assets]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((a) => `| ${a.nome} (\`${a.id}\`) | ${a.autores.join(', ') || '—'} | ${a.link} | ${a.licenca} | ${a.uso ?? a.tipo} |`);
  const table = ['| Asset | Autor | Link | Licença | Onde é usado |', '|---|---|---|---|---|', ...manual, ...rows].join('\n');
  await writeFile(CREDITS, `${head}\n\n${table}\n`);
}

const tmp = await mkdtemp(join(tmpdir(), 'mirante-assets-'));
let failed = 0;
try {
  const manifest = JSON.parse(await readFile(MANIFEST, 'utf8').catch(() => '{"assets":[]}'));
  const byId = new Map(manifest.assets.map((a) => [a.id, a]));
  const dirs = (await findSources(RAW)).filter((d) => !only || basename(d) === only);
  if (only && !dirs.length) throw new Error(`--only ${only}: pasta não encontrada em assets/raw`);
  for (const d of dirs) {
    try {
      const e = await processSource(d, tmp);
      byId.set(e.id, e);
    } catch (err) {
      failed++;
      console.error(`✖ ${relative(ROOT, d)}: ${err instanceof Error ? err.message : err}`);
    }
  }
  const assets = [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
  const total = assets.reduce((s, a) => ({ alto: s.alto + a.bytes.alto, baixo: s.baixo + a.bytes.baixo }), { alto: 0, baixo: 0 });
  // Chaves além de "assets" (ex.: "itens" da curadoria da M-7) são preservadas.
  const { assets: _antigos, ...resto } = manifest;
  await writeFile(MANIFEST, JSON.stringify({ ...resto, assets }, null, 2) + '\n');
  if (Object.keys(skies).length) {
    const prev = JSON.parse(await readFile(SKIES_JSON, 'utf8').catch(() => '{}'));
    await writeFile(SKIES_JSON, JSON.stringify({ ...prev, ...skies }, null, 2) + '\n');
  }
  await writeCredits(assets);
  console.log(`\nmanifest: ${assets.length} assets · total alto ${(total.alto / 1048576).toFixed(2)} MB · baixo ${(total.baixo / 1048576).toFixed(2)} MB`);
} finally {
  await rm(tmp, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
