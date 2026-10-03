// One import map entry pulls the whole motion kit: data-attribute driven,
// every effect is reduced-motion-safe and idempotent.
export { initTraces } from './trace.js';
export { initSplits } from './split.js';
export { initScrambles } from './scramble.js';
export { initCounters } from './counter.js';
export { initMagnetic } from './magnetic.js';
export { initCursor } from './cursor.js';
export { initMarquees } from './marquee.js';

import { initTraces } from './trace.js';
import { initSplits } from './split.js';
import { initScrambles } from './scramble.js';
import { initCounters } from './counter.js';
import { initMagnetic } from './magnetic.js';
import { initCursor } from './cursor.js';
import { initMarquees } from './marquee.js';

export function initMotion(root = document) {
  const cursorTeardown = initCursor(root);
  initTraces(root);
  initSplits(root);
  initScrambles(root);
  initCounters(root);
  initMagnetic(root);
  initMarquees(root);
  return () => { cursorTeardown(); };
}
