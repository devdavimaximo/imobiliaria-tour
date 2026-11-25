import { Vector3 } from 'three/webgpu';
import type { PerspectiveCamera } from 'three/webgpu';

/**
 * Câmera guiada pelo progresso global (0..1) por keyframes de `planta.json → camera`.
 * Posição e alvo seguem uma Catmull-Rom (uniforme) pelos keyframes; o easing vale por trecho
 * (do keyframe até o próximo). Função pura do progresso: rolar para cima desfaz (regra 2).
 */

export type Vec3Tuple = [number, number, number];
export type CameraEase = 'linear' | 'in' | 'out' | 'inOut';

export interface CameraKeyframe {
  /** Progresso global 0..1. */
  t: number;
  pos: Vec3Tuple;
  alvo: Vec3Tuple;
  /** FOV vertical (graus). Omitido = FOV base da câmera. */
  fov?: number;
  /** Easing do trecho que começa neste keyframe. Padrão: `inOut`. */
  ease?: CameraEase;
}

export const CAMERA_EASES: readonly CameraEase[] = ['linear', 'in', 'out', 'inOut'];
/**
 * Pós-V2: padrão `linear`. Com `inOut` em todo trecho a câmera parava em cada keyframe enquanto o scroll seguia
 * (a rolagem "prendia"). Pausas e arrancadas agora só onde o dado pede (`ease` explícito).
 */
export const DEFAULT_EASE: CameraEase = 'linear';

const EASE_FN: Record<CameraEase, (u: number) => number> = {
  linear: (u) => u,
  in: (u) => u * u,
  out: (u) => 1 - (1 - u) * (1 - u),
  inOut: (u) => u * u * (3 - 2 * u),
};

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * Catmull-Rom não uniforme no tempo (Hermite com tangentes por diferença centrada em `t`): a velocidade da câmera
 * é contínua de um trecho para o outro mesmo com keyframes desigualmente espaçados no scroll.
 */
function hermiteCR(p0: number, p1: number, p2: number, p3: number, t0: number, t1: number, t2: number, t3: number, u: number): number {
  const h = t2 - t1;
  const m1 = t2 > t0 ? ((p2 - p0) / (t2 - t0)) * h : p2 - p1;
  const m2 = t3 > t1 ? ((p3 - p1) / (t3 - t1)) * h : p2 - p1;
  const u2 = u * u;
  const u3 = u2 * u;
  return (2 * u3 - 3 * u2 + 1) * p1 + (u3 - 2 * u2 + u) * m1 + (-2 * u3 + 3 * u2) * p2 + (u3 - u2) * m2;
}

const isVec3 = (v: unknown): v is Vec3Tuple =>
  Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n));

/** Valida os keyframes vindos do JSON. Lança erro descritivo se algo estiver errado. */
export function parseCameraKeyframes(raw: unknown): CameraKeyframe[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new Error('[camera] keyframes ausentes');
  return raw.map((k: unknown, i): CameraKeyframe => {
    const o = k as Record<string, unknown>;
    if (typeof o.t !== 'number' || o.t < 0 || o.t > 1) throw new Error(`[camera] keyframe ${i}: t inválido`);
    if (!isVec3(o.pos) || !isVec3(o.alvo)) throw new Error(`[camera] keyframe ${i}: pos/alvo inválidos`);
    const kf: CameraKeyframe = { t: o.t, pos: [...o.pos], alvo: [...o.alvo] };
    if (typeof o.fov === 'number') kf.fov = o.fov;
    if (typeof o.ease === 'string' && (CAMERA_EASES as readonly string[]).includes(o.ease)) kf.ease = o.ease as CameraEase;
    return kf;
  });
}

export class CameraRig {
  readonly camera: PerspectiveCamera;
  /** Pose calculada no último update (o editor de debug lê daqui). */
  readonly position = new Vector3();
  readonly target = new Vector3();
  /** false = rig não mexe na câmera (câmera livre do editor). */
  enabled = true;
  readonly baseFov: number;
  private kf: CameraKeyframe[] = [];

  constructor(camera: PerspectiveCamera, keyframes: CameraKeyframe[]) {
    this.camera = camera;
    this.baseFov = camera.fov;
    this.setKeyframes(keyframes);
  }

  get keyframes(): readonly CameraKeyframe[] {
    return this.kf;
  }

  setKeyframes(keyframes: CameraKeyframe[]): void {
    if (keyframes.length === 0) throw new Error('[camera] precisa de ao menos 1 keyframe');
    this.kf = [...keyframes].sort((a, b) => a.t - b.t);
  }

  /** Amostra a curva em `progress`. Retorna o FOV. */
  sample(progress: number, outPos: Vector3, outTarget: Vector3): number {
    const k = this.kf;
    const n = k.length;
    const p = clamp01(progress);
    const first = k[0] as CameraKeyframe;
    const last = k[n - 1] as CameraKeyframe;

    if (n === 1 || p <= first.t) return this.setFrom(first, outPos, outTarget);
    if (p >= last.t) return this.setFrom(last, outPos, outTarget);

    let i = 0;
    while (i < n - 2 && p >= (k[i + 1] as CameraKeyframe).t) i++;
    const b = k[i] as CameraKeyframe;
    const c = k[i + 1] as CameraKeyframe;
    const a = k[Math.max(i - 1, 0)] as CameraKeyframe;
    const d = k[Math.min(i + 2, n - 1)] as CameraKeyframe;

    const span = c.t - b.t;
    const u = EASE_FN[b.ease ?? DEFAULT_EASE](span > 0 ? (p - b.t) / span : 1);

    for (let ax = 0; ax < 3; ax++) {
      outPos.setComponent(ax, hermiteCR(a.pos[ax]!, b.pos[ax]!, c.pos[ax]!, d.pos[ax]!, a.t, b.t, c.t, d.t, u));
      outTarget.setComponent(ax, hermiteCR(a.alvo[ax]!, b.alvo[ax]!, c.alvo[ax]!, d.alvo[ax]!, a.t, b.t, c.t, d.t, u));
    }
    const f0 = b.fov ?? this.baseFov;
    const f1 = c.fov ?? this.baseFov;
    return f0 + (f1 - f0) * u;
  }

  update(progress: number): void {
    if (!this.enabled) return;
    const fov = this.sample(progress, this.position, this.target);
    this.camera.position.copy(this.position);
    this.camera.lookAt(this.target);
    if (Math.abs(fov - this.camera.fov) > 1e-4) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }
  }

  private setFrom(kf: CameraKeyframe, outPos: Vector3, outTarget: Vector3): number {
    outPos.fromArray(kf.pos);
    outTarget.fromArray(kf.alvo);
    return kf.fov ?? this.baseFov;
  }
}
