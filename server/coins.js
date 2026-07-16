// ZAP-coins economy — pure config + helpers, no I/O (unit-testable).
//
// Every registered user starts with STARTING_COINS. Solving a level pays out
// (low 10, medium 30, high 30). Buying a lab's full walkthrough costs
// WALKTHROUGH_COST — the deliberate friction so students practice instead of
// reading the solution first.

const STARTING_COINS = 200;
const WALKTHROUGH_COST = 50;

// Coins paid the FIRST time each level of a lab is solved.
const LEVEL_REWARD = { low: 10, medium: 20, high: 30 };

// Sum the reward for a set of newly-solved levels (see scoring.applySolve.newLevels).
function coinsForLevels(levels) {
  if (!Array.isArray(levels)) return 0;
  return levels.reduce((sum, l) => sum + (LEVEL_REWARD[l] || 0), 0);
}

module.exports = { STARTING_COINS, WALKTHROUGH_COST, LEVEL_REWARD, coinsForLevels };
