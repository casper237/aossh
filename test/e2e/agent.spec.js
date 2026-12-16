const { test, expect } = require('@playwright/test');
const { launchApp } = require('./helpers');
const { startMockSsh } = require('./mock-ssh');

// Agent access: the app's local MCP server, driven here the way an agent would -
// plain HTTP requests with the bearer token - against the in-process mock SSH server.
async function addConnection(win, port, name, access) {
  await win.click('[data-action="open-modal-new"]');
  await win.fill('#m-name', name);
  await win.fill('#m-host', '127.0.0.1');
  await win.fill('#m-port', String(port));
  await win.fill('#m-user', 'testuser');
  await win.fill('#m-pass', 'testpass');
  if (access) await win.selectOption('#m-agent', access);
  await win.click('[data-action="save-conn"]');
  await expect(win.locator('.conn-item', { hasText: name })).toBeVisible();
}

async function enableAgents(win) {
  await win.click('#agent-btn');
  await win.click('#agent-enabled');
  await expect(win.locator('#agent-url')).toHaveValue(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
  await win.click('.modal-actions [data-action="close-modal"]');
  return win.evaluate(() => window.api.agentStatus());
}

let rpcId = 0;
async function rpc(status, method, params, token = status.token) {
  const res = await fetch(status.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
  });
  return { status: res.status, body: res.status === 200 ? await res.json() : null };
}
// Returns { text, isError } of a tool call.
async function call(status, name, args = {}) {
  const { body } = await rpc(status, 'tools/call', { name, arguments: args });
  return { text: body.result.content[0].text, isError: body.result.isError };
}

test('agent access is off by default and the AI panel is gone', async () => {
  const { app, win } = await launchApp();
  try {
    await expect(win.locator('#agent-btn')).toBeVisible();
    await expect(win.locator('#ai-panel')).toHaveCount(0);
    await expect(win.locator('webview')).toHaveCount(0);
    const st = await win.evaluate(() => window.api.agentStatus());
    expect(st).toMatchObject({ enabled: false, running: false, url: null, token: null });

    await win.click('#agent-btn');
    await expect(win.locator('#agent-enabled')).not.toBeChecked();
    await expect(win.locator('#agent-url')).toHaveCount(0);
  } finally { await app.close(); }
});

test('the settings window gives ready-made configuration for each agent', async () => {
  const { app, win } = await launchApp();
  try {
    const st = await enableAgents(win);
    await win.click('#agent-btn');
    // The token is masked on screen; only the copied text carries it.
    await expect(win.locator('#agent-config')).toContainText('claude mcp add --transport http --scope user aossh ' + st.url);
    await expect(win.locator('#agent-config')).not.toContainText(st.token);
    const copied = kind => win.evaluate(k => agentConfigText(k), kind);
    expect(await copied('claude')).toBe(`claude mcp add --transport http --scope user aossh ${st.url} --header "Authorization: Bearer ${st.token}"`);

    await win.selectOption('#agent-kind', 'codex');
    await expect(win.locator('#agent-where')).toContainText('~/.codex/config.toml');
    await expect(win.locator('#agent-config')).toContainText('[mcp_servers.aossh]');
    expect(await copied('codex')).toBe(`[mcp_servers.aossh]\nurl = "${st.url}"\nhttp_headers = { "Authorization" = "Bearer ${st.token}" }`);

    await win.selectOption('#agent-kind', 'gemini');
    expect(JSON.parse(await copied('gemini'))).toEqual({ mcpServers: { aossh: { httpUrl: st.url, headers: { Authorization: `Bearer ${st.token}` } } } });
    await win.selectOption('#agent-kind', 'cursor');
    await expect(win.locator('#agent-where')).toContainText('~/.cursor/mcp.json');
    expect(JSON.parse(await copied('cursor'))).toEqual({ mcpServers: { aossh: { url: st.url, headers: { Authorization: `Bearer ${st.token}` } } } });

    // The choice is remembered.
    await win.click('.modal-actions [data-action="close-modal"]');
    await win.click('#agent-btn');
    await expect(win.locator('#agent-kind')).toHaveValue('cursor');
  } finally { await app.close(); }
});

