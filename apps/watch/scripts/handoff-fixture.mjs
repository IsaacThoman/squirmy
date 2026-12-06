// Preload with node --import when running the demo stack's second-device.mjs.
// The device's real Connect client, socket and playback descriptor stay in the test.
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const mode = process.env.SQUIRMY_HANDOFF_FIXTURE;
if (!['reject', 'stall', 'disconnect'].includes(mode)) throw new Error('Set SQUIRMY_HANDOFF_FIXTURE to reject, stall or disconnect.');
const repo = path.resolve(process.env.SQUIRMY_REPO ?? fileURLToPath(new URL('../../../', import.meta.url)));
const { FakeEngine } = await import(pathToFileURL(path.join(repo, 'packages/client-core/dist/index.js')).href);
const load = FakeEngine.prototype.load;
FakeEngine.prototype.load = function (request) {
  if (mode === 'disconnect') {
    // The receiver reached load only after it got the server's active-device update.
    console.info('Disconnecting after receipt of the handoff');
    process.kill(process.pid, 'SIGKILL');
    return;
  }
  this.holdLoads = true;
  load.call(this, request);
  if (mode === 'reject') this.fail('Test receiver refused playback');
};
