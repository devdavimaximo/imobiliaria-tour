/**
 * Personalização por prospect: `?p=slug` → entrada de `src/data/prospects.json` (fonte única, CLAUDE.md).
 *
 * Formato: `{ "<slug>": { "nome": "Incorporadora XYZ", "logo": "logos/xyz.svg" | null, "destaque": "#1f6f5c" } }`
 *   - logo: opcional, relativo a `public/prospects/`
 *   - destaque: opcional, cor hex → CSS var --accent
 * O JSON vai num chunk separado (import dinâmico), só baixado quando há `?p=`.
 *
 * No HTML:
 *   [data-prospect="nome"]  → recebe o nome
 *   [data-prospect="logo"]  → <img> recebe src/alt (fica oculto sem logo)
 *   [data-prospect-only]    → só aparece com prospect válido
 *   [data-prospect-none]    → só aparece sem prospect
 */

export interface Prospect {
  /** null = visita sem slug (ou slug inválido/inexistente). */
  slug: string | null;
  nome: string;
  logo: string | null;
  destaque: string | null;
}

export const DEFAULT_PROSPECT: Prospect = { slug: null, nome: 'Edifício Mirante', logo: null, destaque: null };

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const LOGO_RE = /^[a-z0-9][a-z0-9_\-/]*\.(svg|png|webp|jpe?g)$/i;
const HEX_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const MAX_NOME = 60;

export function readSlug(search = window.location.search): string | null {
  const raw = (new URLSearchParams(search).get('p') ?? '').trim().toLowerCase();
  return raw.length > 0 && raw.length <= 64 && SLUG_RE.test(raw) ? raw : null;
}

export async function loadProspect(search = window.location.search): Promise<Prospect> {
  const slug = readSlug(search);
  if (!slug) return DEFAULT_PROSPECT;
  const all = (await import('../data/prospects.json')).default as Record<string, Record<string, unknown> | undefined>;
  const data = Object.hasOwn(all, slug) ? all[slug] : undefined;
  const nome = typeof data?.nome === 'string' ? data.nome.trim().slice(0, MAX_NOME) : '';
  if (!data || !nome) {
    console.warn(`[prospect] "${slug}" não existe em prospects.json; usando padrão.`);
    return DEFAULT_PROSPECT;
  }
  const logo = typeof data.logo === 'string' && LOGO_RE.test(data.logo) && !data.logo.includes('..') ? data.logo : null;
  const destaque = typeof data.destaque === 'string' && HEX_RE.test(data.destaque) ? data.destaque : null;
  return { slug, nome, logo, destaque };
}

/** Aplica o prospect ao DOM (texto via textContent, nunca innerHTML). */
export function applyProspect(p: Prospect, root: ParentNode = document): void {
  const has = p.slug !== null;
  const html = document.documentElement;
  if (has) html.dataset.prospect = p.slug as string;
  else delete html.dataset.prospect;
  if (p.destaque) html.style.setProperty('--accent', p.destaque);
  else html.style.removeProperty('--accent');

  root.querySelectorAll<HTMLElement>('[data-prospect="nome"]').forEach((el) => (el.textContent = p.nome));
  root.querySelectorAll<HTMLImageElement>('img[data-prospect="logo"]').forEach((img) => {
    if (p.logo) {
      img.src = `${import.meta.env.BASE_URL}prospects/${p.logo}`;
      img.alt = p.nome;
      img.hidden = false;
    } else {
      img.removeAttribute('src');
      img.hidden = true;
    }
  });
  root.querySelectorAll<HTMLElement>('[data-prospect-only]').forEach((el) => (el.hidden = !has));
  root.querySelectorAll<HTMLElement>('[data-prospect-none]').forEach((el) => (el.hidden = has));
}
