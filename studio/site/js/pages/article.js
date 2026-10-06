/* Journal article behavior (P5d §7.4) — sticky TOC with scroll-spy, code
   copy buttons, share-row copy link, prompt-CTA tracking. The progress
   ribbon is chrome.js's global one. Idempotent per Barba visit. */
const REDUCED = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export function init(container) {
  if (container.dataset.artMounted) return;
  container.dataset.artMounted = '1';

  /* ── TOC scroll-spy ── */
  const links = [...container.querySelectorAll('.art-toc a[data-toc]')];
  const sections = links
    .map((a) => container.querySelector('#' + a.dataset.toc))
    .filter(Boolean);
  if (links.length && sections.length && 'IntersectionObserver' in window) {
    const setCurrent = (id) => {
      links.forEach((a) => {
        const on = a.dataset.toc === id;
        if (on) a.setAttribute('aria-current', 'true');
        else a.removeAttribute('aria-current');
      });
    };
    // Reading-line algorithm: the current section is the LAST one whose top
    // has crossed the line (~1/3 viewport; Lenis lands anchored sections a
    // little lower than scroll-margin promises, so a fixed 120px line
    // under-reads). Picking an intersecting entry directly lets the previous
    // section win while it still peeks into the band.
    const pick = () => {
      const line = Math.min(320, Math.max(140, window.innerHeight * 0.35));
      let currentId = sections[0].id;
      for (const s of sections) {
        if (s.getBoundingClientRect().top <= line) currentId = s.id;
      }
      setCurrent(currentId);
    };
    const spy = new IntersectionObserver(() => pick(), { rootMargin: '-84px 0px -35% 0px', threshold: [0, 1] });
    sections.forEach((s) => spy.observe(s));
    pick();
  }

  /* ── code copy ── */
  container.querySelectorAll('[data-copy]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const code = btn.closest('.code-block')?.querySelector('code');
      if (!code) return;
      try {
        await navigator.clipboard.writeText(code.textContent);
        btn.textContent = 'Copied';
        btn.classList.add('copied');
        setTimeout(() => { btn.textContent = 'Copy'; btn.classList.remove('copied'); }, 1600);
        window.zsTrack && window.zsTrack('journal_code_copy', {});
      } catch { /* clipboard blocked — leave the button as-is */ }
    });
  });

  /* ── share row ── */
  const status = container.querySelector('[data-share-status]');
  const copyBtn = container.querySelector('[data-share="copy"]');
  if (copyBtn) {
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(location.href);
        if (status) {
          status.textContent = 'Link copied';
          setTimeout(() => { status.textContent = ''; }, 1800);
        }
        window.zsTrack && window.zsTrack('journal_share', { kind: 'copy' });
      } catch {
        if (status) status.textContent = 'Copy failed — select the address bar';
      }
    });
  }

  /* ── prompt CTA (studio handoff is delegated; this is analytics) ── */
  container.querySelector('.prompt-cta a[data-studio-link]')?.addEventListener('click', () => {
    window.zsTrack && window.zsTrack('journal_prompt_open', { slug: location.pathname });
  });
  if (!REDUCED()) {
    const hero = container.querySelector('.art-hero');
    if (hero) hero.classList.add('art-hero-in');
  }
}
