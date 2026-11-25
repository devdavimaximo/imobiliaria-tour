import { gsap } from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';

/** Entrada editorial discreta dos títulos e blocos ao rolar. Sem movimento com prefers-reduced-motion. */
export function initReveal(): void {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  gsap.registerPlugin(ScrollTrigger);
  const items = gsap.utils.toArray<HTMLElement>('.sec .sec__title, .sec .sec__lede, .feat, .planta, .lz, .step, .pitch__title');
  for (const el of items) {
    gsap.from(el, {
      y: 28,
      opacity: 0,
      duration: 0.9,
      ease: 'power3.out',
      scrollTrigger: { trigger: el, start: 'top 88%', once: true },
    });
  }
}
