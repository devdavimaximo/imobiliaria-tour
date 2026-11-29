import { AgXToneMapping, SRGBColorSpace, WebGPURenderer } from 'three/webgpu';
import type { PerspectiveCamera } from 'three/webgpu';
import type { QualityPreset } from '../config/quality';

export type Backend = 'webgpu' | 'webgl2';

/**
 * Único renderer da aplicação. Canvas fixo atrás do overlay.
 * Uso: `const r = await Renderer.create(preset)` — já chama `await renderer.init()`.
 */
export class Renderer {
  readonly three: WebGPURenderer;
  readonly backend: Backend;
  private readonly preset: QualityPreset;
  private camera: PerspectiveCamera | null = null;
  private readonly onResize = (): void => this.resize();

  private constructor(three: WebGPURenderer, preset: QualityPreset) {
    this.three = three;
    this.preset = preset;
    const b = three.backend as { isWebGPUBackend?: boolean };
    this.backend = b.isWebGPUBackend === true ? 'webgpu' : 'webgl2';
  }

  /** `debug` liga timestamp queries (tempo de GPU no stats-gl); desligado em produção. */
  static async create(preset: QualityPreset, debug = false, container: HTMLElement = document.body): Promise<Renderer> {
    const three = new WebGPURenderer({
      antialias: preset.antialias,
      alpha: false,
      // No Windows o Chrome ignora a opção e avisa no console (crbug.com/369219127).
      ...(/Win/.test(navigator.userAgent) ? {} : { powerPreference: 'high-performance' as const }),
      trackTimestamp: debug,
    });
    await three.init();

    three.outputColorSpace = SRGBColorSpace;
    // Tone mapping final (D1). Com pós ligado, o RenderPipeline aplica no fim (PostFX).
    three.toneMapping = AgXToneMapping;
    three.shadowMap.enabled = preset.shadows;

    const canvas = three.domElement;
    canvas.classList.add('webgl');
    container.prepend(canvas);

    const r = new Renderer(three, preset);
    r.resize();
    window.addEventListener('resize', r.onResize);
    return r;
  }

  /** Câmera cujo aspect acompanha o resize. */
  setCamera(camera: PerspectiveCamera): void {
    this.camera = camera;
    this.resize();
  }

  /** Teto de DPR baixado em runtime pelo `FpsGovernor` (null = o do tier). */
  private dprCap: number | null = null;

  get dpr(): number {
    return Math.min(window.devicePixelRatio || 1, this.preset.maxDpr, this.dprCap ?? Infinity);
  }

  setDprCap(cap: number): void {
    this.dprCap = cap;
    this.resize();
  }

  resize(): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.three.setPixelRatio(this.dpr);
    this.three.setSize(w, h, false);
    if (this.camera) {
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
    }
  }

  dispose(): void {
    window.removeEventListener('resize', this.onResize);
    this.three.setAnimationLoop(null);
    this.three.dispose();
    this.three.domElement.remove();
  }
}
