/**
 * `npm run perf`: mede o orçamento de performance do CLAUDE.md no BUILD (rode `npm run build` antes).
 * Sobe o `vite preview` sobre dist/, abre o Chrome instalado (Playwright) em dois perfis e mede:
 *   - LCP (PerformanceObserver) e bytes até o hero (foto); bytes e tempo até o 3D do espelho (`html.gl-ready`, ao rolar até ele);
 *   - FPS e draw calls do espelho (contadores de `?perf`, ver src/boot3d.ts);
 *   - tour aberto a frio pelo botão do site: clique → preview na tela (`data-tour-ready`) e → último tile em alta;
 *   - FPS do tour arrastando a cena; maior nível de tiles pedido (face de cubo = largura / 4).
 * Perfis: desktop 1600×900 (rede 20 Mbps / 40 ms, CPU 1×) e mobile 390×844 DPR 3 (4G: 9 Mbps / 150 ms, CPU 4×).
 * Saída: tabela no console + `frames/perf/<AAAA-MM-DD-HHMM>.json`. Opções: `--only=desktop|mobile`, `--headed`.
 * A máquina de render (lote de Blender) disputando a CPU deixa os números pessimistas: anote se for o caso.
 */
import { preview } from 'vite';
import { chromium } from 'playwright';
import { mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..', '..');
if (!existsSync(join(root, 'dist/index.html'))) throw new Error('[perf] rode `npm run build` antes');
const arg = (k, d) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1] ?? d;
const headed = process.argv.includes('--headed');

const PERFIS = {
  desktop: {
    ctx: { viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 },
    rede: { latency: 40, downloadThroughput: (20e6 / 8) | 0, uploadThroughput: (5e6 / 8) | 0 },
    cpu: 1,
    orcamento: { fps: 60, lcp: 2000, bytes: 6e6, preview: 400, alta: 2500, face: 2048, calls: 150 },
  },
  mobile: {
    ctx: {
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 3,
      isMobile: true,
      hasTouch: true,
      userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
    },
    rede: { latency: 150, downloadThroughput: (9e6 / 8) | 0, uploadThroughput: (1.5e6 / 8) | 0 },
    cpu: 4,
    orcamento: { fps: 30, lcp: 2500, bytes: 3e6, preview: 800, alta: 4000, face: 1024, calls: 80 },
  },
};
const perfis = arg('only', 'desktop,mobile').split(',');

const server = await preview({ root, logLevel: 'error', preview: { port: 4199, strictPort: false } });
const base = server.resolvedUrls.local[0];
console.info(`[perf] ${base}`);
const browser = await chromium.launch({
  channel: 'chrome',
  headless: !headed,
  args: ['--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11'],
});

