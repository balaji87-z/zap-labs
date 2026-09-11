// Mastery Levels — pure function to compute per-lab mastery tier.
// No I/O; deterministic from solve metadata.

/**
 * Compute mastery tier for a completed lab.
 * @param {Object} ctx
 * @param {number} ctx.timeTaken - seconds from first_started to completed_at
 * @param {number} ctx.hintsUsed - number of hints consumed
 * @param {string} ctx.difficulty - the difficulty level solved ('low'/'medium'/'high')
 * @param {boolean} ctx.allLevelsSolved - true when all 3 levels are done
 * @returns {'gold'|'silver'|'bronze'|null}
 */
function computeMastery({ timeTaken, hintsUsed, difficulty, allLevelsSolved }) {
  if (!allLevelsSolved) return null;

  const t = timeTaken || Infinity;
  const h = hintsUsed || 0;

  // Gold: fast + no hints, OR medium difficulty completed quickly with no hints
  if ((t <= 300 && h === 0) || (t <= 600 && h === 0 && difficulty === 'easy')) return 'gold';

  // Silver: moderate time + few hints, or slower but no hints
  if ((t <= 600 && h <= 1) || (t <= 900 && h === 0)) return 'silver';

  // Bronze: completed (default)
  return 'bronze';
}

module.exports = { computeMastery };
