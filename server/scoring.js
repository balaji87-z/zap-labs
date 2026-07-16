// Per-level lab scoring — pure functions, no I/O, so they can be unit-tested.
// Each lab has three levels; low/medium are worth 3 points each and high is the
// remainder so the three sum to the lab's full points. A lab is "completed" only
// once all three are solved (any order).

const LEVELS = ['low', 'medium', 'high'];

function levelPoints(level, total) {
  if (level === 'low' || level === 'medium') return 3;
  if (level === 'high') return Math.max(0, total - 6);
  return 0;
}

/**
 * Merge a newly-solved level into a user's existing progress row for a lab.
 *
 * @param {object} row       existing DB row (or null): { levels?: string[], score?: number, status?: string }
 * @param {string|null} solvedLevel  the level just solved (from the live instance);
 *                                    null = a static single-flag lab → full completion
 * @param {number} totalPoints       the lab's full point value
 * @returns {{levels:string[], score:number, status:string, labCompleted:boolean,
 *            awarded:number, already:boolean, level:string, remaining:string[]}}
 */
function applySolve(row, solvedLevel, totalPoints) {
  const done = new Set(Array.isArray(row?.levels) ? row.levels : []);
  // A pre-per-level "completed" row (no levels recorded) counts as all done.
  if (row?.status === 'completed' && done.size === 0) LEVELS.forEach((l) => done.add(l));
  const before = new Set(done); // levels already credited before this solve

  const oldScore = row?.score || 0;
  let level = solvedLevel;
  if (!level) { LEVELS.forEach((l) => done.add(l)); level = 'high'; } // static lab → full completion
  else done.add(level);

  const levels = LEVELS.filter((l) => done.has(l));
  const score = levels.reduce((s, l) => s + levelPoints(l, totalPoints), 0);
  const labCompleted = LEVELS.every((l) => done.has(l));
  const awarded = Math.max(0, score - oldScore);
  // Levels newly credited by THIS call (empty on a repeat) — drives coin awards so a
  // re-solve never pays out twice.
  const newLevels = LEVELS.filter((l) => done.has(l) && !before.has(l));

  return {
    levels,
    score,
    status: labCompleted ? 'completed' : 'in_progress',
    labCompleted,
    awarded,
    already: awarded === 0,
    level,
    newLevels,
    remaining: LEVELS.filter((l) => !done.has(l)),
  };
}

module.exports = { LEVELS, levelPoints, applySolve };
