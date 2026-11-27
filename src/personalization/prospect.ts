import emp from '../data/empreendimento.json';
import { tomDeDestaque } from './cor';

/**
 * Personalização por prospect (PLAN §2, M-15). Fonte única: `src/data/prospects.json`; o build (vite.config.ts) gera dela
 * um arquivo por slug — quem abre um link não enxerga a lista dos outros prospects:
 *   - `/p/<slug>/`            página estática com título, descrição e OG próprios (o robô do WhatsApp não roda JS) e o
 *                             prospect embutido em `<script id="prospect-data">` (nenhum fetch antes do site montar);
 *   - `/prospects/<slug>.json` lido pelo `?p=<slug>` (OG padrão; em dev o Vite serve do prospects.json).
 *
 * Formato: `{ "<slug>": { "nome": "Incorporadora XYZ", "logo": "logos/xyz.svg" | null, "destaque": "#1f6f5c" } }`
 *   - logo: opcional, relativo a `public/prospects/`
 *   - destaque: opcional, cor hex da marca; vira `--accent` (clareada até ler no fundo escuro) e `--accent-paper`
 *     (escurecida até ler no papel). Cor de marca escura sobre o site escuro sumia (M-2 só trocava o texto do botão).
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

export const DEFAULT_PROSPECT: Prospect = { slug: null, nome: emp.nome, logo: null, destaque: null };

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const LOGO_RE = /^[a-z0-9][a-z0-9_\-/]*\.(svg|png|webp|jpe?g)$/i;
const HEX_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const MAX_NOME = 60;
const FETCH_TIMEOUT_MS = 2000;

let atual: Prospect = DEFAULT_PROSPECT;
/** Prospect aplicado na página (o tour, que monta depois, lê daqui). */
export const prospectAtual = (): Prospect => atual;

/** `/p/<slug>/` (link com OG próprio) ou `?p=<slug>`. */
export function readSlug(search = location.search, path = location.pathname): string | null {
  const fromPath = /\/p\/([^/]+)\/?$/.exec(path)?.[1];
  const raw = (fromPath ?? new URLSearchParams(search).get('p') ?? '').trim().toLowerCase();
  return raw.length > 0 && raw.length <= 64 && SLUG_RE.test(raw) ? raw : null;
}

function validar(slug: string, data: Record<string, unknown> | null | undefined): Prospect | null {
  const nome = typeof data?.nome === 'string' ? data.nome.trim().slice(0, MAX_NOME) : '';
  if (!data || !nome) return null;
  const logo = typeof data.logo === 'string' && LOGO_RE.test(data.logo) && !data.logo.includes('..') ? data.logo : null;
  const destaque = typeof data.destaque === 'string' && HEX_RE.test(data.destaque) ? data.destaque : null;
  return { slug, nome, logo, destaque };
}

async function buscar(slug: string): Promise<Record<string, unknown> | null> {
  const inline = document.getElementById('prospect-data');
  if (inline?.textContent) {
    const d = JSON.parse(inline.textContent) as Record<string, unknown> & { slug?: string };
    if (d.slug === slug) return d;
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}prospects/${slug}.json`, { signal: ctrl.signal });
    // O fallback de SPA responde index.html (200) para arquivo inexistente: conferir o content-type.
    if (!res.ok || !(res.headers.get('content-type') ?? '').includes('json')) return null;
    return (await res.json()) as Record<string, unknown>;
  } finally {
    clearTimeout(timer);
  }
}

export async function loadProspect(): Promise<Prospect> {
  const slug = readSlug();
  if (!slug) return DEFAULT_PROSPECT;
  try {
    const p = validar(slug, await buscar(slug));
    if (p) return p;
    console.warn(`[prospect] "${slug}" não existe em prospects.json; usando padrão.`);
  } catch (e) {
    console.warn(`[prospect] "${slug}" não carregou (${String(e)}); usando padrão.`);
  }
  return DEFAULT_PROSPECT;
}

// ------------------------------------------------------------------------------------------------ DOM

/** Aplica o prospect ao DOM (texto via textContent, nunca innerHTML). */
export function applyProspect(p: Prospect, root: ParentNode = document): void {
  atual = p;
  const has = p.slug !== null;
  const html = document.documentElement;
  if (has) html.dataset.prospect = p.slug as string;
  else delete html.dataset.prospect;
  if (p.destaque) {
    html.style.setProperty('--accent', tomDeDestaque(p.destaque, 'escuro'));
    html.style.setProperty('--accent-paper', tomDeDestaque(p.destaque, 'papel'));
  } else {
    html.style.removeProperty('--accent');
    html.style.removeProperty('--accent-paper');
  }
  if (has && root === document) document.title = emp.seo.tituloProspect.replace('{nome}', p.nome);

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
