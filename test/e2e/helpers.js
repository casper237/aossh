const { _electron } = require('@playwright/test');
const path = require('path');
const os = require('os');
const fs = require('fs');

const ROOT = path.join(__dirname, '..', '..');

// All throwaway test data (app profiles, upload/download files) lives inside the
// project in .e2e-tmp, never in the system temp folder; global-teardown.js removes it.
const TMP_ROOT = path.join(ROOT, '.e2e-tmp');
function tmpRoot() { fs.mkdirSync(TMP_ROOT, { recursive: true }); return TMP_ROOT; }

// Launch the app against an ISOLATED user-data dir so tests never touch the
// real %APPDATA%/aossh store (no real connections, no real master password).
// Pass an existing dir to relaunch with the same state (e.g. to test the lock screen).
async function launchApp(userDataDir) {
  const udd = userDataDir || fs.mkdtempSync(path.join(tmpRoot(), 'aossh-e2e-'));
  const app = await _electron.launch({
    args: [ROOT, `--user-data-dir=${udd}`],
    // The app window stays hidden so a test run does not take over the screen.
    // Set AOSSH_E2E_SHOW=1 to watch the tests.
    env: { ...process.env, ELECTRON_ENABLE_LOGGING: '0', AOSSH_HIDE_WINDOW: process.env.AOSSH_E2E_SHOW === '1' ? '0' : '1' },
  });
  const win = await app.firstWindow();
  await win.waitForLoadState('domcontentloaded');
  return { app, win, userDataDir: udd };
}

module.exports = { launchApp, tmpRoot, TMP_ROOT };
