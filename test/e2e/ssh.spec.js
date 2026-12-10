const { test, expect } = require('@playwright/test');
const { launchApp } = require('./helpers');
const { startMockSsh } = require('./mock-ssh');
const fs = require('fs');
const os = require('os');
const path = require('path');

async function addMockConnection(win, port, name = 'Mock') {
  await win.click('[data-action="open-modal-new"]');
  await win.fill('#m-name', name);
  await win.fill('#m-host', '127.0.0.1');
  await win.fill('#m-port', String(port));
  await win.fill('#m-user', 'testuser');
  await win.fill('#m-pass', 'testpass');
  await win.click('[data-action="save-conn"]');
}

test('connect to the mock SSH server → status goes online', async () => {
  const mock = await startMockSsh();
  const { app, win } = await launchApp();
  try {
    await addMockConnection(win, mock.port);
    await win.locator('.conn-item', { hasText: 'Mock' }).dblclick();
    // Successful auth + host-key pin + shell open flips the status dot to online.
    await expect(win.locator('.conn-item .status-dot.online')).toBeVisible({ timeout: 15000 });
  } finally { await app.close(); mock.close(); }
});

test('SFTP tab lists directory entries from the server', async () => {
  const mock = await startMockSsh();
  const { app, win } = await launchApp();
  try {
    await addMockConnection(win, mock.port);
    await win.locator('.conn-item', { hasText: 'Mock' }).dblclick();
    await expect(win.locator('.conn-item .status-dot.online')).toBeVisible({ timeout: 15000 });
    await win.click('[data-action="switch-tab-type"][data-tab-type="sftp"]');
    await expect(win.locator('#file-list')).toContainText('readme.txt', { timeout: 15000 });
    await expect(win.locator('#file-list')).toContainText('subdir');
  } finally { await app.close(); mock.close(); }
});

test('wrong password does not connect (stays offline)', async () => {
  const mock = await startMockSsh();
  const { app, win } = await launchApp();
  try {
    await win.click('[data-action="open-modal-new"]');
    await win.fill('#m-name', 'BadPass');
    await win.fill('#m-host', '127.0.0.1');
    await win.fill('#m-port', String(mock.port));
    await win.fill('#m-user', 'testuser');
    await win.fill('#m-pass', 'wrongpass');
    await win.click('[data-action="save-conn"]');
    await win.locator('.conn-item', { hasText: 'BadPass' }).dblclick();
    // Give it time to fail; the status dot must never become online.
    await win.waitForTimeout(3000);
    await expect(win.locator('.conn-item .status-dot.online')).toHaveCount(0);
  } finally { await app.close(); mock.close(); }
});

// Start an upload of local paths into the active SFTP tab, as the Upload button
// and drag-and-drop do after the files have been picked.
const startUpload = (win, paths) => win.evaluate(p => { uploadLocalFiles(tabs.find(t => t.id === activeTabId), p); }, paths);

test('SFTP upload asks before overwriting an existing file', async () => {
  const mock = await startMockSsh();
  const { app, win } = await launchApp();
  try {
    await addMockConnection(win, mock.port);
    await win.locator('.conn-item', { hasText: 'Mock' }).dblclick();
    await expect(win.locator('.conn-item .status-dot.online')).toBeVisible({ timeout: 15000 });
    await win.click('[data-action="switch-tab-type"][data-tab-type="sftp"]');
    await expect(win.locator('#file-list')).toContainText('readme.txt', { timeout: 15000 });

    // Real local files (the upload opens them before it touches the server).
    const dir = fs.mkdtempSync(path.join(require('./helpers').tmpRoot(), 'aossh-upload-'));
    const local = name => { const f = path.join(dir, name); fs.writeFileSync(f, 'x'); return f; };
    const readme = local('readme.txt'), brandNew = local('brand-new.txt'), another = local('another.txt');

    // Remote files the client has tried to write so far (a failed upload is retried, hence the Set).
    const opened = () => [...new Set(mock.stats.opened)].sort();

    // Same name as a remote file → confirmation, and Cancel uploads nothing.
    await startUpload(win, [readme]);
    await expect(win.locator('.upload-conflict-list')).toContainText('readme.txt');
    await expect(win.locator('[data-action="upload-skip"]')).toHaveCount(0);   // nothing else to upload
    await win.click('.modal-actions [data-action="close-modal"]');
    await expect(win.locator('.modal-overlay')).toHaveCount(0);
    await win.waitForTimeout(500);
    expect(mock.stats.opened).toEqual([]);

    // "Skip existing" uploads only the new file.
    await startUpload(win, [readme, brandNew]);
    await expect(win.locator('.upload-conflict-list')).toContainText('readme.txt');
    await expect(win.locator('.upload-conflict-list')).not.toContainText('brand-new.txt');
    await win.click('[data-action="upload-skip"]');
    await expect.poll(opened).toEqual(['/brand-new.txt']);

    // "Overwrite" does write the existing file.
    await startUpload(win, [readme]);
    await win.click('[data-action="upload-overwrite"]');
    await expect.poll(opened).toEqual(['/brand-new.txt', '/readme.txt']);

    // A file that does not exist yet uploads straight away, with no question.
    await startUpload(win, [another]);
    await expect.poll(opened).toEqual(['/another.txt', '/brand-new.txt', '/readme.txt']);
    await expect(win.locator('.modal-overlay')).toHaveCount(0);
  } finally { await app.close(); mock.close(); }
});

test('SFTP download saves the file to the chosen location', async () => {
  const mock = await startMockSsh();
  const { app, win } = await launchApp();
  try {
    await addMockConnection(win, mock.port);
    await win.locator('.conn-item', { hasText: 'Mock' }).dblclick();
    await expect(win.locator('.conn-item .status-dot.online')).toBeVisible({ timeout: 15000 });
    await win.click('[data-action="switch-tab-type"][data-tab-type="sftp"]');
    await expect(win.locator('#file-list')).toContainText('readme.txt', { timeout: 15000 });

    // Answer the native "Save as" dialog with a path in a temp folder.
    const target = path.join(fs.mkdtempSync(path.join(require('./helpers').tmpRoot(), 'aossh-download-')), 'saved.txt');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, target);

    await win.locator('.file-row', { hasText: 'readme.txt' }).locator('[data-action="download-file"]').click();
    await expect.poll(() => fs.existsSync(target) && fs.readFileSync(target, 'utf8'), { timeout: 10000 }).toBe('hello world\n');
  } finally { await app.close(); mock.close(); }
});