test('an agent only reaches connections opened to it, and needs the token', async () => {
  const mock = await startMockSsh();
  const { app, win } = await launchApp();
  try {
    await addConnection(win, mock.port, 'Closed');            // default: off
    await addConnection(win, mock.port, 'Open', 'full');
    await expect(win.locator('.conn-item', { hasText: 'Open' }).locator('.conn-agent')).toHaveText('AI full');
    await expect(win.locator('.conn-item', { hasText: 'Closed' }).locator('.conn-agent')).toHaveCount(0);
    const st = await enableAgents(win);
    await expect(win.locator('#agent-btn')).toHaveClass(/active/);

    expect((await rpc(st, 'tools/list', {}, 'wrong-token')).status).toBe(401);
    const tools = (await rpc(st, 'tools/list')).body.result.tools.map(t => t.name);
    expect(tools).toEqual(['list_connections', 'run_command', 'sftp_list', 'sftp_read', 'sftp_write']);

    const list = await call(st, 'list_connections');
    expect(list.text).toContain('"Open"');
    expect(list.text).toContain('testuser@127.0.0.1');
    expect(list.text).not.toContain('Closed');
    expect(list.text).not.toContain('testpass');              // secrets never reach the agent

    const refused = await call(st, 'run_command', { connection: 'Closed', command: 'echo hi' });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain('No connection "Closed" is open to agents');
    expect(mock.stats.execs).toEqual([]);
  } finally { await app.close(); mock.close(); }
});

test('full access: commands and files work without questions and are logged', async () => {
  const mock = await startMockSsh();
  const { app, win } = await launchApp();
  try {
    await addConnection(win, mock.port, 'Open', 'full');
    const st = await enableAgents(win);

    const ok = await call(st, 'run_command', { connection: 'open', command: 'echo hello agent' });
    expect(ok).toEqual({ text: 'exit code: 0\nstdout:\nhello agent\n', isError: false });
    const failed = await call(st, 'run_command', { connection: 'Open', command: 'fail' });
    expect(failed).toEqual({ text: 'exit code: 3\nstderr:\nit failed\n', isError: false });

    const dir = await call(st, 'sftp_list', { connection: 'Open', path: '/' });
    expect(dir.text).toContain('/: 3 entries');
    expect(dir.text).toMatch(/^- +12 1970-01-01 00:00 readme\.txt$/m);
    expect(dir.text).toMatch(/^d +0 1970-01-01 00:00 subdir$/m);

    expect(await call(st, 'sftp_read', { connection: 'Open', path: '/readme.txt' })).toEqual({ text: 'hello world\n', isError: false });
    const denied = await call(st, 'sftp_read', { connection: 'Open', path: '/subdir' });
    expect(denied).toMatchObject({ isError: true, text: expect.stringContaining('is a directory') });

    const wrote = await call(st, 'sftp_write', { connection: 'Open', path: '/tmp/.aossh-agent.txt', content: 'from the agent' });
    expect(wrote).toEqual({ text: 'Wrote 14 bytes to /tmp/.aossh-agent.txt', isError: false });
    expect(mock.stats.tmpFiles.get('/tmp/.aossh-agent.txt').toString()).toBe('from the agent');
    await expect(win.locator('.agent-overlay')).toHaveCount(0);

    // Everything the agent did is visible to the user.
    await win.click('#agent-btn');
    await expect(win.locator('#agent-log')).toContainText('echo hello agent');
    await expect(win.locator('#agent-log')).toContainText('sftp_write');
    await expect(win.locator('#agent-open-count')).toContainText('1 of 1 connections are open to agents: Open');
  } finally { await app.close(); mock.close(); }
});

test('"ask" access: each command waits for the user, who can deny or allow it', async () => {
  const mock = await startMockSsh();
  const { app, win } = await launchApp();
  try {
    await addConnection(win, mock.port, 'Careful', 'ask');
    const st = await enableAgents(win);

    // Reading is allowed without a question.
    expect((await call(st, 'sftp_read', { connection: 'Careful', path: '/readme.txt' })).text).toBe('hello world\n');
    await expect(win.locator('.agent-overlay')).toHaveCount(0);

    const first = call(st, 'run_command', { connection: 'Careful', command: 'echo rm -rf everything' });
    await expect(win.locator('.agent-confirm')).toContainText('Run a command');
    await expect(win.locator('.agent-confirm')).toContainText('Careful');
    await expect(win.locator('.agent-detail')).toHaveText('echo rm -rf everything');
    expect(mock.stats.execs).toEqual([]);                     // nothing runs before the answer
    await win.click('[data-action="agent-deny"]');
    expect(await first).toMatchObject({ isError: true, text: expect.stringContaining('declined') });
    expect(mock.stats.execs).toEqual([]);
    await expect(win.locator('.agent-overlay')).toHaveCount(0);

    const second = call(st, 'run_command', { connection: 'Careful', command: 'echo fine' });
    await win.click('[data-action="agent-allow"]');
    expect(await second).toEqual({ text: 'exit code: 0\nstdout:\nfine\n', isError: false });
    expect(mock.stats.execs).toEqual(['echo fine']);

    // A request does not replace a window the user is working in.
    await win.click('[data-action="open-modal-new"]');
    await win.fill('#m-name', 'half typed');
    const third = call(st, 'sftp_write', { connection: 'Careful', path: '/tmp/.aossh-x', content: 'data' });
    await expect(win.locator('.agent-detail')).toContainText('/tmp/.aossh-x');
    await win.click('[data-action="agent-deny"]');
    expect((await third).isError).toBe(true);
    await expect(win.locator('#m-name')).toHaveValue('half typed');
    expect(mock.stats.tmpFiles.size).toBe(0);
  } finally { await app.close(); mock.close(); }
});

