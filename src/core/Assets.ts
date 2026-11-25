import { NoColorSpace, SRGBColorSpace, Texture, TextureLoader } from 'three/webgpu';
import type { Camera, Material, Mesh, Object3D, Scene, WebGPURenderer } from 'three/webgpu';
import type { GLTF, GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import type { QualityPreset } from '../config/quality';

/**
 * Loaders (GLTF + Meshopt + KTX2/Basis) com fila de prioridade por seção (`act` = índice da seção do site; mesmo contrato do Casa Aurora).
 *
 * - Cada ato registra o que precisa (`register`). Nada baixa antes de `start()`.
 * - Prioridade = distância até o ato em foco (atos à frente vêm antes dos de trás).
 * - `loadAct(n)` fura a fila e resolve quando tudo do ato n terminou (com ou sem erro).
 * - Loaders são importados sob demanda: o bundle inicial não paga por GLTFLoader/Meshopt/Basis.
 * - `compile()` pré-compila shaders (`renderer.compileAsync`) para o 1º frame não engasgar.
 */

export type AssetKind = 'gltf' | 'ktx2' | 'texture';

export interface AssetEntry {
  id: string;
  /** Caminho relativo a `public/` (ex.: `models/sofa.glb`). */
  url: string;
  /** Versão leve para o tier baixo (texturas 1024, LOD simplificado). */
  urlLow?: string;
  /** Seção do site que precisa do asset (índice). Define a prioridade. */
  act: number;
  /** Inferido pela extensão se omitido. */
  kind?: AssetKind;
  /** Só para `texture` (PNG/JPG/WebP): true = cor (sRGB, padrão), false = dados (normal, roughness…). */
  srgb?: boolean;
}

export type AssetValue = GLTF | Texture;
export type ProgressFn = (loaded: number, total: number) => void;

type JobState = 'queued' | 'loading' | 'done' | 'error';

interface Job {
  entry: AssetEntry;
  kind: AssetKind;
  state: JobState;
  urgent: boolean;
  promise: Promise<AssetValue>;
  resolve: (v: AssetValue) => void;
  reject: (e: unknown) => void;
}

/** Penalidade de prioridade para atos que já ficaram para trás. */
const BEHIND_PENALTY = 0.5;

function inferKind(url: string): AssetKind {
  const ext = url.split('?')[0]?.split('.').pop()?.toLowerCase();
  if (ext === 'glb' || ext === 'gltf') return 'gltf';
  if (ext === 'ktx2') return 'ktx2';
  return 'texture';
}

export class Assets {
  private readonly renderer: WebGPURenderer;
  private readonly preset: QualityPreset;
  private readonly concurrency: number;
  private readonly base = import.meta.env.BASE_URL;
  private readonly jobs = new Map<string, Job>();
  private readonly cache = new Map<string, AssetValue>();
  private readonly progressFns = new Set<ProgressFn>();
  private focus = 1;
  private running = false;
  private inFlight = 0;
  private gltfLoader: Promise<GLTFLoader> | null = null;
  private ktx2Loader: Promise<KTX2Loader> | null = null;
  private ktx2Instance: KTX2Loader | null = null;
  private textureLoader: TextureLoader | null = null;

  constructor(renderer: WebGPURenderer, preset: QualityPreset) {
    this.renderer = renderer;
    this.preset = preset;
    this.concurrency = preset.tier === 'low' ? 2 : 4;
  }

  /** Registra assets de um ato. Ids repetidos são ignorados (o primeiro vence). */
  register(entries: readonly AssetEntry[]): void {
    for (const entry of entries) {
      if (this.jobs.has(entry.id)) continue;
      let resolve!: (v: AssetValue) => void;
      let reject!: (e: unknown) => void;
      const promise = new Promise<AssetValue>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      promise.catch(() => undefined); // erro é tratado em loadAct/log; evita unhandledrejection
      this.jobs.set(entry.id, { entry, kind: entry.kind ?? inferKind(entry.url), state: 'queued', urgent: false, promise, resolve, reject });
    }
    this.emitProgress();
    this.pump();
  }

  /** Libera o download em segundo plano (chamar depois do hero/1º ato estar de pé). */
  start(): void {
    this.running = true;
    this.pump();
  }

  /** Ato atual: reordena a fila em volta dele. Barato; pode ser chamado a cada troca de ato. */
  setFocus(act: number): void {
    this.focus = act;
  }

  /** Carrega já tudo do ato (fura a fila, mesmo antes de `start()`). Nunca rejeita. */
  async loadAct(act: number): Promise<void> {
    const mine = [...this.jobs.values()].filter((j) => j.entry.act === act);
    for (const j of mine) j.urgent = true;
    this.pump();
    const results = await Promise.allSettled(mine.map((j) => j.promise));
    results.forEach((r, i) => {
      if (r.status === 'rejected') console.error(`[assets] falhou "${mine[i]?.entry.id}":`, r.reason);
    });
  }

  get<T extends AssetValue = AssetValue>(id: string): T | undefined {
    return this.cache.get(id) as T | undefined;
  }

  gltf(id: string): GLTF | undefined {
    const v = this.cache.get(id);
    return v && !(v instanceof Texture) ? v : undefined;
  }

  texture(id: string): Texture | undefined {
    const v = this.cache.get(id);
    return v instanceof Texture ? v : undefined;
  }

  /** Espera um asset específico (registrado antes). */
  whenReady(id: string): Promise<AssetValue> {
    const job = this.jobs.get(id);
    if (!job) return Promise.reject(new Error(`[assets] id não registrado: ${id}`));
    job.urgent = true;
    this.pump();
    return job.promise;
  }

  /** Progresso (para o preloader). Chama já com o estado atual. */
  onProgress(fn: ProgressFn): () => void {
    this.progressFns.add(fn);
    fn(this.loadedCount, this.jobs.size);
    return () => this.progressFns.delete(fn);
  }

  /** Pré-compila os shaders de tudo que está no objeto (fora da tela, sem render). */
  async compile(object: Object3D, camera: Camera, targetScene: Scene | null = null): Promise<void> {
    const t0 = performance.now();
    await this.renderer.compileAsync(object, camera, targetScene);
    if (import.meta.env.DEV) console.debug(`[assets] compileAsync ${(performance.now() - t0).toFixed(0)} ms`);
  }

  /** Descarrega um asset (geometria, materiais, texturas). */
  release(id: string): void {
    const job = this.jobs.get(id);
    if (job?.state === 'loading') return; // ainda baixando; liberar depois
    const v = this.cache.get(id);
    if (v) disposeValue(v);
    this.cache.delete(id);
    this.jobs.delete(id);
    this.emitProgress();
  }

  dispose(): void {
    for (const v of this.cache.values()) disposeValue(v);
    this.cache.clear();
    this.jobs.clear();
    this.progressFns.clear();
    this.ktx2Instance?.dispose(); // encerra os workers do transcoder
    this.running = false;
  }

  // ---------------------------------------------------------------- fila

  private get loadedCount(): number {
    let n = 0;
    for (const j of this.jobs.values()) if (j.state === 'done' || j.state === 'error') n++;
    return n;
  }

  private priority(job: Job): number {
    if (job.urgent) return -1;
    const d = job.entry.act - this.focus;
    return d >= 0 ? d : -d + BEHIND_PENALTY;
  }

  private next(): Job | null {
    let best: Job | null = null;
    let bestP = Infinity;
    for (const j of this.jobs.values()) {
      if (j.state !== 'queued') continue;
      if (!this.running && !j.urgent) continue;
      const p = this.priority(j);
      if (p < bestP) {
        bestP = p;
        best = j;
      }
    }
    return best;
  }

  private pump(): void {
    while (this.inFlight < this.concurrency) {
      const job = this.next();
      if (!job) return;
      job.state = 'loading';
      this.inFlight++;
      this.loadOne(job)
        .then((value) => {
          job.state = 'done';
          this.cache.set(job.entry.id, value);
          job.resolve(value);
        })
        .catch((err: unknown) => {
          job.state = 'error';
          job.reject(err);
        })
        .finally(() => {
          this.inFlight--;
          this.emitProgress();
          this.pump();
        });
    }
  }

  private emitProgress(): void {
    const loaded = this.loadedCount;
    const total = this.jobs.size;
    for (const fn of this.progressFns) fn(loaded, total);
  }

  // ---------------------------------------------------------------- loaders

  private async loadOne(job: Job): Promise<AssetValue> {
    const { entry } = job;
    const path = this.preset.tier === 'low' && entry.urlLow ? entry.urlLow : entry.url;
    const url = /^(https?:|data:|blob:)/.test(path) ? path : this.base + path;
    switch (job.kind) {
      case 'gltf':
        return (await this.getGLTFLoader()).loadAsync(url);
      case 'ktx2':
        return (await this.getKTX2Loader()).loadAsync(url);
      case 'texture': {
        this.textureLoader ??= new TextureLoader();
        const tex = await this.textureLoader.loadAsync(url);
        tex.colorSpace = entry.srgb === false ? NoColorSpace : SRGBColorSpace;
        return tex;
      }
    }
  }

  private getKTX2Loader(): Promise<KTX2Loader> {
    this.ktx2Loader ??= import('three/addons/loaders/KTX2Loader.js').then(({ KTX2Loader }) => {
      // Sem setTranscoderPath: o KTX2Loader (r187) resolve o transcoder Basis via import.meta.url
      // e o Vite o empacota com hash — sempre na versão do three instalado.
      const loader = new KTX2Loader();
      loader.setWorkerLimit(this.preset.tier === 'low' ? 1 : 2);
      loader.detectSupport(this.renderer);
      this.ktx2Instance = loader;
      return loader;
    });
    return this.ktx2Loader;
  }

  private getGLTFLoader(): Promise<GLTFLoader> {
    this.gltfLoader ??= Promise.all([
      import('three/addons/loaders/GLTFLoader.js'),
      import('three/addons/libs/meshopt_decoder.module.js'),
      this.getKTX2Loader(),
    ]).then(([{ GLTFLoader }, { MeshoptDecoder }, ktx2]) => {
      const loader = new GLTFLoader();
      loader.setMeshoptDecoder(MeshoptDecoder);
      loader.setKTX2Loader(ktx2);
      return loader;
    });
    return this.gltfLoader;
  }
}

// ------------------------------------------------------------------ dispose

function disposeMaterial(m: Material): void {
  for (const v of Object.values(m)) if (v instanceof Texture) v.dispose();
  m.dispose();
}

function disposeValue(v: AssetValue): void {
  if (v instanceof Texture) {
    v.dispose();
    return;
  }
  v.scene.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry.dispose();
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const m of mats) disposeMaterial(m);
  });
}
