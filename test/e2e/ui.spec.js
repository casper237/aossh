const { test, expect } = require('@playwright/test');
const { launchApp } = require('./helpers');

test('create a connection - it appears in the sidebar', async () => {
  const { app, win } = await launchApp();
  try {
    await win.click('[data-action="open-modal-new"]');
    await win.fill('#m-name', 'Test Server');
    await win.fill('#m-host', '10.0.0.99');
    await win.fill('#m-user', 'root');
    await win.click('[data-action="save-conn"]');
    await expect(win.locator('#conn-list')).toContainText('Test Server');
    await expect(win.locator('#conn-list')).toContainText('root@10.0.0.99');
  } finally { await app.close(); }
});

test('edit a connection - changes persist in the sidebar', async () => {
  const { app, win } = await launchApp();
  try {
    await win.click('[data-action="open-modal-new"]');
    await win.fill('#m-name', 'Before');
    await win.fill('#m-host', '1.1.1.1');
    await win.fill('#m-user', 'root');
    await win.click('[data-action="save-conn"]');
    await win.locator('.conn-item', { hasText: 'Before' }).click({ button: 'right' });
    await win.click('[data-action="ctx-edit"]');
    await win.fill('#m-name', 'After');
    await win.click('[data-action="save-conn"]');
    await expect(win.locator('#conn-list')).toContainText('After');
    await expect(win.locator('#conn-list')).not.toContainText('Before');
  } finally { await app.close(); }
});

test('double-click a connection opens a terminal tab (double-click regression)', async () => {
  const { app, win } = await launchApp();
  try {
    await win.click('[data-action="open-modal-new"]');
    await win.fill('#m-name', 'DblSrv');
    await win.fill('#m-host', '10.0.0.98');
    await win.fill('#m-user', 'root');
    await win.click('[data-action="save-conn"]');
    await win.locator('.conn-item', { hasText: 'DblSrv' }).dblclick();
    await expect(win.locator('#tabs-container .tab')).toContainText('DblSrv');
  } finally { await app.close(); }
});

test('master password: enable, then require + verify it on relaunch', async () => {
  const first = await launchApp();
  try {
    await first.win.click('[data-action="open-modal-new"]');
    await first.win.fill('#m-name', 'Vaulted');
    await first.win.fill('#m-host', '10.0.0.50');
    await first.win.fill('#m-user', 'root');
    await first.win.fill('#m-pass', 'srvpass');
    await first.win.click('[data-action="save-conn"]');
    await first.win.click('[data-action="toggle-tools-menu"]');
    await first.win.click('[data-action="open-vault-settings"]');
    await first.win.fill('#vault-new', 'masterpass');
    await first.win.fill('#vault-new2', 'masterpass');
    await first.win.click('[data-action="vault-enable"]');
    await expect(first.win.locator('.toast')).toContainText('enabled');
  } finally { await first.app.close(); }

  const second = await launchApp(first.userDataDir);   // relaunch same store
  try {
    await expect(second.win.locator('#vault-pw')).toBeVisible();     // lock screen
    await second.win.fill('#vault-pw', 'wrongpass');
    await second.win.click('[data-action="vault-unlock"]');
    await expect(second.win.locator('#vault-pw')).toBeVisible();     // still locked
    await second.win.fill('#vault-pw', 'masterpass');
    await second.win.click('[data-action="vault-unlock"]');
    await expect(second.win.locator('.sidebar')).toBeVisible();      // unlocked → app renders
    await expect(second.win.locator('#conn-list')).toContainText('Vaulted');
  } finally { await second.app.close(); }
});

