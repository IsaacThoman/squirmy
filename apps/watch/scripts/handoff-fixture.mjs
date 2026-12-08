// Preload with node --import when running the demo stack's second-device.mjs.
// The device's real Connect client, socket and playback descriptor stay in the test.
import { existsSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const mode = process.env.SQUIRMY_HANDOFF_FIXTURE;
if (!['reject', 'stall', 'slow', 'disconnect', 'source'].includes(mode)) throw new Error('Set SQUIRMY_HANDOFF_FIXTURE to reject, stall, slow, disconnect or source.');
/** How long the `slow` receiver takes to get each song ready. */
const slowMs = Number(process.env.SQUIRMY_HANDOFF_SLOW_MS ?? 6000);
const trace = process.env.SQUIRMY_HANDOFF_TRACE;
const drop = process.env.SQUIRMY_HANDOFF_DROP_FILE;
if (mode === 'source' && !trace) throw new Error('Set SQUIRMY_HANDOFF_TRACE to a file for the source engine sample.');
const repo = path.resolve(process.env.SQUIRMY_REPO ?? fileURLToPath(new URL('../../../', import.meta.url)));
const { FakeEngine } = await import(pathToFileURL(path.join(repo, 'packages/client-core/dist/index.js')).href);
const load = FakeEngine.prototype.load;
let tracing = false;
FakeEngine.prototype.load = function (request) {
  if (mode === 'source') {
    if (!tracing) {
      tracing = true;
      setInterval(() => {
        if (drop && existsSync(drop)) process.kill(process.pid, 'SIGKILL');
        const status = this.getStatus();
        const interruptions = this.calls.filter(([method]) => method === 'stop' || method === 'pause').length;
        writeFileSync(trace + '.tmp', JSON.stringify({ ...status, at: Date.now(), interruptions }));
        renameSync(trace + '.tmp', trace);
      }, 100).unref();
    }
    return load.call(this, request);
  }
  if (mode === 'disconnect') {
    // Disconnect after receiving a targeted preparation, before confirming it.
    console.info('Disconnecting after receipt of the handoff');
    process.kill(process.pid, 'SIGKILL');
    return;
  }
  this.holdLoads = true;
  load.call(this, request);
  if (mode === 'reject') this.fail('Test receiver refused playback');
  // Ready after a while, unless something else was loaded meanwhile (a handoff that followed the song).
  if (mode === 'slow') setTimeout(() => { if (this.loaded?.entryId === request.entryId) this.ready(); }, slowMs).unref();
};
