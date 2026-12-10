const fs = require('fs');
const { TMP_ROOT } = require('./helpers');

// Every test launches the app on a throwaway user-data dir (a few MB of Chromium
// profile each) inside the project's .e2e-tmp folder. Remove it after the run so
// the profiles do not pile up.
module.exports = async () => {
  try { fs.rmSync(TMP_ROOT, { recursive: true, force: true, maxRetries: 3 }); } catch {}
};