const espera = (ms) => new Promise((r) => setTimeout(r, ms));
const resultados = {};
try {
  for (const nome of perfis) {
    const P = PERFIS[nome];
    const ctx = await browser.newContext(P.ctx);
    const page = await ctx.newPage();
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Network.enable');
    // Contexto novo = primeira visita (cache vazio); o cache fica ligado para valer o aquecimento do tour.
    await cdp.send('Network.emulateNetworkConditions', { offline: false, ...P.rede });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: P.cpu });

    // Rede: bytes transferidos (comprimidos) e tempo de cada pedido, em ms desde a navegação.
    const reqs = new Map();
    let t0Net = 0;
    // Os timestamps do CDP são monotônicos: `wallTime - timestamp` converte para o relógio da página (época, em s).
    let off = null;
    cdp.on('Network.requestWillBeSent', (e) => {
      off ??= e.wallTime - e.timestamp;
      reqs.set(e.requestId, { url: e.request.url, start: e.timestamp + off, end: 0, bytes: 0 });
    });
    cdp.on('Network.loadingFinished', (e) => {
      const r = reqs.get(e.requestId);
      if (r) Object.assign(r, { end: e.timestamp + off, bytes: e.encodedDataLength });
    });
    const bytesAte = (ts) => [...reqs.values()].filter((r) => r.end && r.end <= ts).reduce((s, r) => s + r.bytes, 0);
    const agoraCdp = async () => (await cdp.send('Runtime.evaluate', { expression: 'performance.timeOrigin + performance.now()', returnByValue: true })).result.value / 1000;

    const erros = [];
    page.on('console', (m) => m.type() === 'error' && erros.push(m.text()));
    page.on('pageerror', (e) => erros.push(String(e)));
    await page.addInitScript(() => {
      window.__lcp = 0;
      new PerformanceObserver((l) => {
        for (const e of l.getEntries()) window.__lcp = e.startTime;
      }).observe({ type: 'largest-contentful-paint', buffered: true });
      window.__raf = 0;
      const tick = () => {
        window.__raf++;
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });

    const r = { perfil: nome, orcamento: P.orcamento };
    await page.goto(`${base}?perf`, { waitUntil: 'load' });
    t0Net = Math.min(...[...reqs.values()].map((x) => x.start));
    await espera(2500);
    r.lcp = Math.round(await page.evaluate(() => window.__lcp));
    r.bytesSite = bytesAte(Infinity);

    // Hero = foto: o que baixou até aqui (HTML, CSS, JS do site, foto) é o custo do hero.
    r.bytesHero = r.bytesSite;
    // 1ª interação aquece o tour (src/main.ts); o 3D só liga com o espelho perto da tela.
    if (P.ctx.hasTouch) await page.touchscreen.tap(195, 700);
    else await page.mouse.move(800, 450);
    await espera(1500);

    const fps = async (ms) => {
      const a = await page.evaluate(() => ({ f: window.__mirante?.frames ?? 0, t: performance.now() }));
      await espera(ms);
      const b = await page.evaluate(() => ({ f: window.__mirante?.frames ?? 0, t: performance.now(), calls: window.__mirante?.calls, dpr: window.__mirante?.dpr, modo: window.__mirante?.modo }));
      return { fps: +(((b.f - a.f) * 1000) / (b.t - a.t)).toFixed(1), calls: b.calls, dpr: b.dpr, modo: b.modo };
    };

    // Espelho de vendas: rolar até ele liga o 3D. Tempo e bytes até a torre aparecer no palco.
    const tEsp = await agoraCdp();
    await page.evaluate(() => document.getElementById('espelho')?.scrollIntoView({ block: 'start' }));
    await page.waitForSelector('html.gl-ready', { timeout: 60_000, state: 'attached' });
    const tGl = await agoraCdp();
    r.espelhoMs = Math.round((tGl - tEsp) * 1000);
    r.bytes3d = bytesAte(tGl);
    r.tier = await page.evaluate(() => document.documentElement.dataset.tier);
    r.backend = await page.evaluate(() => document.documentElement.dataset.backend);
    await espera(3000);
    r.espelho = await fps(5000);

    // Tour: volta ao topo e clica "Fazer o tour" (sem a pré-carga do espelho, que só vem ao abrir uma unidade).
    await page.evaluate(() => scrollTo(0, 0));
    await espera(1200);
    const tilesAntes = reqs.size;
    const tClick = await agoraCdp();
    await page.evaluate(() => document.querySelector('[data-tour="3q"]:not([disabled])')?.click());
    await page.waitForSelector('html[data-tour-ready]', { timeout: 60_000, state: 'attached' });
    const tReady = await agoraCdp();
    r.tourReadyMs = Math.round((tReady - tClick) * 1000);
    // Etapas marcadas no código (performance.mark em src/tour/open.ts e TourApp.ts), em ms desde o clique.
    r.tourEtapas = await page.evaluate(() => { const m = performance.getEntriesByType('mark').filter((x) => x.name.startsWith('tour:')); const c = m.find((x) => x.name === 'tour:clique')?.startTime ?? 0; return Object.fromEntries(m.map((x) => [x.name.slice(5), Math.round(x.startTime - c)])); });
    // Preview visível = o pôster (src/tour/poster.ts) ou, sem ele, o ready do PSV; as duas medidas pelas marcas da página.
    r.tourPreviewMs = r.tourEtapas.poster ?? r.tourEtapas.ready ?? r.tourReadyMs;
    // Pedidos entre o clique e o preview (para achar o gargalo).
    r.tourCaminho = [...reqs.values()].slice(tilesAntes).filter((x) => x.start <= tReady).map((x) => ({ url: x.url.replace(base, '/'), ini: Math.round((x.start - tClick) * 1000), fim: x.end ? Math.round((x.end - tClick) * 1000) : null, kb: Math.round(x.bytes / 1024) }));
    // Tiles: espera 1,2 s sem tile novo nem pendente.
    const isTile = (u) => /\/panos\/.+\/\d\/\d+_\d+\.jpg$/.test(u);
    const tiles = () => [...reqs.values()].slice(tilesAntes).filter((x) => isTile(x.url));
    let quieto = 0;
    for (let i = 0; i < 200 && quieto < 6; i++) {
      await espera(200);
      const ts = tiles();
      const pend = ts.some((x) => !x.end);
      const ult = Math.max(0, ...ts.map((x) => x.end));
      quieto = !pend && ts.length && (await agoraCdp()) - ult > 1.2 ? quieto + 1 : 0;
    }
    const ts = tiles();
    r.tourAltaMs = ts.length ? Math.round((Math.max(...ts.map((x) => x.end)) - tClick) * 1000) : null;
    r.tourTiles = ts.length;
    r.tourTilesBytes = ts.reduce((s, x) => s + x.bytes, 0);
    const nivelMax = Math.max(-1, ...ts.map((x) => Number(/\/(\d)\/\d+_\d+\.jpg$/.exec(x.url)[1])));
    r.tourFaceMax = nivelMax >= 0 ? (2048 << nivelMax) / 4 : null;

    // FPS do tour arrastando a cena por 3 s (rAF da página: o PSV desenha no mesmo rAF).
    const a = await page.evaluate(() => ({ f: window.__raf, t: performance.now() }));
    if (P.ctx.hasTouch) {
      for (let i = 0; i < 6; i++) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 300, y: 420 }] });
        for (let k = 0; k <= 20; k++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 300 - k * 10, y: 420 }] });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      }
    } else {
      await page.mouse.move(1100, 450);
      await page.mouse.down();
      for (let k = 0; k < 90; k++) {
        await page.mouse.move(1100 - k * 7, 450 + Math.sin(k / 9) * 20);
        await espera(16);
      }
      await page.mouse.up();
    }
    const b = await page.evaluate(() => ({ f: window.__raf, t: performance.now() }));
    r.tourFps = +(((b.f - a.f) * 1000) / (b.t - a.t)).toFixed(1);
    r.bytesTotal = bytesAte(Infinity);
    r.erros = erros;
    resultados[nome] = r;
    await ctx.close();
  }
} finally {
  await browser.close();
  await server.httpServer.close();
}

