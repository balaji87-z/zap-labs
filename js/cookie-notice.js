// Lightweight storage notice. ZAP-LABS uses only essential/functional local storage (auth
// session + preferences) and no tracking cookies, so this is INFORMATIONAL, not a consent gate
// (essential storage is exempt from consent requirements). Dismissal is remembered in
// localStorage. Self-contained: injects its own styles so it works on any page.
(function () {
  var KEY = 'zaplabs_storage_notice_v1';
  try { if (localStorage.getItem(KEY) === '1') return; } catch (e) { return; } // no storage → nothing to disclose

  function inject() {
    if (document.getElementById('zapStorageNotice')) return;

    var style = document.createElement('style');
    // On the app shell the nav dock is pinned to the bottom (16px + 62px tall).
    // Clear it so the notice never covers the dock or the notification bell —
    // at its default z-index it would intercept every tap meant for them.
    // z: below the dock's stacking context (z 900, isolation:isolate): the
    // notification dropdown opens upward into the notice's area and must stay
    // tappable/scrollable above it. Off-app pages keep the near-MAXINT z.
    var onApp = !!document.getElementById('mainDock');
    var bottom = onApp
      ? 'calc(max(16px, env(safe-area-inset-bottom, 0px)) + 76px)'
      : 'max(16px, env(safe-area-inset-bottom, 0px))';
    var z = onApp ? '850' : '2147483000';
    style.textContent =
      '#zapStorageNotice{position:fixed;left:16px;right:16px;bottom:' + bottom + ';z-index:' + z + ';' +
      'max-width:720px;margin:0 auto;display:flex;align-items:center;gap:14px;flex-wrap:wrap;' +
      'background:#0a0e14;border:1px solid rgba(68,255,130,.35);border-radius:12px;' +
      'padding:12px 16px;box-shadow:0 10px 40px rgba(0,0,0,.5);' +
      'font-family:Inter,system-ui,-apple-system,Segoe UI,Roboto,sans-serif}' +
      '#zapStorageNotice p{margin:0;flex:1 1 300px;font-size:12.5px;line-height:1.5;color:rgba(230,237,243,.72)}' +
      '#zapStorageNotice a{color:rgb(68,255,130);text-decoration:none}' +
      '@media (hover:hover) and (pointer:fine){#zapStorageNotice a:hover{text-decoration:underline}}' +
      '#zapStorageNotice button{flex:0 0 auto;cursor:pointer;border:1px solid rgba(68,255,130,.5);' +
      'background:rgba(68,255,130,.12);color:rgb(68,255,130);font-weight:600;font-size:12.5px;' +
      'padding:8px 16px;min-height:32px;border-radius:8px;font-family:inherit;transition:background .15s;' +
      'touch-action:manipulation;user-select:none;-webkit-user-select:none}' +
      '@media (hover:hover) and (pointer:fine){#zapStorageNotice button:hover{background:rgba(68,255,130,.22)}}' +
      '#zapStorageNotice button:focus-visible{outline:none;box-shadow:0 0 0 2px #0a0e14,0 0 0 4px rgba(68,255,130,.5)}';
    document.head.appendChild(style);

    var bar = document.createElement('div');
    bar.id = 'zapStorageNotice';
    bar.setAttribute('role', 'note');

    var p = document.createElement('p');
    p.innerHTML = 'ZAP-LABS uses only <strong>essential</strong> local storage to keep you signed in ' +
      'and remember your preferences — no tracking or advertising cookies. ' +
      '<a href="privacy.html" target="_blank" rel="noopener">Learn more</a>.';

    var btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = 'Got it';
    btn.addEventListener('click', function () {
      try { localStorage.setItem(KEY, '1'); } catch (e) { /* ignore */ }
      bar.remove();
    });

    bar.appendChild(p);
    bar.appendChild(btn);
    document.body.appendChild(bar);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', inject);
  } else {
    inject();
  }
})();
