const { test, expect } = require('@playwright/test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { launchApp } = require('./helpers');
const { startMockSsh } = require('./mock-ssh');

// The mock server refuses SFTP writes to /protected.txt and any SFTP access to
// /secret.cfg with "Permission denied". As root (sudo with the login password on
// stdin) both can be written through a temp file in /tmp, and /secret.cfg read.
async function openSftp(win, port) {
  await win.click('[data-action="open-modal-new"]');
  await win.fill('#m-name', 'Mock');
  await win.fill('#m-host', '127.0.0.1');
  await win.fill('#m-port', String(port));
  await win.fill('#m-user', 'testuser');
  await win.fill('#m-pass', 'testpass');
  await win.click('[data-action="save-conn"]');
  await win.locator('.conn-item', { hasText: 'Mock' }).dblclick();
  await expect(win.locator('.conn-item .status-dot.online')).toBeVisible({ timeout: 15000 });
  await win.click('[data-action="switch-tab-type"][data-tab-type="sftp"]');
  await expect(win.locator('#file-list')).toContainText('secret.cfg', { timeout: 15000 });
}

const startUpload = (win, paths) => win.evaluate(p => { uploadLocalFiles(tabs.find(t => t.id === activeTabId), p); }, paths);
const rootFile = (mock, name) => mock.stats.rootFiles.get(name)?.toString('utf8');

function localFile(name, content) {
  const f = path.join(fs.mkdtempSync(path.join(require('./helpers').tmpRoot(), 'aossh-sudo-up-')), name);
  fs.writeFileSync(f, content);
  return f;
}

test('an upload refused with "permission denied" can be repeated with sudo', async () => {
  const mock = await startMockSsh();
  const { app, win } = await launchApp();
  try {
    await openSftp(win, mock.port);
    await startUpload(win, [localFile('protected.txt', 'new data')]);

    // Nothing runs as root until the user agrees.
    await expect(win.locator('.modal')).toContainText('Permission denied');
    await expect(win.locator('.modal')).toContainText('Upload to /');
    expect(mock.stats.execs).toEqual([]);

    // A wrong sudo password is reported and asked for again.
    await win.fill('#sudo-password', 'wrong');
    await win.click('[data-action="sudo-confirm"]');
    await expect(win.locator('.sudo-problem')).toContainText('did not accept the password');
    expect(rootFile(mock, '/protected.txt')).toBeUndefined();

    // Empty field = the connection's saved password.
    await win.click('[data-action="sudo-confirm"]');
    await expect.poll(() => rootFile(mock, '/protected.txt'), { timeout: 10000 }).toBe('new data');
    await expect.poll(() => mock.stats.tmpFiles.size).toBe(0);   // temp file removed
    await expect(win.locator('.modal-overlay')).toHaveCount(0);
  } finally { await app.close(); mock.close(); }
});

test('declining sudo uploads nothing', async () => {
  const mock = await startMockSsh();
  const { app, win } = await launchApp();
  try {
    await openSftp(win, mock.port);
    await startUpload(win, [localFile('protected.txt', 'new data')]);
    await expect(win.locator('.modal')).toContainText('Permission denied');
    await win.click('.modal-actions [data-action="close-modal"]');
    await expect(win.locator('.modal-overlay')).toHaveCount(0);
    await win.waitForTimeout(500);
    expect(mock.stats.execs).toEqual([]);
    expect(rootFile(mock, '/protected.txt')).toBeUndefined();
  } finally { await app.close(); mock.close(); }
});

test('a root-only file can be opened and saved in the editor with sudo', async () => {
  const mock = await startMockSsh();
  const { app, win } = await launchApp();
  try {
    await openSftp(win, mock.port);
    await win.locator('.file-row', { hasText: 'secret.cfg' }).click({ button: 'right' });
    await win.click('[data-action="ctx-edit-file"]');

    await expect(win.locator('.modal')).toContainText('Open /secret.cfg');
    await win.check('#sudo-remember');
    await win.click('[data-action="sudo-confirm"]');
    await expect(win.locator('#file-edit-content')).toHaveValue('top secret\n');

    // "Don't ask again" was ticked, so the save goes through sudo without a question.
    await win.fill('#file-edit-content', 'changed by root\n');
    await win.click('[data-action="save-edit"]');
    await expect.poll(() => rootFile(mock, '/secret.cfg'), { timeout: 10000 }).toBe('changed by root\n');
    await expect.poll(() => mock.stats.tmpFiles.size).toBe(0);
    await expect(win.locator('.modal-overlay')).toHaveCount(0);
  } finally { await app.close(); mock.close(); }
});

test('declining sudo on save gives the editor text back', async () => {
  const mock = await startMockSsh();
  const { app, win } = await launchApp();
  try {
    await openSftp(win, mock.port);
    // Open the editor directly with text for a file the login user may not write.
    await win.evaluate(() => showFileEditModal('/secret.cfg', 'my unsaved edits'));
    await win.click('[data-action="save-edit"]');
    await expect(win.locator('.modal')).toContainText('Save /secret.cfg');
    await win.click('.modal-actions [data-action="close-modal"]');
    await expect(win.locator('#file-edit-content')).toHaveValue('my unsaved edits');
    expect(rootFile(mock, '/secret.cfg')).toBe('top secret\n');
  } finally { await app.close(); mock.close(); }
});
