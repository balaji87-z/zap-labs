// Marquee (§4.3.6) — the CSS animation loops the track; JS just mirrors the
// content once so the 50% translation loop lines up, and pauses off-screen.
export function initMarquees(root = document) {
  root.querySelectorAll('.marquee').forEach((el) => {
    const track = el.querySelector('.marquee-track');
    if (!track || track.dataset.mirrored) return;
    track.innerHTML += track.innerHTML;
    track.dataset.mirrored = '1';
    if ('IntersectionObserver' in window) {
      const io = new IntersectionObserver((es) => {
        es.forEach((e) => { track.style.animationPlayState = e.isIntersecting ? '' : 'paused'; });
      });
      io.observe(el);
    }
  });
}
