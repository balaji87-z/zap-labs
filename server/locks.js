// Keyed FIFO async mutex — serializes async critical sections per key. Two calls with the same
// key run in submission order, one at a time; different keys are independent. Keys self-GC when
// their chain drains. Used by the /submit control plane to serialize the per-(user,lab) progress
// read-modify-write so two concurrent level solves can't clobber each other (lost update).
//
// Single-process control plane, so an in-memory chain is correct; a horizontally-scaled deployment
// would move this to Postgres row locks / an RPC. Extracted from index.js for reuse + unit testing.
function makeKeyedMutex() {
  const chains = new Map(); // key -> promise that resolves when the current holder releases

  function run(key, fn) {
    const prev = chains.get(key) || Promise.resolve();
    let release;
    const gate = new Promise((r) => { release = r; }); // never rejects — settled in finally
    chains.set(key, gate);
    // Wait for the previous holder, then run fn. Release + GC once fn settles (success or failure)
    // so the promise this returns still rejects with fn's error while the chain keeps flowing.
    const result = prev.then(fn);
    const cleanup = () => {
      release();
      if (chains.get(key) === gate) chains.delete(key);
    };
    result.then(cleanup, cleanup);
    return result;
  }

  // Number of live keys — for tests/introspection (should drain to 0 when idle).
  run.size = () => chains.size;
  return run;
}

module.exports = { makeKeyedMutex };
