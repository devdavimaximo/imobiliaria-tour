import type { Viewer } from '@photo-sphere-viewer/core';

/**
 * Giroscópio opcional no celular (PLAN §4.4, regra de ouro 7): "mova o celular para olhar".
 * Sem o gyroscope-plugin do PSV (regra de ouro 10: nada de dependência nova): lê o `deviceorientation` e converte
 * a direção da câmera traseira do aparelho em yaw/pitch. O pitch é absoluto (a gravidade é confiável); o yaw é
 * relativo — a primeira leitura (e cada vez que a pessoa solta o dedo depois de arrastar) amarra o rumo do aparelho
 * à direção que já está na tela, então ligar não dá pulo e o arraste continua valendo.
 */
type Leitura = { rumo: number; pitch: number };

export class Giroscopio {
  static suportado(): boolean {
    return typeof window !== 'undefined' && 'DeviceOrientationEvent' in window;
  }

  private offset: number | null = null;
  private ultima: Leitura | null = null;
  private raf = 0;
  private preso = false;
  private chegou = false;

  constructor(private viewer: Viewer) {}

  /** Liga (no iOS pede a permissão, por isso tem de vir de um toque). Resolve false se o aparelho não mandar leitura. */
  async ligar(): Promise<boolean> {
    const D = DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<'granted' | 'denied'> };
    if (typeof D.requestPermission === 'function') {
      try {
        if ((await D.requestPermission()) !== 'granted') return false;
      } catch {
        return false;
      }
    }
    addEventListener('deviceorientation', this.onOrient);
    // Desktop/emulador costumam ter o evento sem sensor: sem leitura válida em 1,5 s, desiste.
    for (let t = 0; t < 15 && !this.chegou; t++) await new Promise((r) => setTimeout(r, 100));
    return this.chegou;
  }

  /** Enquanto o dedo arrasta, o arraste manda; ao soltar, reamarra o rumo. */
  segurar(on: boolean): void {
    this.preso = on;
    if (!on) this.offset = null;
  }

  private onOrient = (e: DeviceOrientationEvent): void => {
    if (e.alpha === null || e.beta === null || e.gamma === null) return;
    this.chegou = true;
    const r = Math.PI / 180;
    const a = e.alpha * r, b = e.beta * r, g = e.gamma * r;
    // Direção da câmera traseira (-Z do aparelho) no referencial da Terra (x leste, y norte, z para cima),
    // com R = Rz(alpha)·Rx(beta)·Ry(gamma) da especificação do DeviceOrientation.
    const sa = Math.sin(a), ca = Math.cos(a), sb = Math.sin(b), cb = Math.cos(b), sg = Math.sin(g), cg = Math.cos(g);
    const vx = -sg * ca - cg * sb * sa;
    const vy = -sg * sa + cg * sb * ca;
    const vz = -cg * cb;
    this.ultima = { rumo: Math.atan2(vx, vy), pitch: Math.asin(Math.max(-1, Math.min(1, vz))) };
    if (!this.raf) this.raf = requestAnimationFrame(this.aplicar);
  };

  private aplicar = (): void => {
    this.raf = 0;
    const l = this.ultima;
    if (!l || this.preso) return;
    if (this.offset === null) this.offset = this.viewer.getPosition().yaw - l.rumo;
    this.viewer.rotate({ yaw: l.rumo + this.offset, pitch: l.pitch });
  };

  dispose(): void {
    removeEventListener('deviceorientation', this.onOrient);
    cancelAnimationFrame(this.raf);
    this.raf = 0;
  }
}
