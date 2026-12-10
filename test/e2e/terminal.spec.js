const { test, expect } = require('@playwright/test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { launchApp } = require('./helpers');
const { startMockSsh } = require('./mock-ssh');

async function addMockConnection(win, port, name) {
  await win.click('[data-action="open-modal-new"]');
  await win.fill('#m-name', name);
  await win.fill('#m-host', '127.0.0.1');
  await win.fill('#m-port', String(port));
  await win.fill('#m-user', 'testuser');
  await win.fill('#m-pass', 'testpass');
  await win.click('[data-action="save-conn"]');
}

// The WebGL renderer draws to a canvas, so terminal text is not in the DOM.
// Read it from xterm's buffer instead (`terminals` is a page-level binding).
function activeTerminalState(win) {
  return win.evaluate(() => {
    const entry = terminals[activeTabId];
    if (!entry) return null;
    const buf = entry.term.buffer.active;
    let text = '';
    for (let i = 0; i < buf.length; i++) text += buf.getLine(i).translateToString(true) + '\n';
    const box = entry.term.element.getBoundingClientRect();
    return {
      text,
      attached: entry.host.isConnected,
      width: box.width, height: box.height,
      cols: entry.term.cols, rows: entry.term.rows,
      xtermsInPane: document.querySelectorAll('#terminal-container .xterm').length,
      webglContexts: Object.values(terminals).filter(e => e.webgl).length,
    };
  });
}

async function expectTerminalOnScreen(win) {
  await expect.poll(async () => {
    const s = await activeTerminalState(win);
    return !!s && s.attached && s.xtermsInPane === 1 && s.width > 200 && s.height > 100 && s.cols > 20 && s.rows > 5;
  }, { timeout: 10000 }).toBe(true);
  const s = await activeTerminalState(win);
  expect(s.text).toContain('MOCK-SSH ready');
  // Only the visible terminal may hold a WebGL context (0 if WebGL is unavailable here).
  expect(s.webglContexts).toBeLessThanOrEqual(1);
  return s;
}

test('terminal survives switching to SFTP and back', async () => {
  const mock = await startMockSsh();
  const { app, win } = await launchApp();
  try {
    await addMockConnection(win, mock.port, 'Mock');
    await win.locator('.conn-item', { hasText: 'Mock' }).dblclick();
    await expect(win.locator('.conn-item .status-dot.online')).toBeVisible({ timeout: 15000 });
    await expect.poll(async () => (await activeTerminalState(win))?.text || '', { timeout: 10000 }).toContain('MOCK-SSH ready');
    const before = await expectTerminalOnScreen(win);

    await win.click('[data-action="switch-tab-type"][data-tab-type="sftp"]');
    await expect(win.locator('#file-list')).toContainText('readme.txt', { timeout: 15000 });
    await win.click('[data-action="switch-tab-type"][data-tab-type="terminal"]');

    const after = await expectTerminalOnScreen(win);
    expect(after.cols).toBe(before.cols);
    expect(after.rows).toBe(before.rows);
  } finally { await app.close(); mock.close(); }
});

test('terminal survives switching between two tabs', async () => {
  const mock = await startMockSsh();
  const { app, win } = await launchApp();
  try {
    await addMockConnection(win, mock.port, 'Alpha');
    await addMockConnection(win, mock.port, 'Beta');
    await win.locator('.conn-item', { hasText: 'Alpha' }).dblclick();
    await expect.poll(async () => (await activeTerminalState(win))?.text || '', { timeout: 15000 }).toContain('MOCK-SSH ready');
    await win.locator('.conn-item', { hasText: 'Beta' }).dblclick();
    await expect(win.locator('.tab')).toHaveCount(2);
    await expect.poll(async () => (await activeTerminalState(win))?.text || '', { timeout: 15000 }).toContain('MOCK-SSH ready');
    await expectTerminalOnScreen(win);

    for (const name of ['Alpha', 'Beta', 'Alpha']) {
      await win.locator('.tab', { hasText: name }).click();
      await expect(win.locator('.tab.active')).toContainText(name);
      await expectTerminalOnScreen(win);
    }
  } finally { await app.close(); mock.close(); }
});

test('GPU setting is saved and only asks for a restart when it changed', async () => {
  const { app, win, userDataDir } = await launchApp();
  const settingsFile = path.join(userDataDir, 'settings.json');
  const saved = () => { try { return JSON.parse(fs.readFileSync(settingsFile, 'utf8')); } catch { return {}; } };
  try {
    await win.click('#tools-menu-btn');
    await win.click('[data-action="open-render-settings"]');
    await expect(win.locator('#gpu-disabled')).not.toBeChecked();
    await expect(win.locator('#gpu-restart')).toBeHidden();

    await win.click('#gpu-disabled');
    await expect(win.locator('#gpu-restart')).toBeVisible();
    await expect(win.locator('#gpu-restart-btn')).toBeVisible();
    await expect.poll(() => saved().disableGpu).toBe(true);

    // Back to the value the app is running with: nothing to restart for.
    await win.click('#gpu-disabled');
    await expect(win.locator('#gpu-restart')).toBeHidden();
    await expect(win.locator('#gpu-restart-btn')).toBeHidden();
    await expect.poll(() => saved().disableGpu).toBe(false);
  } finally { await app.close(); }
});

test('with GPU disabled in settings the terminal still renders', async () => {
  const udd = fs.mkdtempSync(path.join(require('./helpers').tmpRoot(), 'aossh-e2e-'));
  fs.writeFileSync(path.join(udd, 'settings.json'), JSON.stringify({ disableGpu: true }));
  const mock = await startMockSsh();
  const { app, win } = await launchApp(udd);
  try {
    await addMockConnection(win, mock.port, 'Mock');
    await win.locator('.conn-item', { hasText: 'Mock' }).dblclick();
    await expect.poll(async () => (await activeTerminalState(win))?.text || '', { timeout: 15000 }).toContain('MOCK-SSH ready');
    await expectTerminalOnScreen(win);
    const renderer = await win.locator('.terminal-footer').getAttribute('data-renderer');
    console.log('[gpu-off] terminal renderer:', renderer);
    expect(['webgl', 'dom']).toContain(renderer);
  } finally { await app.close(); mock.close(); }
});

const sendLine = (win, text) => win.evaluate(t => window.api.write({ id: String(activeTabId), data: t + '\r' }), text);
const termText = async win => (await activeTerminalState(win))?.text || '';

test('a clean shell exit does not auto-reconnect; Enter reconnects', async () => {
  const mock = await startMockSsh();
  const { app, win } = await launchApp();
  try {
    await addMockConnection(win, mock.port, 'Mock');
    await win.locator('.conn-item', { hasText: 'Mock' }).dblclick();
    await expect(win.locator('.conn-item .status-dot.online')).toBeVisible({ timeout: 15000 });
    await sendLine(win, 'exit');
    await expect.poll(() => termText(win), { timeout: 10000 }).toContain('Session ended.');
    await expect(win.locator('.conn-item .status-dot.online')).toHaveCount(0);
    await win.waitForTimeout(2500);
    expect(await termText(win)).not.toContain('Reconnecting in');

    // Enter typed into the terminal starts a fresh connection.
    await win.evaluate(() => terminals[activeTabId].term.input('\r'));
    await expect(win.locator('.conn-item .status-dot.online')).toBeVisible({ timeout: 15000 });
    await expect.poll(async () => ((await termText(win)).match(/MOCK-SSH ready/g) || []).length, { timeout: 10000 }).toBe(2);
  } finally { await app.close(); mock.close(); }
});

test('a dropped connection starts the reconnect countdown', async () => {
  const mock = await startMockSsh();
  const { app, win } = await launchApp();
  try {
    await addMockConnection(win, mock.port, 'Mock');
    await win.locator('.conn-item', { hasText: 'Mock' }).dblclick();
    await expect(win.locator('.conn-item .status-dot.online')).toBeVisible({ timeout: 15000 });
    await sendLine(win, 'drop');
    await expect.poll(() => termText(win), { timeout: 10000 }).toContain('Connection closed.');
    await expect.poll(() => termText(win), { timeout: 10000 }).toMatch(/Reconnecting in \d+s/);
    expect(await win.evaluate(() => RECONNECT_DELAYS)).toEqual([10, 30, 60]);
  } finally { await app.close(); mock.close(); }
});
