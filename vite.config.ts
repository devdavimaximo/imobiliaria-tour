import { defineConfig, type Plugin } from 'vite';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';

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

// ------------------------------------------------------------------------------------------------ prospecção (M-15)

interface ProspectRaw { nome?: unknown; logo?: unknown; destaque?: unknown }
interface Seo { url: string | null; titulo: string; descricao: string; tituloProspect: string; descricaoProspect: string; ogKicker: string; ogKickerProspect: string; ogLinha: string; ogAlt: string }

const root = import.meta.dirname;
const readJson = async <T>(p: string): Promise<T> => JSON.parse(await readFile(resolve(root, p), 'utf8')) as T;
const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const LOGO_RE = /^[a-z0-9][a-z0-9_\-/]*\.(svg|png|webp|jpe?g)$/i;
const HEX_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

/** Entradas válidas do prospects.json, com as mesmas regras do src/personalization/prospect.ts. */
async function prospects(): Promise<Map<string, { slug: string; nome: string; logo: string | null; destaque: string | null }>> {
  const all = await readJson<Record<string, ProspectRaw>>('src/data/prospects.json');
  const out = new Map<string, { slug: string; nome: string; logo: string | null; destaque: string | null }>();
  for (const [slug, d] of Object.entries(all)) {
    const nome = typeof d.nome === 'string' ? d.nome.trim().slice(0, 60) : '';
    if (!SLUG_RE.test(slug) || !nome) continue;
    const logo = typeof d.logo === 'string' && LOGO_RE.test(d.logo) && !d.logo.includes('..') ? d.logo : null;
    const destaque = typeof d.destaque === 'string' && HEX_RE.test(d.destaque) ? d.destaque : null;
    out.set(slug, { slug, nome, logo, destaque });
  }
  return out;
}

/** URL pública do site: `SITE_URL` no ambiente ou `seo.url` do empreendimento.json (D4 em aberto: null = caminhos relativos). */
const siteUrl = (seo: Seo): string => (process.env.SITE_URL ?? seo.url ?? '').replace(/\/$/, '');

/**
 * Imagem OG 1200×630: a foto do hero (`assets/hero/`, a torre fica à direita) + degradê escuro à esquerda com o texto em SVG
 * (e o logo do prospect, se houver). Fio de destaque na cor da marca do prospect, clareada para ler no escuro.
 */