test('keyboard, search and messages: Escape closes, Enter saves, the filter and toasts hold', async () => {
  const { app, win } = await launchApp();
  try {
    // The whole welcome screen can be reached at the default window size.
    const welcome = win.locator('.welcome');
    await win.locator('.manual-section').last().scrollIntoViewIfNeeded();
    await expect(win.locator('.manual-section').last()).toBeInViewport({ ratio: 1 });
    expect(await welcome.evaluate(el => getComputedStyle(el).overflowY)).toBe('auto');

    // An empty form is refused in the window itself, without a system dialog.
    await win.click('[data-action="open-modal-new"]');
    await win.click('[data-action="save-conn"]');
    await expect(win.locator('#m-name')).toHaveClass(/invalid/);
    await expect(win.locator('.toast')).toContainText('Name and Host are required');
    await expect(win.locator('#m-pass')).toHaveAttribute('placeholder', 'Password');

    // Enter in a field saves the form.
    await win.fill('#m-name', 'Alpha');
    await win.fill('#m-host', '10.0.0.1');
    await win.locator('#m-host').press('Enter');
    await expect(win.locator('.modal')).toHaveCount(0);
    await expect(win.locator('.conn-item')).toHaveCount(1);

    // Escape closes a window, and a menu.
    await win.click('[data-action="open-modal-new"]');
    await win.keyboard.press('Escape');
    await expect(win.locator('.modal')).toHaveCount(0);
    await win.locator('.conn-item').click({ button: 'right' });
    await expect(win.locator('#ctx-menu')).toBeVisible();
    await win.keyboard.press('Escape');
    await expect(win.locator('#ctx-menu')).toBeHidden();
    await win.click('#tools-menu-btn');
    await expect(win.locator('#tools-menu')).toBeVisible();
    await win.keyboard.press('Escape');
    await expect(win.locator('#tools-menu')).toBeHidden();

    // A redraw of the list (as on a status change) keeps the search filter.
    await win.fill('.search', 'nothing-like-this');
    await expect(win.locator('.conn-item')).toHaveCount(0);
    await win.evaluate(() => { connections[0].status = 'offline'; renderSidebar(''); });
    await expect(win.locator('.conn-item')).toHaveCount(0);

    // Several messages are shown one above another, not on top of each other.
    await win.evaluate(() => { showToast('first'); showToast('❌ second'); });
    const ys = await win.locator('.toast').evaluateAll(els => els.map(e => Math.round(e.getBoundingClientRect().y)));
    expect(new Set(ys).size).toBe(ys.length);
    await win.locator('.toast', { hasText: 'second' }).click();
    await expect(win.locator('.toast', { hasText: 'second' })).toHaveCount(0);
  } finally { await app.close(); }
});

test('keyboard shortcuts: tabs, font size, and closing a live session asks first', async () => {
  const { startMockSsh } = require('./mock-ssh');
  const mock = await startMockSsh();
  const { app, win } = await launchApp();
  try {
    for (const name of ['One', 'Two']) {
      await win.keyboard.press('Control+Shift+N');
      await expect(win.locator('#m-name')).toBeFocused();          // a window takes the focus
      await expect(win.locator('.modal')).toHaveAttribute('role', 'dialog');
      await win.fill('#m-name', name);
      await win.fill('#m-host', '127.0.0.1');
      await win.fill('#m-port', String(mock.port));
      await win.fill('#m-user', 'testuser');
      await win.fill('#m-pass', 'testpass');
      await win.locator('#m-pass').press('Enter');
      await expect(win.locator('.conn-item', { hasText: name })).toBeVisible();
    }
    // A connection is reachable and usable from the keyboard.
    const one = win.locator('.conn-item', { hasText: 'One' });
    await expect(one.locator('.status-dot')).toHaveAttribute('title', 'not connected');
    await one.focus();
    await win.keyboard.press('Enter');
    await expect(one.locator('.status-dot.online')).toBeVisible({ timeout: 15000 });
    await win.locator('.conn-item', { hasText: 'Two' }).dblclick();
    await expect(win.locator('.conn-item .status-dot.online')).toHaveCount(2, { timeout: 15000 });
    await expect(win.locator('.tab.active')).toContainText('Two');

    await win.keyboard.press('Control+Tab');
    await expect(win.locator('.tab.active')).toContainText('One');
    await win.keyboard.press('Control+Shift+Tab');
    await expect(win.locator('.tab.active')).toContainText('Two');

    await win.keyboard.press('Control+Equal');
    expect(await win.evaluate(() => Object.values(terminals).map(e => e.term.options.fontSize))).toEqual([14, 14]);
    await win.keyboard.press('Control+Digit0');
    expect(await win.evaluate(() => Object.values(terminals)[0].term.options.fontSize)).toBe(13);

    // Closing a live session asks first; Escape keeps it.
    await win.keyboard.press('Control+Shift+W');
    await expect(win.locator('.modal')).toContainText('Close the session with "Two"?');
    await win.keyboard.press('Escape');
    await expect(win.locator('.tab')).toHaveCount(2);
    await win.locator('.tab.active .tab-close').click();
    await win.click('[data-action="confirm-modal"]');
    await expect(win.locator('.tab')).toHaveCount(1);
    await expect(win.locator('.tab.active')).toContainText('One');
  } finally { await app.close(); mock.close(); }
});
