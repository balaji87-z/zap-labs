// Seasons — pure ISO-week helpers, no I/O (unit-testable). A "season" is one ISO
// week (Mon–Sun). The seasonal leaderboard accumulates points earned WITHIN the
// current season (server/achievements-store.js keeps a per-(season,user) tally),
// so it resets every week without touching lifetime points/score.

// ISO-8601 week number + week-year for a date (UTC). Weeks start Monday; week 1 is
// the week containing the first Thursday of the year.
function isoWeek(date) {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = d.getUTCDay() || 7;              // Sun=7
  d.setUTCDate(d.getUTCDate() + 4 - day);      // shift to the week's Thursday
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((d - yearStart) / 86400000 + 1) / 7);
  return { year: d.getUTCFullYear(), week };
}

// Stable season id like "2026-W30" (zero-padded week) — sorts lexically by time.
function seasonId(date = new Date()) {
  const { year, week } = isoWeek(date);
  return `${year}-W${String(week).padStart(2, '0')}`;
}

// The Monday 00:00:00 UTC that starts the ISO week containing `date`.
function weekStart(date) {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() - (day - 1));
  return d;
}

// { id, start, end } for the season containing `date` (end = next Monday, exclusive).
function currentSeason(date = new Date()) {
  const start = weekStart(date);
  const end = new Date(start);
  end.setUTCDate(end.getUTCDate() + 7);
  return { id: seasonId(date), start: start.toISOString(), end: end.toISOString() };
}

// Has the given season id already ended (i.e. it's before the current week)? Season ids
// are zero-padded and lexically sortable, so a plain string compare is chronological.
function hasEnded(id, date = new Date()) {
  return String(id) < seasonId(date);
}

// Which season ids are ready to settle: those with recorded scores that have ENDED and
// aren't already settled. Pure — the store feeds it the three id lists.
function settleableSeasons(scoredIds, settledIds, date = new Date()) {
  const settled = new Set(settledIds || []);
  const out = new Set();
  for (const id of scoredIds || []) if (id && hasEnded(id, date) && !settled.has(id)) out.add(id);
  return [...out].sort();
}

// The winner of a settled season from its score rows. Highest points wins; ties break to
// the EARLIEST to reach their total (updated_at), then user_id for determinism. Returns
// null if there are no rows or nobody scored above zero (an empty season pays nobody).
function pickWinner(rows) {
  const scored = (rows || []).filter((r) => (r.points || 0) > 0);
  if (!scored.length) return null;
  return [...scored].sort((a, b) => {
    if ((b.points || 0) !== (a.points || 0)) return (b.points || 0) - (a.points || 0);
    const at = String(a.updated_at || ''), bt = String(b.updated_at || '');
    if (at !== bt) return at < bt ? -1 : 1;                 // earlier reached the total
    return String(a.user_id) < String(b.user_id) ? -1 : 1;  // stable final tiebreak
  })[0];
}

module.exports = { isoWeek, seasonId, weekStart, currentSeason, hasEnded, settleableSeasons, pickWinner };
