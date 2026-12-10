const test = require('node:test');
const assert = require('node:assert');
const { createMcpServer } = require('../../lib/mcp');

const TOKEN = 'secret-token';

async function withServer(fn) {
  const server = createMcpServer({
    serverInfo: { name: 'test', version: '1.0.0' },
    instructions: 'hello',
    getToken: () => TOKEN,
    tools: [
      { name: 'echo', description: 'Echo', inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
        handler: async a => 'you said ' + a.text },
      { name: 'boom', description: 'Fails', inputSchema: { type: 'object', properties: {} },
        handler: async () => { throw 'it broke'; } },
    ],
  });
  const port = await server.listen(0);
  const post = (body, headers = {}) => fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}`, ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  const rpc = async (method, params, id = 1) => (await post({ jsonrpc: '2.0', id, method, params })).json();
  try { await fn({ port, post, rpc }); } finally { await server.close(); }
}

test('refuses requests without the right token', () => withServer(async ({ port, post }) => {
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  const none = await fetch(`http://127.0.0.1:${port}/mcp`, { method: 'POST', body });
  assert.strictEqual(none.status, 401);
  assert.strictEqual((await post(body, { Authorization: 'Bearer wrong' })).status, 401);
  assert.strictEqual((await post(body, { Authorization: 'Bearer ' + TOKEN + 'x' })).status, 401);
  assert.strictEqual((await post(body)).status, 200);
}));

test('refuses foreign origins and hosts (DNS rebinding)', () => withServer(async ({ port, post }) => {
  const body = { jsonrpc: '2.0', id: 1, method: 'ping' };
  assert.strictEqual((await post(body, { Origin: 'https://evil.example' })).status, 403);
  assert.strictEqual((await post(body, { Origin: 'http://localhost:3000' })).status, 200);
  // A raw request with a foreign Host header, as a rebound DNS name would send.
  const status = await new Promise((resolve, reject) => {
    const req = require('http').request({ host: '127.0.0.1', port, path: '/mcp', method: 'POST',
      headers: { Host: 'evil.example', Authorization: `Bearer ${TOKEN}` } }, res => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
  assert.strictEqual(status, 403);
}));

test('initialize negotiates the protocol version', () => withServer(async ({ rpc }) => {
  const known = await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'c', version: '1' } });
  assert.strictEqual(known.result.protocolVersion, '2025-03-26');
  assert.deepStrictEqual(known.result.capabilities, { tools: {} });
  assert.strictEqual(known.result.serverInfo.name, 'test');
  assert.strictEqual(known.result.instructions, 'hello');
  const unknown = await rpc('initialize', { protocolVersion: '1999-01-01' });
  assert.strictEqual(unknown.result.protocolVersion, '2025-06-18');
}));

test('lists and calls tools', () => withServer(async ({ rpc }) => {
  const list = await rpc('tools/list');
  assert.deepStrictEqual(list.result.tools.map(t => t.name), ['echo', 'boom']);
  assert.ok(!('handler' in list.result.tools[0]));

  const ok = await rpc('tools/call', { name: 'echo', arguments: { text: 'hi' } }, 7);
  assert.strictEqual(ok.id, 7);
  assert.deepStrictEqual(ok.result, { content: [{ type: 'text', text: 'you said hi' }], isError: false });

  // A tool failure is a result the agent can read, not a protocol error.
  const failed = await rpc('tools/call', { name: 'boom', arguments: {} });
  assert.deepStrictEqual(failed.result, { content: [{ type: 'text', text: 'it broke' }], isError: true });

  assert.strictEqual((await rpc('tools/call', { name: 'nope' })).error.code, -32602);
  assert.strictEqual((await rpc('no/such/method')).error.code, -32601);
}));

test('notifications get 202, bad JSON gets a parse error, other verbs 405', () => withServer(async ({ port, post }) => {
  const note = await post({ jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.strictEqual(note.status, 202);
  assert.strictEqual(await note.text(), '');

  const bad = await post('{not json');
  assert.strictEqual(bad.status, 400);
  assert.strictEqual((await bad.json()).error.code, -32700);

  const batch = await (await post([{ jsonrpc: '2.0', id: 1, method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/initialized' }])).json();
  assert.deepStrictEqual(batch, [{ jsonrpc: '2.0', id: 1, result: {} }]);

  const get = await fetch(`http://127.0.0.1:${port}/mcp`, { headers: { Authorization: `Bearer ${TOKEN}` } });
  assert.strictEqual(get.status, 405);
  const other = await fetch(`http://127.0.0.1:${port}/other`, { method: 'POST', headers: { Authorization: `Bearer ${TOKEN}` }, body: '{}' });
  assert.strictEqual(other.status, 404);
}));
