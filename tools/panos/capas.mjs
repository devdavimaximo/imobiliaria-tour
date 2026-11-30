#!/usr/bin/env node
/**
 * npm run capas [-- --only=rooftop,sacada]
 *
 * Imagens dos cards de diferenciais e lazer (PLAN §4.2/§4.6): um recorte em perspectiva (retilíneo, sem a curvatura
 * do equirretangular) do panorama do próprio nó, tirado dos tiles versionados em public/panos (o maior nível
 * disponível). O card abre o tour exatamente nesse nó, então a imagem é o ambiente que a pessoa vai ver.
 *
 * Fonte única: o nó vem de `empreendimento.json` (diferenciais[].tour / lazer[].tour); o conjunto é o primeiro do
 * `tour.json` que tem o nó (a mesma regra do botão 360° em src/site/sections.ts); a direção é a `inicial` do nó no
 * `tour.json`. Um item pode ajustar o enquadramento com `capa: { yaw, pitch, fov, variante, quadrado }` no próprio JSON
 * (`quadrado`: sai 1:1 na largura do grupo, para o card grande do lazer, que é quase quadrado no desktop).
 *
 * Saída: public/capas/<grupo>-<id>.webp (grande) e <grupo>-<id>-sm.webp (metade), lidos por convenção pelo site.
 * Diferenciais saem 1:1 e lazer 16:10: o CSS recorta com object-fit (3:4, 16:10, 4:3, 21:9), e recortar uma imagem
 * retilínea pelo centro continua retilíneo. Panorama é build (regra 4): só rodar de novo quando os tiles mudarem.
 */
import sharp from 'sharp';
import { mkdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..', '..');
const arg = (k, d) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1] ?? d;
const only = arg('only', null)?.split(',');
const json = async (p) => JSON.parse(await readFile(join(ROOT, p), 'utf8'));
const emp = await json('src/data/empreendimento.json');
const tour = await json('src/data/tour.json');
const OUT = join(ROOT, 'public', 'capas');
await mkdir(OUT, { recursive: true });

// Seção do tour (§4.4, "na sacada, troque o andar e veja a vista mudar"): o mesmo nó em cada faixa de vista, de dia.
// Uma imagem por faixa de `faixasDeVista`; faixa sem render fica de fora (sem cair noutra, senão repete a vista).
const tc = emp.tourCapa;
const tourItens = tc ? emp.faixasDeVista.map((f) => ({ id: `${tc.tour}-${f.id}`, tour: tc.tour, conjunto: tc.conjunto, estrita: true, capa: { ...tc.capa, variante: `dia_${f.id}` } })) : [];

const GRUPOS = {
  diferencial: { itens: emp.diferenciais, w: 1000, h: 1000, fov: 78 },
  lazer: { itens: emp.lazer, w: 1440, h: 900, fov: 84 },
  tour: { itens: tourItens, w: 1600, h: 1000, fov: 84 },
};
const rad = (g) => (g * Math.PI) / 180;

/** Equirretangular inteiro (RGB cru) a partir do maior nível de tiles do nó. Cache por variante. */
const cache = new Map();
async function equirect(dir) {
  if (cache.has(dir)) return cache.get(dir);
  const info = JSON.parse(await readFile(join(dir, 'tiles.json'), 'utf8'));
  const i = info.levels.length - 1;
  const { width: W, cols, rows } = info.levels[i];
  const H = W / 2;
  const T = info.tile;
  const composite = [];
  for (let c = 0; c < cols; c++) for (let r = 0; r < rows; r++) composite.push({ input: join(dir, String(i), `${c}_${r}.jpg`), left: c * T, top: r * T });
  const data = await sharp({ create: { width: W, height: H, channels: 3, background: '#000' } }).composite(composite).removeAlpha().raw().toBuffer();
  const eq = { data, W, H, previa: !!info.previa };
  cache.set(dir, eq);
  return eq;
}

