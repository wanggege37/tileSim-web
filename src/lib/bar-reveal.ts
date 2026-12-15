import type { ObjectDirective } from "vue";

let observer: IntersectionObserver | undefined;

function reveal(entries: IntersectionObserverEntry[]) {
  let index = 0;
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    const fill = entry.target as HTMLElement;
    observer?.unobserve(fill);
    fill.style.setProperty("--bar-delay", Math.min(index++, 7) * 32 + "ms");
    fill.classList.replace("bar-waiting", "bar-revealed");
  }
}

// Observe the unscaled fill so off-screen and initially collapsed tables
// start their entrance on first exposure, without changing measured widths.
export const vBarReveal: ObjectDirective<HTMLElement> = {
  mounted(fill) {
    if (typeof IntersectionObserver === "undefined" || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches)
      return;
    observer ??= new IntersectionObserver(reveal);
    fill.classList.add("bar-waiting");
    observer.observe(fill);
  },
  beforeUnmount(fill) {
    observer?.unobserve(fill);
  },
};
