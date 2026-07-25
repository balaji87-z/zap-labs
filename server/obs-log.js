// Structured, dependency-free event log. Emits one JSON object per line (JSONL) so
// operational events (lab launches, background-launch failures, reaper evictions) are
// greppable and machine-parseable — unlike free-text console.log. Human boot banners
// stay on console.log; this is for the lifecycle events you'd want to query after an
// incident (the ERR_NETWORK_CHANGED investigation had no server trace to go on).
//
// Level goes to the matching stream so `node server/index.js 2>errors.log` still splits
// cleanly. Set LOG_STRUCTURED=off to silence (e.g. noisy test runs).
const ENABLED = process.env.LOG_STRUCTURED !== 'off';

function emit(stream, level, event, fields) {
  if (!ENABLED) return;
  // Reserved keys (t/level/event) go LAST so a caller field can never clobber them
  // (e.g. a lab's `level: 'low'` must not overwrite the log level).
  const reserved = { t: new Date().toISOString(), level, event };
  let line;
  try {
    line = JSON.stringify({ ...fields, ...reserved });
  } catch {
    line = JSON.stringify({ ...reserved, err: 'unserializable fields' });
  }
  stream.write(line + '\n');
}

module.exports = {
  info: (event, fields) => emit(process.stdout, 'info', event, fields),
  warn: (event, fields) => emit(process.stderr, 'warn', event, fields),
  error: (event, fields) => emit(process.stderr, 'error', event, fields),
};
