// The worker starts watching before checking the release file, which may already exist.
export const waitForRelease = `
const releaseFs = require('node:fs');
const path = require('node:path');
function whenReleased(release, run) {
  const deadline = setTimeout(() => process.exit(2), 8000).unref();
  const check = () => {
    if (!releaseFs.existsSync(release)) return;
    clearTimeout(deadline);
    watcher.close();
    run();
  };
  const watcher = releaseFs.watch(path.dirname(release), check);
  check();
}
`;
