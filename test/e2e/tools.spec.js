const { test, expect } = require('@playwright/test');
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
  await expect(win.locator('.conn-item', { hasText: name })).toBeVisible();
}

const fileNames = win => win.locator('#file-list .file-row').evaluateAll(rows => rows.map(r => r.dataset.name));

test('command palette: finds a server, connects with Enter, opens SFTP with Ctrl+Enter', async () => {
  const mock = await startMockSsh();
  const { app, win } = await launchApp();
  try {
    await addMockConnection(win, mock.port, 'Alpha');
    await addMockConnection(win, mock.port, 'Beta');

    await win.keyboard.press('Control+Shift+P');
    await expect(win.locator('#palette-input')).toBeFocused();
    await expect(win.locator('.palette-item', { hasText: 'Alpha' })).toBeVisible();
    await expect(win.locator('.palette-item', { hasText: 'New connection' })).toBeVisible();

    // Typing narrows the list; nothing matching says so.
    await win.locator('#palette-input').fill('zzzz');
    await expect(win.locator('.palette-empty')).toBeVisible();
    await win.locator('#palette-input').fill('bet 127');
    await expect(win.locator('.palette-item')).toHaveCount(1);
    await expect(win.locator('.palette-item.active')).toContainText('Beta');
    await win.keyboard.press('Enter');
    await expect(win.locator('.palette')).toHaveCount(0);
    await expect(win.locator('.tab.active')).toContainText('Beta');
    await expect(win.locator('.conn-item', { hasText: 'Beta' }).locator('.status-dot.online')).toBeVisible({ timeout: 15000 });

    // Arrows move the selection; Escape closes without doing anything.
    await win.keyboard.press('Control+Shift+P');
    await expect(win.locator('#palette-input')).toBeFocused();
    const first = await win.locator('.palette-item.active').textContent();
    await win.keyboard.press('ArrowDown');
    expect(await win.locator('.palette-item.active').textContent()).not.toBe(first);
    await win.keyboard.press('ArrowUp');
    expect(await win.locator('.palette-item.active').textContent()).toBe(first);
    await win.keyboard.press('Escape');
    await expect(win.locator('.palette')).toHaveCount(0);
    await expect(win.locator('.tab')).toHaveCount(1);

    // Ctrl+Enter opens the file manager of the chosen server.
    await win.keyboard.press('Control+Shift+P');
    await win.locator('#palette-input').fill('alpha');
    await win.keyboard.press('Control+Enter');
    await expect(win.locator('.tab.active')).toContainText('Alpha - SFTP');
    await expect(win.locator('#file-list')).toContainText('readme.txt', { timeout: 15000 });

    // An action from the palette opens its window.
    await win.keyboard.press('Control+Shift+P');
    await win.locator('#palette-input').fill('terminal settings');
    await win.keyboard.press('Enter');
    await expect(win.locator('#term-settings')).toBeVisible();
  } finally { await app.close(); mock.close(); }
});

test('SFTP list sorts by a clicked column, folders first, and remembers the order', async () => {
  const mock = await startMockSsh();
  const { app, win } = await launchApp();
  try {
    await addMockConnection(win, mock.port, 'Mock');
    await win.locator('.conn-item', { hasText: 'Mock' }).dblclick();
    await expect(win.locator('.conn-item .status-dot.online')).toBeVisible({ timeout: 15000 });
    await win.click('[data-action="switch-tab-type"][data-tab-type="sftp"]');
    await expect(win.locator('#file-list')).toContainText('readme.txt', { timeout: 15000 });

    expect(await fileNames(win)).toEqual(['..', 'subdir', 'readme.txt', 'secret.cfg']);
    await win.click('.file-sort[data-key="name"]');                      // same column: reversed
    expect(await fileNames(win)).toEqual(['..', 'subdir', 'secret.cfg', 'readme.txt']);
    await win.click('.file-sort[data-key="size"]');                      // 11 bytes before 12
    expect(await fileNames(win)).toEqual(['..', 'subdir', 'secret.cfg', 'readme.txt']);
    await win.click('.file-sort[data-key="size"]');
    expect(await fileNames(win)).toEqual(['..', 'subdir', 'readme.txt', 'secret.cfg']);
    await expect(win.locator('.file-sort.active')).toHaveText('Size');

    // The order survives a refresh of the list.
    await win.click('.sftp-path [data-action="sftp-refresh"]');
    await expect(win.locator('#file-list')).toContainText('readme.txt');
    expect(await fileNames(win)).toEqual(['..', 'subdir', 'readme.txt', 'secret.cfg']);
    expect(await win.evaluate(() => JSON.parse(localStorage.getItem('sftpSort')))).toEqual({ key: 'size', dir: -1 });
  } finally { await app.close(); mock.close(); }
});

