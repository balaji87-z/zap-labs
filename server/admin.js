// Pure aggregation helpers for the instructor/admin overview (GET /api/admin/overview).
// Kept dependency-free so they unit-test without a DB or Docker; index.js does the fetching
// + role gating and feeds the raw rows/instances in.

// Summarize live lab instances: how many are running, per lab, plus the sanitized list.
function summarizeInstances(instances = []) {
  const running = instances.filter((i) => i.status === 'running');
  const perLab = {};
  for (const i of running) perLab[i.labId] = (perLab[i.labId] || 0) + 1;
  return { total: running.length, perLab, list: running };
}

// Aggregate `user_progress` rows into platform stats: distinct users, and per-lab completed /
// in-progress counts. `rows` = [{ user_id, lab_id, status, ... }].
function aggregateProgress(rows = []) {
  const users = new Set();
  const perLab = {};
  let completions = 0;
  for (const r of rows) {
    if (r.user_id != null) users.add(r.user_id);
    const L = (perLab[r.lab_id] ||= { completed: 0, inProgress: 0 });
    if (r.status === 'completed') { L.completed++; completions++; } else { L.inProgress++; }
  }
  return { totalUsers: users.size, totalCompletions: completions, perLab };
}

module.exports = { summarizeInstances, aggregateProgress };
