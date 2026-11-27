import { LinearMipmapLinearFilter, MeshBasicNodeMaterial, NearestFilter, NoColorSpace, SRGBColorSpace, TextureLoader } from 'three/webgpu';
import type { Material, Texture } from 'three/webgpu';
import { abs, cameraPosition, color, dot, float, max, mix, normalWorld, positionWorld, pow, reflect, select, smoothstep, texture, vec2, vec3, vec4 } from 'three/tsl';
import type { Node } from 'three/webgpu';
import bake from '../data/bake.json';
import { GROUND, bakeLayout, sceneHash, type BakeLayout, type BakeView, type TowerMat } from './geometry';
import { ALBEDO, GAIN, LIGHT, SUN_DIR } from './light';
import { guardaMaterial } from './TowerBuilder';
import { comLaje, comVidro } from './overlay';

type N = Node<'vec3'> | Node;

/**
 * Luz assada da torre (npm run bake) aplicada por projeção: cada face lê a irradiância da vista ortográfica
 * do seu eixo (atlas `luz`), se for a superfície mais próxima naquela vista (atlas `prof`); senão, luz ambiente
 * de reserva. Cor = albedo × irradiância × GAIN. Vidro e água somam o reflexo do céu (Fresnel).
 * Sem iluminação em tempo real nem shadow map na torre: o custo é 2 leituras de textura por pixel.
 */
export interface BakedSet {
  tower: Record<TowerMat, Material>;
  ground: Material;
  dispose(): void;
}

/** O bake só vale se a geometria e a luz atuais forem as mesmas do bake. */
export function bakeIsValid(): boolean {
  const meta = bake as { hash: string | null };
  if (!meta.hash) return false;
  const hash = sceneHash({ LIGHT, SUN_DIR, ALBEDO, layout: bakeLayout() });
  if (hash !== meta.hash) {
    console.warn(`[mirante] bake desatualizado (${meta.hash} ≠ ${hash}): rode npm run bake. Usando luz em tempo real.`);
    return false;
  }
  return true;
}

const sky = (y: Node<'float'>) => {
  const low = mix(color(LIGHT.skyGround), color(LIGHT.skyHorizon), smoothstep(-0.25, 0, y));
  return mix(low, color('#7d8fa6'), smoothstep(0.02, 0.6, y));
};

export async function loadBaked(low: boolean): Promise<BakedSet> {
  const loader = new TextureLoader();
  const base = `${import.meta.env.BASE_URL}textures/torre/`;
  const [luz, prof, chao] = await Promise.all([
    loader.loadAsync(`${base}${low ? 'luz_low' : 'luz'}.webp`),
    loader.loadAsync(`${base}prof.png`),
    loader.loadAsync(`${base}${low ? 'chao_low' : 'chao'}.webp`),
  ]);
  luz.colorSpace = SRGBColorSpace;
  luz.minFilter = LinearMipmapLinearFilter;
  luz.anisotropy = 4;
  prof.colorSpace = NoColorSpace;
  prof.minFilter = prof.magFilter = NearestFilter;
  prof.generateMipmaps = false;
  chao.colorSpace = SRGBColorSpace;
  chao.anisotropy = 8;
  const textures: Texture[] = [luz, prof, chao];

  const layout = (bake as unknown as { layout: BakeLayout }).layout;
  const n = normalWorld;
  const p = positionWorld;
  // Coordenadas de cada vista: (u, v no atlas, profundidade do fragmento 0..1, tolerância 0..1).
  const viewCoord = (v: BakeView) => {
    const lu = dot(p, vec3(...v.u)).sub(v.u0).div(v.u1 - v.u0);
    const lv = dot(p, vec3(...v.v)).sub(v.v0).div(v.v1 - v.v0);
    const span = v.s1 - v.s0;
    return vec4(
      lu.mul(v.w).add(v.x).div(layout.width),
      float(1).sub(float(1).sub(lv).mul(v.h).add(v.y).div(layout.height)),
      dot(p, vec3(...v.d)).sub(v.s0).div(span),
      Math.max(0.45, (2.5 * span) / 255) / span,
    );
  };
  const V = Object.fromEntries(layout.views.map((v) => [v.id, viewCoord(v)])) as Record<string, ReturnType<typeof viewCoord>>;
  const ax = abs(n);
  const coord = select(
    ax.x.greaterThan(0.5),
    select(n.x.greaterThan(0), V.px!, V.nx!),
    select(ax.y.greaterThan(0.5), select(n.y.greaterThan(0), V.py!, V.ny!), select(n.z.greaterThan(0), V.pz!, V.nz!)),
  );
  const uv = vec2(coord.x, coord.y);
  const stored = texture(prof, uv).r;
  const visible = coord.z.greaterThanEqual(stored.sub(coord.w));
  // Reserva: faces escondidas na vista do seu eixo (pisos e tetos das sacadas intermediárias, fundo de brise).
  const ambient = mix(color('#4a3a2c'), color('#3e4048'), n.y.mul(0.5).add(0.5)).mul(0.5);
  const irr = select(visible, texture(luz, uv).rgb, ambient);

  const diffuse = (hex: string) => irr.mul(color(hex)).mul(GAIN);
  const viewDir = p.sub(cameraPosition).normalize();
  const fresnel = (f0: number) => float(f0).add(float(1 - f0).mul(pow(float(1).sub(abs(dot(viewDir, n))), 5)));
  const glossy = (hex: string, f0: number, diffuseK: number): N => {
    const r = reflect(viewDir, n);
    // O reflexo apaga nas faces sombreadas pela sacada de cima (rebatimento menor do céu).
    const shade = select(visible, float(1), float(0.55));
    const refl = sky(r.y).mul(shade);
    return mix(diffuse(hex).mul(diffuseK), refl, max(fresnel(f0), 0.07));
  };

  const mat = (node: N, name: string) => {
    const m = new MeshBasicNodeMaterial();
    m.colorNode = node as Node<'vec3'>;
    m.name = name;
    return m;
  };
  const tower: Record<TowerMat, Material> = {
    concreto: mat(diffuse(ALBEDO.concreto), 'concreto'),
    // Vidro e laje levam o destaque do espelho de vendas (overlay.ts; desligado no hero).
    laje: mat(comLaje(diffuse(ALBEDO.laje)), 'laje'),
    vidro: mat(comVidro(glossy(ALBEDO.vidro, 0.04, 0.45) as Node), 'vidro'),
    caixilho: mat(diffuse(ALBEDO.caixilho), 'caixilho'),
    madeira: mat(diffuse(ALBEDO.madeira), 'madeira'),
    guarda: guardaMaterial(),
    agua: mat(glossy(ALBEDO.agua, 0.04, 0.8), 'agua'),
  };

  const g0x = GROUND.cx - GROUND.size / 2, g0z = GROUND.cz - GROUND.size / 2;
  const guv = vec2(p.x.sub(g0x).div(GROUND.size), float(1).sub(p.z.sub(g0z).div(GROUND.size)));
  const ground = mat(texture(chao, guv).rgb.mul(color(ALBEDO.chao)).mul(GAIN), 'chao');

  return {
    tower,
    ground,
    dispose() {
      for (const t of textures) t.dispose();
      ground.dispose();
    },
  };
}
