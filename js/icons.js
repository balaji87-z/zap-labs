// ================================================================
// ICON SET — one inline-SVG visual language (Lucide-style: 24×24 grid,
// currentColor stroke, 2px width, round caps) matching the sidebar nav.
// Replaces emoji used as structural icons: emoji render inconsistently
// per-platform and can't be themed via design tokens.
// Icons size to 1em so they inherit the surrounding text scale.
// ================================================================

const S = (body, { fill = 'none', sw = 2 } = {}) =>
  `<svg class="icon" viewBox="0 0 24 24" width="1em" height="1em" fill="${fill}" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;

// Vulnerability modules — keyed by MODULES id (js/labs-data.js).
const MODULE_ICONS = {
  auth:      S('<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>'),                                                     // lock
  sqli:      S('<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v6c0 1.7 3.6 3 8 3s8-1.3 8-3V5"/><path d="M4 11v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"/>'),   // database
  xss:       S('<path d="m15 8 4 4-4 4"/><path d="m9 16-4-4 4-4"/>'),                                                                                       // code
  idor:      S('<circle cx="8" cy="15" r="4"/><path d="m10.8 12.2 8-8"/><path d="m17 4 3 3"/><path d="m14 7 3 3"/>'),                                       // key
  upload:    S('<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="M12 15V3"/><path d="m7 8 5-5 5 5"/>'),                                        // upload
  traversal: S('<path d="M20 20a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-7l-2-2H4a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2Z"/><path d="m9 13 2 2 2-2"/>'),                      // folder tree
  cmdi:      S('<path d="m5 8 4 4-4 4"/><path d="M13 16h6"/>'),                                                                                             // terminal
  ssrf:      S('<circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3a15 15 0 0 1 0 18 15 15 0 0 1 0-18"/>'),                                   // globe
  jwt:       S('<path d="M4 8a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v1a2 2 0 0 0 0 6v1a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-1a2 2 0 0 0 0-6Z"/><path d="M12 7v10"/>'),    // ticket
  logic:     S('<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><path d="M10 6.5h4a2 2 0 0 1 2 2V14"/>'),  // workflow
};

// Achievement badges — keyed by badge id (SPA.renderBadges).
const BADGE_ICONS = {
  script_kiddie: S('<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4"/><circle cx="12" cy="12" r="1" fill="currentColor" stroke="none"/>'),                       // target
  hacker:        S('<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 7.7-1.5"/>'),                                                               // unlock
  elite:         S('<path d="M13 2 4.5 13H11l-1 9 9.5-12H13Z"/>', { fill: 'currentColor', sw: 1.5 }),                                                                        // bolt
  master:        S('<path d="M7 4h10v5a5 5 0 0 1-10 0Z"/><path d="M7 4H5a2 2 0 0 0 0 4h2"/><path d="M17 4h2a2 2 0 0 1 0 4h-2"/><path d="M12 14v4"/><path d="M8.5 21h7l-1-3h-5Z"/>'), // trophy
};

// Standalone glyphs used in status/labels.
const NAMED = {
  zap:    S('<path d="M13 2 4.5 13H11l-1 9 9.5-12H13Z"/>', { fill: 'currentColor', sw: 1.5 }),
  target: BADGE_ICONS.script_kiddie,
  trophy: BADGE_ICONS.master,
  medal:  S('<circle cx="12" cy="9" r="6"/><path d="M9 14.5 7.5 22 12 19.5 16.5 22 15 14.5"/>'),
  flame:  S('<path d="M12 3c.6 3 3 4.6 3.9 6.8A5 5 0 1 1 7 12c0-1 .4-1.9.9-2.5C9 11 10 11 10 11c-.5-2.6.6-6 2-8Z"/>', { fill: 'currentColor', sw: 1.5 }),
  lock:   S('<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>'),
  check:  S('<path d="M4 12l5 5L20 6"/>', { sw: 2.5 }),
  chevron: S('<path d="m9 18 6-6-6-6"/>'),
  server: S('<rect x="3" y="4" width="18" height="7" rx="1.5"/><rect x="3" y="13" width="18" height="7" rx="1.5"/><path d="M7 7.5h.01M7 16.5h.01"/>'),
  terminal: S('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 9 3 3-3 3"/><path d="M13 15h4"/>'),
  windows: S('<path d="M3 5.5 10.5 4v7.5H3Z"/><path d="M12.5 3.7 21 2.5v9h-8.5Z"/><path d="M3 12.5h7.5V20L3 18.5Z"/><path d="M12.5 12.5H21v9l-8.5-1.2Z"/>'),
  flag:   S('<path d="M4 21V4"/><path d="M4 4h11l-1.5 4H20l-1.5 4H4"/>'),
  shield: S('<path d="M12 3 5 6v5c0 4.5 3 7.5 7 9 4-1.5 7-4.5 7-9V6Z"/>'),
  crown:  S('<path d="M3 8l3.5 3L12 5l5.5 6L21 8l-2 10H5Z"/>'),
  star:   S('<path d="M12 3.5 14.6 9l6 .5-4.6 3.9 1.5 5.9L12 15.9 6.5 19.2 8 13.4 3.4 9.5l6-.5Z"/>', { fill: 'currentColor', sw: 1.2 }),
  bolt:   S('<path d="M13 2 4.5 13H11l-1 9 9.5-12H13Z"/>', { fill: 'currentColor', sw: 1.5 }),
  blood:  S('<path d="M12 3c.6 3 3 4.6 3.9 6.8A5 5 0 1 1 7 12c0-1 .4-1.9.9-2.5C9 11 10 11 10 11c-.5-2.6.6-6 2-8Z"/>', { fill: 'currentColor', sw: 1.5 }),
  clock:  S('<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>'),
  swords: S('<path d="M14.5 17.5 3 21"/><path d="M17 3l4.5 4.5"/><path d="M3 21l4.5-4.5"/><path d="M21 3l-4.5 4.5"/><path d="M21 3H17"/><path d="M21 3v4"/>'),
};

export function moduleIcon(id) { return MODULE_ICONS[id] || NAMED.target; }
export function badgeIcon(id) { return BADGE_ICONS[id] || NAMED.medal; }
export function icon(name) { return NAMED[name] || ''; }
