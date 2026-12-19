// Takes the README screenshots: `npm run screenshots`.
// The app runs in a hidden window against a throwaway profile and a local demo
// SSH server, so nothing from the real connection list ever gets into a picture.
const { _electron } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const { startDemoSsh, COMMANDS } = require('./demo-ssh');

const ROOT = path.join(__dirname, '..', '..');
const OUT = path.join(ROOT, 'docs', 'screenshots');
const TMP = path.join(ROOT, '.e2e-tmp');

const CONNECTIONS = [
  { name: 'web-01', host: 'web-01.example.com', user: 'deploy', group: 'Production', agent: 'ask' },
  { name: 'web-02', host: 'web-02.example.com', user: 'deploy', group: 'Production', agent: 'ask' },
  { name: 'db-01', host: 'db-01.example.com', user: 'postgres', group: 'Production', agent: 'readonly' },
  { name: 'staging-web', host: 'staging.example.com', user: 'staging', group: 'Staging', agent: 'full' },
  { name: 'staging-db', host: 'staging-db.example.com', user: 'postgres', group: 'Staging', agent: 'full' },
  { name: 'nas', host: '192.168.1.20', user: 'admin', group: 'Home lab', agent: 'off' },
  { name: 'pi-hole', host: '192.168.1.53', user: 'pi', group: 'Home lab', agent: 'off' },
];

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function addConnection(win, c, knownGroups) {
  await win.click('[data-action="open-modal-new"]');
  await win.fill('#m-name', c.name);
  await win.fill('#m-host', c.host);
  await win.fill('#m-user', c.user);
  await win.fill('#m-pass', 'demo');
  if (knownGroups.has(c.group)) {
    await win.selectOption('#m-group-select', c.group);
  } else {
    await win.selectOption('#m-group-select', '__new__');
    await win.fill('#m-group-new', c.group);
    knownGroups.add(c.group);
  }
  await win.selectOption('#m-agent', c.agent);
  await win.click('[data-action="save-conn"]');
  await win.waitForSelector('.modal', { state: 'detached' });
}

function terminalText(win) {
  return win.evaluate(() => {
    const entry = terminals[activeTabId];
    if (!entry) return '';
    const buf = entry.term.buffer.active;
    let text = '';
    for (let i = 0; i < buf.length; i++) text += buf.getLine(i).translateToString(true) + '\n';
    return text;
  });
}

async function waitForTerminal(win, needle) {
  for (let i = 0; i < 100; i++) {
    if ((await terminalText(win)).includes(needle)) return;
    await sleep(150);
  }
  throw new Error('terminal never showed: ' + needle);
}

async function run(win, command) {
  await win.keyboard.type(command, { delay: 5 });
  await win.keyboard.press('Enter');
  const out = COMMANDS[command];
  await waitForTerminal(win, out[out.length - 1].replace(/\x1b\[[0-9;]*m/g, '').trim().slice(0, 30));
}

async function shot(win, name) {
  await sleep(400);
  await win.screenshot({ path: path.join(OUT, name + '.png') });
  console.log('saved', name);
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  fs.mkdirSync(TMP, { recursive: true });
  const only = process.argv[2];
  const profile = fs.mkdtempSync(path.join(TMP, 'aossh-shots-'));
  const demo = await startDemoSsh();
  const app = await _electron.launch({
    args: ['-r', path.join(__dirname, 'net-hook.js'), ROOT, `--user-data-dir=${profile}`],
    env: { ...process.env, ELECTRON_ENABLE_LOGGING: '0', AOSSH_HIDE_WINDOW: '1', AOSSH_DEMO_PORT: String(demo.port) },
  });
  try {
    const win = await app.firstWindow();
    await win.waitForLoadState('domcontentloaded');
    await win.waitForSelector('.sidebar');

    const groups = new Set();
    for (const c of CONNECTIONS) await addConnection(win, c, groups);

    await win.locator('.conn-item', { hasText: 'staging-web' }).dblclick();
    await waitForTerminal(win, 'staging@staging-web');
    await win.locator('.conn-item', { hasText: 'web-01' }).dblclick();
    await waitForTerminal(win, 'deploy@web-01');
    await win.click('#terminal-container');
    await run(win, 'uptime');
    await run(win, 'df -h /');
    await run(win, 'systemctl status nginx');
    await run(win, 'docker ps');
    await shot(win, 'terminal');
    if (only === 'terminal') return;

    await win.click('[data-action="switch-tab-type"][data-tab-type="sftp"]');
    await win.waitForSelector('#file-list :text("docker-compose.yml")');
    await win.fill('#sftp-path-input', '/home/deploy');
    await win.press('#sftp-path-input', 'Enter');
    await win.waitForFunction(() => document.querySelector('#sftp-path-input')?.value === '/home/deploy' && document.querySelector('#file-list')?.textContent.includes('docker-compose.yml'));
    await win.click('#file-list');
    await shot(win, 'sftp');
    await win.click('[data-action="switch-tab-type"][data-tab-type="terminal"]');

    await win.click('[data-action="open-modal-new"]');
    await win.fill('#m-name', 'web-03');
    await win.fill('#m-host', 'web-03.example.com');
    await win.fill('#m-user', 'deploy');
    await win.fill('#m-pass', 'demo-password');
    await win.selectOption('#m-group-select', 'Production');
    await win.selectOption('#m-agent', 'ask');
    await win.locator('.modal h2').click();
    await shot(win, 'new-connection');
    await win.keyboard.press('Escape');
    await win.waitForSelector('.modal', { state: 'detached' });

    await win.click('[data-action="open-palette"]');
    await win.fill('#palette-input', 'web');
    await shot(win, 'command-palette');
    await win.keyboard.press('Escape');

    await win.click('[data-action="toggle-tools-menu"]');
    await win.click('[data-action="open-term-settings"]');
    await shot(win, 'terminal-settings');
    await win.keyboard.press('Escape');

    await win.click('[data-action="open-agent-settings"]');
    await win.click('#agent-enabled');
    await win.waitForSelector('#agent-token');
    await shot(win, 'agent-access');
    await win.keyboard.press('Escape');
  } finally {
    await app.close().catch(() => {});
    demo.close();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
})().catch((e) => { console.error(e); process.exit(1); });
