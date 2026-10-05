// Publish celebration burst — mo.js (user-requested microinteraction layer).
// Lazy-loaded via dynamic import so the editor boot bundle never pays for it;
// Vite emits it as a separate chunk fetched only on first publish.
const COLORS = ['#C2410C', '#D94F3D', '#2F7D6B', '#2F6FB5'];

export async function fireBurst(x: number, y: number): Promise<void> {
  if (typeof window === 'undefined') return;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  try {
    const mod: any = await import('@mojs/core');
    const M = mod?.default?.Burst ? mod.default : mod;
    const burst = new M.Burst({
      left: x,
      top: y,
      radius: { 4: 46 },
      count: 12,
      children: {
        shape: ['circle', 'rect'],
        fill: COLORS,
        radius: { 3: 0 },
        scale: { 1: 0.3 },
        pathScale: 'rand(0.5,1)',
        degreeShift: 'rand(-90,90)',
        duration: 500,
        delay: 'stagger(0, 14)',
        easing: 'quad.out',
      },
    });
    burst.play();
  } catch {
    /* celebratory only — never surface */
  }
}
