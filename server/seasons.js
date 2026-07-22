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

module.exports = { isoWeek, seasonId, weekStart, currentSeason };
