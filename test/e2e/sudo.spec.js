const { test, expect } = require('@playwright/test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { launchApp } = require('./helpers');
const { startMockSsh } = require('./mock-ssh');

// The mock server lists /secret.cfg, refuses to open it over SFTP ("Permission
// denied") and serves it only to `sudo -S -p '' cat -- '/secret.cfg'` when the
// login password arrives on stdin.
async function openSftp(win, port, password) {
  await win.click('[data-action="open-modal-new"]');
  await win.fill('#m-name', 'Mock');
  await win.fill('#m-host', '127.0.0.1');
  await win.fill('#m-port', String(port));
  await win.fill('#m-user', 'testuser');
  await win.fill('#m-pass', password);
  await win.click('[data-action="save-conn"]');
  await win.locator('.conn-item', { hasText: 'Mock' }).dblclick();
  await expect(win.locator('.conn-item .status-dot.online')).toBeVisible({ timeout: 15000 });
  await win.click('[data-action="switch-tab-type"][data-tab-type="sftp"]');
  await expect(win.locator('#file-list')).toContainText('secret.cfg', { timeout: 15000 });
}

const stubSaveDialog = (app, filePath) =>
  app.evaluate(({ dialog }, p) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: p }); }, filePath);

test('a file the login user cannot read is downloaded through sudo', async () => {
  const mock = await startMockSsh();
  const { app, win } = await launchApp();
  try {
    await openSftp(win, mock.port, 'testpass');
    const target = path.join(fs.mkdtempSync(path.join(require('./helpers').tmpRoot(), 'aossh-sudo-')), 'secret.cfg');
    await stubSaveDialog(app, target);

    await win.locator('.file-row', { hasText: 'secret.cfg' }).locator('[data-action="download-file"]').click();
    // Nothing is fetched with sudo until the user agrees.
    await expect(win.locator('.modal')).toContainText('No permission to read');
    await expect(win.locator('.modal')).toContainText('testuser');
    expect(mock.stats.execs).toEqual([]);

    await win.click('[data-action="sudo-download"]');
    await expect.poll(() => fs.existsSync(target) && fs.readFileSync(target, 'utf8'), { timeout: 10000 }).toBe('top secret\n');
    expect(mock.stats.execs).toEqual(["sudo -S -p '' cat -- '/secret.cfg'"]);
    expect(fs.existsSync(target + '.part')).toBe(false);
  } finally { await app.close(); mock.close(); }
});

test('cancelling the sudo offer downloads nothing', async () => {
  const mock = await startMockSsh();
  const { app, win } = await launchApp();
  try {
    await openSftp(win, mock.port, 'testpass');
    const target = path.join(fs.mkdtempSync(path.join(require('./helpers').tmpRoot(), 'aossh-sudo-')), 'secret.cfg');
    await stubSaveDialog(app, target);

    await win.locator('.file-row', { hasText: 'secret.cfg' }).locator('[data-action="download-file"]').click();
    await expect(win.locator('.modal')).toContainText('No permission to read');
    await win.click('.modal-actions [data-action="close-modal"]');
    await expect(win.locator('.modal-overlay')).toHaveCount(0);
    await win.waitForTimeout(500);
    expect(mock.stats.execs).toEqual([]);
  } finally { await app.close(); mock.close(); }
});