async function ogImage(seo: Seo, kicker: string[], logo: string | null, destaque: string): Promise<Buffer> {
  const { default: sharp } = await import('sharp');
  const W = 1200;
  const H = 630;
  // De baixo para cima: linha de apoio, título, kicker (1–2 linhas), fio, logo. Kicker longo encolhe para não chegar na torre.
  const linha = (k: string, i: number) => {
    const size = Math.min(22, Math.floor(600 / (k.length * 0.86)));
    const y = 396 - (kicker.length - 1 - i) * 32;
    return `<text x="72" y="${y}" font-family="Segoe UI, Helvetica, Arial, sans-serif" font-weight="600" font-size="${size}" letter-spacing="${(size * 0.2).toFixed(1)}" fill="${destaque}">${esc(k.toUpperCase())}</text>`;
  };
  const fio = 396 - (kicker.length - 1) * 32 - 46;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#0f1114" stop-opacity="0.9"/><stop offset="0.55" stop-color="#0f1114" stop-opacity="0.35"/>
      <stop offset="0.85" stop-color="#0f1114" stop-opacity="0"/></linearGradient></defs>
    <rect width="${W}" height="${H}" fill="url(#g)"/>
    <rect x="72" y="${fio}" width="56" height="2" fill="${destaque}"/>
    ${kicker.map(linha).join('\n    ')}
    <text x="68" y="490" font-family="Palatino Linotype, Book Antiqua, Georgia, serif" font-size="86" fill="#f2efe9">Edifício Mirante</text>
    <text x="72" y="544" font-family="Segoe UI, Helvetica, Arial, sans-serif" font-size="25" fill="#f2efe9" fill-opacity="0.78">${esc(seo.ogLinha)}</text>
  </svg>`;
  const layers: { input: Buffer; top: number; left: number }[] = [{ input: Buffer.from(svg), top: 0, left: 0 }];
  if (logo) {
    // Logo monocromático claro (como no hero e no tour): a cor original da marca pode sumir no fundo escuro.
    const a = await sharp(logo, { density: 300 }).resize(220, 72, { fit: 'inside' }).ensureAlpha().extractChannel(3).raw().toBuffer({ resolveWithObject: true });
    const { width, height } = a.info;
    const mono = await sharp({ create: { width, height, channels: 3, background: '#f2efe9' } })
      .joinChannel(a.data, { raw: { width, height, channels: 1 } })
      .png()
      .toBuffer();
    layers.push({ input: mono, top: fio - 30 - height, left: 72 });
  }
  return sharp(resolve(root, 'assets/hero/torre-entardecer.png'))
    .resize(W, H, { fit: 'cover', position: 'centre' })
    .composite(layers)
    .jpeg({ quality: 84, mozjpeg: true })
    .toBuffer();
}

/**
 * Link de prospecção (M-15). Dev: `/prospects/<slug>.json` servido do prospects.json. Dev e build: `__SITE_URL__` no
 * index.html. Build: `og/padrao.jpg`; e, para cada prospect, `prospects/<slug>.json` (para o `?p=`), `og/<slug>.jpg` e
 * `p/<slug>/index.html` (o mesmo index com título, descrição, URL, imagem e o prospect embutido; noindex).
 */
function prospeccao(): Plugin {
  let outDir = 'dist';
  let build = false;
  return {
    name: 'mirante-prospeccao',
    configResolved(c) {
      outDir = resolve(c.root, c.build.outDir);
      build = c.command === 'build';
    },
    configureServer(server) {
      server.middlewares.use('/prospects/', (req, res, next) => {
        const m = /^\/([a-z0-9-]+)\.json$/.exec(req.url ?? '');
        if (!m) return next();
        void prospects().then((all) => {
          const p = all.get(m[1] ?? '');
          if (!p) {
            res.statusCode = 404;
            res.end();
            return;
          }
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify(p));
        });
      });
    },
    async transformIndexHtml(html) {
      const { seo } = await readJson<{ seo: Seo }>('src/data/empreendimento.json');
      // Título, descrição e alt do OG vêm de `seo` (fonte única); o index.html só tem o texto de reserva.
      return html
        .replaceAll('__SITE_URL__', siteUrl(seo))
        .replace(/<title>[^<]*<\/title>/, `<title>${esc(seo.titulo)}</title>`)
        .replace(/(<meta (?:property="og:title"|name="twitter:title") content=")[^"]*/g, `$1${esc(seo.titulo)}`)
        .replace(/(<meta (?:name="description"|property="og:description"|name="twitter:description") content=")[^"]*/g, `$1${esc(seo.descricao)}`)
        .replace(/(<meta property="og:image:alt" content=")[^"]*/, `$1${esc(seo.ogAlt)}`);
    },
    async closeBundle() {
      // O dev server também chama closeBundle ao fechar (npm run frames): só o build gera.
      if (!build || !existsSync(resolve(outDir, 'index.html'))) return;
      const { seo } = await readJson<{ seo: Seo }>('src/data/empreendimento.json');
      const url = siteUrl(seo);
      if (!url) console.warn('[prospeccao] sem SITE_URL nem seo.url (D4): og:image e og:url saem relativos; o WhatsApp só mostra a prévia com URL absoluta.');
      const { tomDeDestaque } = await import('./src/personalization/cor.ts');
      await mkdir(resolve(outDir, 'og'), { recursive: true });
      await mkdir(resolve(outDir, 'prospects'), { recursive: true });
      await writeFile(resolve(outDir, 'og/padrao.jpg'), await ogImage(seo, [seo.ogKicker], null, '#c8a46a'));

      const html = await readFile(resolve(outDir, 'index.html'), 'utf8');
      const all = await prospects();
      for (const p of all.values()) {
        const logo = p.logo ? resolve(root, 'public/prospects', p.logo) : null;
        const inteiro = seo.ogKickerProspect.replace('{nome}', p.nome);
        const antes = seo.ogKickerProspect.split('{nome}')[0]?.trim() ?? '';
        const kicker = inteiro.length > 34 && antes ? [antes, p.nome] : [inteiro];
        await writeFile(resolve(outDir, `og/${p.slug}.jpg`), await ogImage(seo, kicker, logo && existsSync(logo) ? logo : null, p.destaque ? tomDeDestaque(p.destaque, 'escuro') : '#c8a46a'));
        await writeFile(resolve(outDir, `prospects/${p.slug}.json`), JSON.stringify(p));
        const title = esc(seo.tituloProspect.replace('{nome}', p.nome));
        const desc = esc(seo.descricaoProspect.replace('{nome}', p.nome));
        const pageUrl = `${url}/p/${p.slug}/`;
        // `<` escapado: o JSON vai dentro de <script> e não pode fechar a tag.
        const inline = `<script type="application/json" id="prospect-data">${JSON.stringify(p).replace(/</g, '\\u003c')}</script>`;
        const page = html
          .replace(/<title>[^<]*<\/title>/, `<title>${title}</title>`)
          .replace(/(<meta (?:property="og:title"|name="twitter:title") content=")[^"]*/g, `$1${title}`)
          .replace(/(<meta (?:name="description"|property="og:description"|name="twitter:description") content=")[^"]*/g, `$1${desc}`)
          .replace(/(<meta property="og:url" content=")[^"]*/, `$1${pageUrl}`)
          .replace(/(<link rel="canonical" href=")[^"]*/, `$1${pageUrl}`)
          .replace(/(<meta (?:property="og:image"|name="twitter:image") content=")[^"]*/g, `$1${url}/og/${p.slug}.jpg`)
          .replace('<meta name="theme-color"', `<meta name="robots" content="noindex" />\n    <meta name="theme-color"`)
          .replace('</head>', `  ${inline}\n  </head>`);
        await mkdir(resolve(outDir, `p/${p.slug}`), { recursive: true });
        await writeFile(resolve(outDir, `p/${p.slug}/index.html`), page);
      }
      // O prospects.json não pode ir inteiro para o dist (a lista dos prospects ficaria pública).
      console.info(`[prospeccao] og/padrao.jpg + ${all.size} prospect(s): p/<slug>/, og/<slug>.jpg, prospects/<slug>.json`);
    },
  };
}

export default defineConfig({
  plugins: [threeSplit(), prospeccao()],
  optimizeDeps: {
    // O pré-bundle do dev não passa pelos plugins do Vite: mesmo resolvedor aqui.
    rolldownOptions: { plugins: [{ name: 'mirante-three-split-deps', resolveId: (id: string, importer?: string) => resolveThree(id, importer) }] },
  },
  // Chunk 3D com a torre (three/webgpu + luzes/sombras/PMREM) ≈ 1,2 MB (330 kB gzip); dentro do orçamento de 6/3 MB (baixa só perto do espelho).
  build: { target: 'es2022', chunkSizeWarningLimit: 1300 },
});
