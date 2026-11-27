/**
 * Cor de destaque do prospect (M-15): módulo puro (sem DOM nem JSON) para o site e o OG do build usarem a mesma conta.
 */

type RGB = [number, number, number];
const hexRgb = (hex: string): RGB => {
  const h = hex.length === 4 ? hex.replace(/^#(.)(.)(.)$/, '#$1$1$2$2$3$3') : hex;
  return [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) as RGB;
};
const lum = ([r, g, b]: RGB) => {
  const f = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};
const contraste = (a: RGB, b: RGB) => {
  const [x, y] = [lum(a), lum(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};
function hsl([r, g, b]: RGB): RGB {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, s, l];
}
function rgb([h, s, l]: RGB): RGB {
  if (s === 0) return [l, l, l];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const t = (x: number) => {
    const k = (x + 1) % 1;
    return k < 1 / 6 ? p + (q - p) * 6 * k : k < 1 / 2 ? q : k < 2 / 3 ? p + (q - p) * (2 / 3 - k) * 6 : p;
  };
  return [t(h + 1 / 3), t(h), t(h - 1 / 3)];
}
const toHex = (c: RGB) => `#${c.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0')).join('')}`;

const FUNDO = hexRgb('#14161a');
const TEXTO_SOBRE = hexRgb('#17130c'); // texto escuro dos botões sólidos
const PAPEL = hexRgb('#eeeae3');

/**
 * Mesmo matiz da marca, só a luminosidade anda: 'escuro' clareia até ler (≥ 4,8:1) no fundo do site e sob o texto
 * escuro dos botões; 'papel' escurece até ler (≥ 5:1) no papel da quarta parede. Exportada para o OG do build.
 */
export function tomDeDestaque(hex: string, onde: 'escuro' | 'papel'): string {
  const [h, s, l0] = hsl(hexRgb(hex));
  const ok = (c: RGB) => (onde === 'escuro' ? contraste(c, FUNDO) >= 4.8 && contraste(c, TEXTO_SOBRE) >= 4.8 : contraste(c, PAPEL) >= 5);
  for (let i = 0; i <= 100; i++) {
    const l = onde === 'escuro' ? l0 + (1 - l0) * (i / 100) : l0 * (1 - i / 100);
    const c = rgb([h, s, l]);
    if (ok(c)) return toHex(c);
  }
  return onde === 'escuro' ? '#f2efe9' : '#1b1d21';
}