const kb = (b) => `${(b / 1024 / 1024).toFixed(2)} MB`;
const ok = (v, lim, menor = true) => (v == null ? '?' : (menor ? v <= lim : v >= lim) ? 'ok' : 'ESTOURO');
for (const r of Object.values(resultados)) {
  const o = r.orcamento;
  console.info(`\n[perf] ${r.perfil} · tier=${r.tier} · backend=${r.backend}`);
  const linhas = [
    ['LCP', `${r.lcp} ms`, `< ${o.lcp} ms`, ok(r.lcp, o.lcp)],
    ['Download até o hero', `${kb(r.bytesHero)} (foto)`, `< ${kb(o.bytes)}`, ok(r.bytesHero, o.bytes)],
    ['Download até o 3D', `${kb(r.bytes3d)} (${r.espelhoMs} ms após rolar ao espelho)`, `< ${kb(o.bytes)}`, ok(r.bytes3d, o.bytes)],
    ['FPS espelho', `${r.espelho.fps} (DPR ${r.espelho.dpr})`, `${o.fps}`, ok(r.espelho.fps, o.fps * 0.95, false)],
    ['Draw calls espelho', `${r.espelho.calls}`, `< ${o.calls}`, ok(r.espelho.calls, o.calls)],
    ['Tour: preview visível', `${r.tourPreviewMs} ms (${r.tourEtapas.poster != null ? 'pôster' : 'PSV'}; PSV pronto em ${r.tourEtapas.ready} ms)`, `< ${o.preview} ms`, ok(r.tourPreviewMs, o.preview)],
    ['Tour: alta completa', `${r.tourAltaMs} ms (${r.tourTiles} tiles, ${kb(r.tourTilesBytes)})`, `< ${o.alta} ms`, ok(r.tourAltaMs, o.alta)],
    ['Tour: face máx.', `${r.tourFaceMax}`, `≤ ${o.face}`, ok(r.tourFaceMax, o.face)],
    ['FPS tour (arrastando)', `${r.tourFps}`, `${o.fps}`, ok(r.tourFps, o.fps * 0.95, false)],
  ];
  for (const l of linhas) console.info(`  ${l[0].padEnd(24)} ${l[1].padEnd(46)} ${l[2].padEnd(12)} ${l[3]}`);
  if (process.argv.includes('--caminho')) console.info('    etapas:', JSON.stringify(r.tourEtapas));
  if (process.argv.includes('--caminho')) for (const c of r.tourCaminho) console.info(`    ${String(c.ini).padStart(5)}–${String(c.fim).padStart(5)} ms ${String(c.kb).padStart(4)} kB ${c.url}`);
  if (r.erros.length) console.warn(`  console: ${r.erros.join(' | ')}`);
}
const dir = join(root, 'frames', 'perf');
await mkdir(dir, { recursive: true });
const stamp = new Date().toISOString().slice(0, 16).replace(/[T:]/g, (c) => (c === 'T' ? '-' : ''));
await writeFile(join(dir, `${stamp}.json`), JSON.stringify(resultados, null, 2));
console.info(`\n[perf] frames/perf/${stamp}.json`);
process.exit(0);
