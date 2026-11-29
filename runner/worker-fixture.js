// The worker starts watching before checking the release file, which may already exist. Bun can drop directory watch
// events, so a poll backs the watch up, as in status.test.js.
export const waitForRelease = `
const releaseFs = require('node:fs');
const path = require('node:path');
function whenReleased(release, run) {
  const deadline = setTimeout(() => process.exit(2), 8000).unref();
  let done = false;
  const check = () => {
    if (done || !releaseFs.existsSync(release)) return;
    done = true;
    clearTimeout(deadline);
    clearInterval(poll);
    watcher.close();
    run();
  };
  const watcher = releaseFs.watch(path.dirname(release), check);
  const poll = setInterval(check, 10);
  check();
}
`;