test('sudo: a root command follows the connection access and never shows the password', async () => {
  const mock = await startMockSsh();
  const { app, win } = await launchApp();
  try {
    await addConnection(win, mock.port, 'Open', 'full');
    await addConnection(win, mock.port, 'Careful', 'ask');
    await addConnection(win, mock.port, 'Look', 'readonly');
    const st = await enableAgents(win);

    // With ask access a root command waits for the user.
    const denied = call(st, 'run_command', { connection: 'Careful', command: 'echo reboot', sudo: true });
    await expect(win.locator('.agent-confirm')).toContainText('Run a command as root (sudo)');
    await expect(win.locator('.agent-detail')).toHaveText('echo reboot');
    expect(mock.stats.execs).toEqual([]);
    await win.click('[data-action="agent-deny"]');
    expect(await denied).toMatchObject({ isError: true, text: expect.stringContaining('declined') });
    expect(mock.stats.execs).toEqual([]);

    // With full access it runs straight away.
    const res = await call(st, 'run_command', { connection: 'Open', command: "echo it's root", sudo: true });
    await expect(win.locator('.agent-overlay')).toHaveCount(0);
    expect(res).toEqual({ text: "exit code: 0\nstdout:\nas root: it's root\n", isError: false });
    expect(res.text).not.toContain('testpass');
    // sudo got the saved password on stdin; the command itself was detached from it.
    expect(mock.stats.execs).toEqual(["LC_ALL=C sudo -S -p '' -- sh -c 'exec </dev/null\necho it'\\''s root'"]);

    // The same command without the flag runs as the login user, with no question.
    expect(await call(st, 'run_command', { connection: 'Open', command: 'echo plain' })).toEqual({ text: 'exit code: 0\nstdout:\nplain\n', isError: false });
    await expect(win.locator('.agent-overlay')).toHaveCount(0);

    // sudo written into the command itself cannot work; the agent is told what to do instead.
    const typed = await call(st, 'run_command', { connection: 'Open', command: 'sudo -n true' });
    expect(typed.text).toContain('sudo: a password is required');
    expect(typed.text).toContain('call run_command again with the argument "sudo": true');

    const ro = await call(st, 'run_command', { connection: 'Look', command: 'echo hi', sudo: true });
    expect(ro).toMatchObject({ isError: true, text: expect.stringContaining('read-only for agents') });
    await expect(win.locator('.agent-overlay')).toHaveCount(0);

    await win.click('#agent-btn');
    await expect(win.locator('#agent-log')).toContainText("sudo: echo it's root");
  } finally { await app.close(); mock.close(); }
});

test('read-only access refuses commands and writes; switching agents off stops the server', async () => {
  const mock = await startMockSsh();
  const { app, win } = await launchApp();
  try {
    await addConnection(win, mock.port, 'Look', 'readonly');
    const st = await enableAgents(win);

    expect((await call(st, 'sftp_list', { connection: 'Look', path: '/' })).isError).toBe(false);
    const cmd = await call(st, 'run_command', { connection: 'Look', command: 'echo hi' });
    expect(cmd).toMatchObject({ isError: true, text: expect.stringContaining('read-only for agents') });
    const write = await call(st, 'sftp_write', { connection: 'Look', path: '/tmp/.aossh-x', content: 'data' });
    expect(write).toMatchObject({ isError: true, text: expect.stringContaining('read-only for agents') });
    expect(mock.stats.execs).toEqual([]);
    expect(mock.stats.tmpFiles.size).toBe(0);
    await expect(win.locator('.agent-overlay')).toHaveCount(0);

    await win.click('#agent-btn');
    await win.click('#agent-enabled');
    await expect(win.locator('#agent-url')).toHaveCount(0);
    await expect(fetch(st.url, { method: 'POST', body: '{}' })).rejects.toThrow();
  } finally { await app.close(); mock.close(); }
});
