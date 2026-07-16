// Rail deck: DOM controller — rail dots, HUD panel, keyboard nav.
// Camera scroll is handled directly by DeckScene (three-bg.js).

export class DashboardDeck {
  constructor(container) {
    this.container = container;
    this.reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.navEls = [...container.querySelectorAll('[data-nav]')];
    this.activeIdx = -1;
    this.bgScene = null;
    this.hudEl = null;
    this.rail = null;
  }

  init(bgScene) {
    this.bgScene = bgScene;
    this.buildRail();
    // HUD panel intentionally not built: the waypoint popup read as an
    // unwanted scroll toast. updateHUD() is now a no-op guarded by this.hudEl.
  }

  refresh() {
    this.navEls = [...this.container.querySelectorAll('[data-nav]')];
  }

  buildRail() {
    this.rail = document.createElement('nav');
    this.rail.className = 'deck-rail';
    this.rail.setAttribute('aria-label', 'Page sections');
    this.rail.innerHTML = this.navEls
      .map((s, i) => `<button class="rail-dot" data-i="${i}" aria-label="Jump to ${s.dataset.nav}"><span>${s.dataset.nav}</span></button>`)
      .join('');
    document.body.appendChild(this.rail);
    this.dots = [...this.rail.querySelectorAll('.rail-dot')];

    // Click / Enter / Space: scroll the matching section into view. Because
    // the background camera is scroll-driven (SPA.setupRailScroll), this also
    // dollies the flythrough to that waypoint — the rail is real navigation.
    this.rail.addEventListener('click', (e) => {
      const dot = e.target.closest('.rail-dot');
      if (!dot) return;
      this.navEls[+dot.dataset.i]?.scrollIntoView({
        behavior: this.reduced ? 'auto' : 'smooth',
        block: 'start',
      });
    });

    // Active dot tracks whichever section sits nearest the viewport centre as
    // the page scrolls, so the rail always shows where the camera is.
    this.observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) this.setActive(this.navEls.indexOf(entry.target));
      });
    }, { rootMargin: '-45% 0px -45% 0px', threshold: 0 });
    this.navEls.forEach((s) => this.observer.observe(s));
  }

  setActive(idx) {
    if (idx < 0 || idx === this.activeIdx) return;
    this.activeIdx = idx;
    this.dots.forEach((d, i) => {
      const on = i === idx;
      d.classList.toggle('active', on);
      if (on) d.setAttribute('aria-current', 'true');
      else d.removeAttribute('aria-current');
    });
  }

  buildHUD() {
    this.hudEl = document.createElement('div');
    this.hudEl.className = 'rail-hud';
    this.hudEl.setAttribute('role', 'status');
    this.hudEl.setAttribute('aria-live', 'polite');
    this.hudEl.innerHTML = `
      <div class="rail-hud-label"></div>
      <div class="rail-hud-meta"></div>
    `;
    document.body.appendChild(this.hudEl);
  }

  updateHUD(info) {
    if (!this.hudEl) return;
    const label = this.hudEl.querySelector('.rail-hud-label');
    const meta = this.hudEl.querySelector('.rail-hud-meta');
    if (info) {
      label.textContent = info.name || '';
      meta.textContent = [info.module, info.difficulty].filter(Boolean).join(' // ');
      this.hudEl.classList.add('visible');
    } else {
      this.hudEl.classList.remove('visible');
    }
  }

  destroy() {
    this.observer?.disconnect();
    this.observer = null;
    this.rail?.remove();
    this.rail = null;
    this.hudEl?.remove();
    this.hudEl = null;
    this.bgScene = null;
  }
}