/** Projeção retilínea (convenções do PSV, como src/tour/poster.ts): yaw 0 = centro, + à direita; fov horizontal. */
function recorte({ data, W, H }, yaw, pitch, fovH, w, h) {
  const out = Buffer.alloc(w * h * 3);
  const th = Math.tan(fovH / 2), tv = (th * h) / w;
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  const TAU = Math.PI * 2;
  let o = 0;
  for (let py = 0; py < h; py++) {
    const y = (1 - (2 * (py + 0.5)) / h) * tv;
    const y2 = y * cp + sp, z2 = -y * sp + cp;
    for (let px = 0; px < w; px++) {
      const x = ((2 * (px + 0.5)) / w - 1) * th;
      const lon = yaw + Math.atan2(x, z2);
      const lat = Math.atan2(y2, Math.hypot(x, z2));
      let u = 0.5 + lon / TAU;
      u -= Math.floor(u);
      // Bilinear, com volta horizontal (a costura do equirretangular não aparece).
      const fx = u * W - 0.5, fy = Math.min(H - 1, Math.max(0, (0.5 - lat / Math.PI) * H - 0.5));
      const x0 = Math.floor(fx), y0 = Math.floor(fy);
      const ax = fx - x0, ay = fy - y0;
      const xa = ((x0 % W) + W) % W, xb = (xa + 1) % W, yb = Math.min(H - 1, y0 + 1);
      const a = (y0 * W + xa) * 3, b = (y0 * W + xb) * 3, c = (yb * W + xa) * 3, d = (yb * W + xb) * 3;
      for (let k = 0; k < 3; k++) {
        const top = data[a + k] * (1 - ax) + data[b + k] * ax;
        const bot = data[c + k] * (1 - ax) + data[d + k] * ax;
        out[o++] = Math.round(top * (1 - ay) + bot * ay);
      }
    }
  }
  return out;
}

for (const [grupo, g] of Object.entries(GRUPOS)) {
  for (const item of g.itens) {
    if (only && !only.includes(item.id)) continue;
    const nome = `${grupo}-${item.id}`;
    const h = item.capa?.quadrado ? g.w : g.h;
    // Foto realista da capa (assets/capas/<nome>.jpg) no lugar do recorte do panorama: recorte central na proporção do
    // grupo, sem ampliar (a largura fica no menor entre a do grupo e a da foto).
    const foto = join(ROOT, 'assets', 'capas', `${nome}.jpg`);
    if (existsSync(foto)) {
      const m = await sharp(foto).metadata();
      const w = Math.min(g.w, m.width, Math.round((m.height * g.w) / h));
      const hh = Math.round((w * h) / g.w);
      const img = sharp(foto).resize(w, hh, { fit: 'cover', kernel: 'lanczos3' });
      const [big] = await Promise.all([
        img.clone().webp({ quality: 80, effort: 6 }).toFile(join(OUT, `${nome}.webp`)),
        img.clone().resize(Math.round(w / 2), Math.round(hh / 2), { kernel: 'lanczos3' }).webp({ quality: 78, effort: 6 }).toFile(join(OUT, `${nome}-sm.webp`)),
      ]);
      console.info(`[capas] ${nome}: foto assets/capas · ${w}×${hh} · ${(big.size / 1024).toFixed(0)} KB`);
      continue;
    }
    const no = item.tour;
    const conj = tour.conjuntos.find((c) => (item.conjunto ? c.id === item.conjunto : true) && no in c.nos);
    if (!conj) {
      console.warn(`[capas] ${grupo}-${item.id}: nó "${no}" não está em nenhum conjunto do tour.json, sem capa`);
      continue;
    }
    const base = join(ROOT, 'public', conj.panos, no);
    const variantes = JSON.parse(await readFile(join(ROOT, 'public', conj.panos, 'variantes.json'), 'utf8'))[no] ?? {};
    const pedida = item.capa?.variante;
    const v = item.estrita ? (variantes[pedida] ? pedida : null) : [pedida, 'dia_media', 'dia_unica', ...Object.keys(variantes).filter((k) => k.startsWith('dia_'))].find((k) => k && variantes[k]);
    if (!v || !existsSync(join(base, v, 'tiles.json'))) {
      console.warn(`[capas] ${grupo}-${item.id}: sem tiles em ${conj.panos}/${no}, sem capa`);
      continue;
    }
    const ini = conj.nos[no].inicial;
    const yaw = rad(item.capa?.yaw ?? ini.yaw), pitch = rad(item.capa?.pitch ?? ini.pitch), fov = rad(item.capa?.fov ?? g.fov);
    const t0 = Date.now();
    const eq = await equirect(join(base, v));
    const raw = recorte(eq, yaw, pitch, fov, g.w, h);
    const img = sharp(raw, { raw: { width: g.w, height: h, channels: 3 } });
    const [big] = await Promise.all([
      img.clone().webp({ quality: 78, effort: 6 }).toFile(join(OUT, `${nome}.webp`)),
      img.clone().resize(Math.round(g.w / 2), Math.round(h / 2), { kernel: 'lanczos3' }).webp({ quality: 76, effort: 6 }).toFile(join(OUT, `${nome}-sm.webp`)),
    ]);
    console.info(`[capas] ${nome}: ${conj.id}/${no}/${v}${eq.previa ? ' (PRÉVIA, refazer após o lote final)' : ''} · ${eq.W} px · ${(big.size / 1024).toFixed(0)} KB · ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  }
}