test('terminal: settings apply to the open terminal, and the output can be searched', async () => {
  const mock = await startMockSsh();
  const { app, win } = await launchApp();
  try {
    await addMockConnection(win, mock.port, 'Mock');
    await win.locator('.conn-item', { hasText: 'Mock' }).dblclick();
    await expect(win.locator('.conn-item .status-dot.online')).toBeVisible({ timeout: 15000 });
    await expect.poll(() => win.evaluate(() => {
      const buf = terminals[activeTabId].term.buffer.active;
      let text = '';
      for (let i = 0; i < buf.length; i++) text += buf.getLine(i).translateToString(true) + '\n';
      return text;
    }), { timeout: 10000 }).toContain('MOCK-SSH ready');

    // Settings: every field reaches the live terminal and is remembered.
    await win.click('#tools-menu-btn');
    await win.click('[data-action="open-term-settings"]');
    await win.selectOption('#ts-theme', 'dracula');
    await win.selectOption('#ts-font', 'consolas');
    await win.selectOption('#ts-scrollback', '10000');
    await win.fill('#ts-size', '16');
    await win.locator('#ts-size').press('Tab');
    await win.uncheck('#ts-blink');
    const opts = () => win.evaluate(() => {
      const o = terminals[activeTabId].term.options;
      return { size: o.fontSize, font: o.fontFamily, bg: o.theme.background, scrollback: o.scrollback, blink: o.cursorBlink,
        cssBg: getComputedStyle(document.getElementById('terminal-container')).backgroundColor };
    });
    expect(await opts()).toEqual({ size: 16, font: "'Consolas','Courier New',monospace", bg: '#282a36', scrollback: 10000, blink: false, cssBg: 'rgb(40, 42, 54)' });
    await win.click('[data-action="term-settings-reset"]');
    await expect(win.locator('#ts-theme')).toHaveValue('dark');
    expect((await opts()).bg).toBe('#0d1117');
    expect((await opts()).size).toBe(13);
    await win.keyboard.press('Escape');
    await expect(win.locator('#term-settings')).toHaveCount(0);

    // Search: Ctrl+Shift+F opens the bar, matches are counted, Escape closes it.
    await win.keyboard.press('Control+Shift+F');
    await expect(win.locator('#term-search-input')).toBeFocused();
    await win.locator('#term-search-input').fill('MOCK-SSH');
    await expect(win.locator('#term-search-count')).toContainText(' of ');
    expect(await win.evaluate(() => terminals[activeTabId].term.getSelection())).toBe('MOCK-SSH');
    await win.locator('#term-search-input').fill('no-such-text-anywhere');
    await expect(win.locator('#term-search-count')).toHaveText('No results');
    await win.keyboard.press('Escape');
    await expect(win.locator('#term-search')).toHaveCount(0);
    // The toolbar button opens it too.
    await win.click('[data-action="term-search"]');
    await expect(win.locator('#term-search-input')).toBeFocused();
  } finally { await app.close(); mock.close(); }
});
