// Minimal Model Context Protocol server: Streamable HTTP transport, stateless,
// plain JSON responses (no SSE streams), tools only. Enough for agents such as
// Claude Code to list and call tools; nothing here knows about SSH.
const http = require('http');
const crypto = require('crypto');

const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const MAX_BODY = 8 * 1024 * 1024;
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
const errorText = e => String((e && e.message) || e);

// Constant-time comparison that does not leak the token length either.
function sameSecret(a, b) {
  const h = s => crypto.createHash('sha256').update(String(s)).digest();
  return crypto.timingSafeEqual(h(a), h(b));
}

// tools: [{ name, description, inputSchema, handler(args) → string | Promise<string> }]
// getToken(): the bearer token a client must present (falsy = refuse everyone).
function createMcpServer({ serverInfo, instructions, tools, getToken }) {
  const byName = new Map(tools.map(t => [t.name, t]));

  async function handleMessage(msg) {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== '2.0')
      return rpcError(msg && msg.id, -32600, 'Invalid Request');
    if (typeof msg.method !== 'string') return null;            // a response sent to us: ignore
    const isRequest = msg.id !== undefined && msg.id !== null;
    if (!isRequest) return null;                                // notification: no reply
    const ok = result => ({ jsonrpc: '2.0', id: msg.id, result });
    const params = (msg.params && typeof msg.params === 'object') ? msg.params : {};
    switch (msg.method) {
      case 'initialize':
        return ok({
          protocolVersion: PROTOCOL_VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : PROTOCOL_VERSIONS[0],
          capabilities: { tools: {} },
          serverInfo,
          ...(instructions ? { instructions } : {}),
        });
      case 'ping':
        return ok({});
      case 'tools/list':
        return ok({ tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
      case 'tools/call': {
        const tool = byName.get(params.name);
        if (!tool) return rpcError(msg.id, -32602, `Unknown tool: ${params.name}`);
        const args = (params.arguments && typeof params.arguments === 'object') ? params.arguments : {};
        // A failing tool is a normal result with isError, so the agent can read why.
        try {
          return ok({ content: [{ type: 'text', text: String(await tool.handler(args)) }], isError: false });
        } catch (e) {
          return ok({ content: [{ type: 'text', text: errorText(e) }], isError: true });
        }
      }
      default:
        return rpcError(msg.id, -32601, `Method not found: ${msg.method}`);
    }
  }

  function send(res, status, body, headers = {}) {
    const data = body === undefined ? '' : JSON.stringify(body);
    res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), ...headers });
    res.end(data);
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = []; let size = 0;
      req.on('data', c => {
        size += c.length;
        if (size > MAX_BODY) { reject(new Error('too large')); req.destroy(); return; }
        chunks.push(c);
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });
  }

  const server = http.createServer(async (req, res) => {
    try {
      // The server only listens on loopback. Refusing foreign Host / Origin values
      // keeps a web page from reaching it through DNS rebinding.
      const host = String(req.headers.host || '').replace(/:\d+$/, '').toLowerCase();
      if (!LOCAL_HOSTS.has(host)) return send(res, 403, { error: 'Forbidden host' });
      const origin = req.headers.origin;
      if (origin) {
        let oh = '';
        try { oh = new URL(origin).hostname.toLowerCase(); } catch {}
        if (!LOCAL_HOSTS.has(oh) && !LOCAL_HOSTS.has(`[${oh}]`)) return send(res, 403, { error: 'Forbidden origin' });
      }
      if (new URL(req.url, 'http://localhost').pathname !== '/mcp') return send(res, 404, { error: 'Not found' });

      const token = getToken();
      const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '');
      if (!token || !m || !sameSecret(m[1].trim(), token))
        return send(res, 401, { error: 'Missing or wrong bearer token' }, { 'WWW-Authenticate': 'Bearer' });

      // No server-initiated stream and no sessions: only POST is meaningful.
      if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' }, { Allow: 'POST' });

      let payload;
      try { payload = JSON.parse(await readBody(req)); }
      catch { return send(res, 400, rpcError(null, -32700, 'Parse error')); }

      if (Array.isArray(payload)) {
        if (!payload.length) return send(res, 400, rpcError(null, -32600, 'Invalid Request'));
        const replies = (await Promise.all(payload.map(handleMessage))).filter(Boolean);
        return replies.length ? send(res, 200, replies) : send(res, 202);
      }
      const reply = await handleMessage(payload);
      return reply ? send(res, 200, reply) : send(res, 202);
    } catch (e) {
      if (!res.headersSent) send(res, 500, rpcError(null, -32603, 'Internal error'));
      else res.destroy();
    }
  });

  return {
    handleMessage,
    // Resolves with the port actually bound (pass 0 to let the system choose).
    listen: (port, host = '127.0.0.1') => new Promise((resolve, reject) => {
      const onError = e => reject(e);
      server.once('error', onError);
      server.listen(port || 0, host, () => { server.off('error', onError); resolve(server.address().port); });
    }),
    close: () => new Promise(resolve => {
      if (!server.listening) return resolve();
      server.close(() => resolve());
      server.closeAllConnections();
    }),
  };
}

module.exports = { createMcpServer, PROTOCOL_VERSIONS };
