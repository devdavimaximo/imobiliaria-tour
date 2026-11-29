/**
 * Pôster do tour (M-16): o mesmo `preview.jpg` borrado do nó (o primeiro nível que o PSV mostra), reprojetado em
 * perspectiva na direção e no campo de visão iniciais, num canvas 2D pequeno esticado na tela. Aparece em poucos ms
 * depois do clique, enquanto o PSV cria o contexto WebGL e compila o shader (≈ 0,4 s no desktop, ≈ 0,6 s no celular),
 * e some num crossfade quando o PSV desenha o mesmo preview por baixo: mesma imagem, mesma projeção, sem pulo.
 * Orçamento do CLAUDE.md ("primeiro panorama visível < 400 ms / < 800 ms") e §5 ("preview borrado imediato").
 *
 * Convenções do PSV: yaw 0 = centro do equirretangular, positivo para a direita; pitch positivo para cima; `fov` é o
 * vertical.
 */
export function desenharPoster(img: HTMLImageElement, yaw: number, pitch: number, fovV: number, aspect: number): HTMLCanvasElement | null {
  const sw = img.naturalWidth, sh = img.naturalHeight;
  if (!sw || !sh) return null;
  const src = document.createElement('canvas');
  src.width = sw;
  src.height = sh;
  const sctx = src.getContext('2d', { willReadFrequently: true });
  if (!sctx) return null;
  sctx.drawImage(img, 0, 0);
  const s = sctx.getImageData(0, 0, sw, sh).data;

  // O preview é borrado (1024 px na volta toda): ~1/4 dele cabe na tela, então 240 px de largura bastam.
  const W = aspect >= 1 ? 240 : Math.round(240 * aspect * 1.6);
  const H = Math.max(1, Math.round(W / aspect));
  const out = document.createElement('canvas');
  out.width = W;
  out.height = H;
  const octx = out.getContext('2d');
  if (!octx) return null;
  const dst = octx.createImageData(W, H);
  const d = dst.data;
  const tv = Math.tan(fovV / 2), th = tv * aspect;
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  const TAU = Math.PI * 2;
  let i = 0;
  for (let py = 0; py < H; py++) {
    const y = (1 - (2 * (py + 0.5)) / H) * tv;
    // Inclinação (pitch) em torno do eixo x; o raio sai em z = 1 antes de girar.
    const y2 = y * cp + sp, z2 = -y * sp + cp;
    for (let px = 0; px < W; px++, i += 4) {
      const x = ((2 * (px + 0.5)) / W - 1) * th;
      const lon = yaw + Math.atan2(x, z2);
      const lat = Math.atan2(y2, Math.hypot(x, z2));
      let u = 0.5 + lon / TAU;
      u -= Math.floor(u);
      const sx = Math.min(sw - 1, (u * sw) | 0);
      const sy = Math.min(sh - 1, Math.max(0, ((0.5 - lat / Math.PI) * sh) | 0));
      const j = (sy * sw + sx) * 4;
      d[i] = s[j]!;
      d[i + 1] = s[j + 1]!;
      d[i + 2] = s[j + 2]!;
      d[i + 3] = 255;
    }
  }
  octx.putImageData(dst, 0, 0);
  out.className = 'tour__poster';
  out.setAttribute('aria-hidden', 'true');
  return out;
}
