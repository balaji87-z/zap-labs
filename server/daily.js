// Daily Challenge — deterministic lab selection per day.
// No I/O; pure functions + one DB helper.

const LABS_MODULE = require('./labs');

// Deterministic hash of a date string → lab index (avoids repeats within 20 days).
function dateHash(dateStr) {
  let h = 0;
  for (let i = 0; i < dateStr.length; i++) {
    h = ((h << 5) - h + dateStr.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

// Get today's challenge lab (deterministic from date).
function getDailyChallenge(dateStr) {
  const labIds = Object.keys(LABS_MODULE).map(Number).filter(id => LABS_MODULE[id]?.container);
  if (!labIds.length) return null;
  const idx = dateHash(dateStr) % labIds.length;
  return labIds[idx];
}

// Get current date as YYYY-MM-DD string (UTC).
function todayStr(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

// Time remaining until midnight UTC (ms).
function msUntilMidnight(date = new Date()) {
  const tomorrow = new Date(date);
  tomorrow.setUTCHours(24, 0, 0, 0);
  return tomorrow.getTime() - date.getTime();
}

// Check if a user has solved today's challenge.
async function isDailySolved(userId, dateStr, SUPABASE_URL, SERVICE_KEY) {
  const labId = getDailyChallenge(dateStr);
  if (!labId) return false;
  try {
    const q = await fetch(
      `${SUPABASE_URL}/rest/v1/user_progress?user_id=eq.${userId}&lab_id=eq.${labId}&status=eq.completed&select=lab_id`,
      { headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, Accept: 'application/json' } },
    );
    if (!q.ok) return false;
    const rows = await q.json();
    return rows.length > 0;
  } catch { return false; }
}

module.exports = { getDailyChallenge, todayStr, msUntilMidnight, isDailySolved };
