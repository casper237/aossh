// Minimal in-process SSH/SFTP server for E2E tests. No external server touched.
// Accepts testuser/testpass, opens a shell (echo), and serves a fixed SFTP listing.
const { Server, utils } = require('ssh2');
const crypto = require('crypto');
const fsc = require('fs').constants;

const STATUS = utils.sftp.STATUS_CODE;

function genHostKey() {
  return crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'pkcs1', format: 'pem' },
  }).privateKey;
}

function setupSftp(sftp, stats) {
  const dirs = new Map();
  let seq = 0;
  sftp.on('REALPATH', (reqid, p) => {
    const resolved = (p === '.' || p === '') ? '/' : p;
    sftp.name(reqid, [{ filename: resolved, longname: resolved, attrs: {} }]);
  });
  sftp.on('OPENDIR', (reqid, p) => {
    const h = Buffer.from(String(seq++));
    dirs.set(h.toString(), false);
    sftp.handle(reqid, h);
  });
  sftp.on('READDIR', (reqid, handle) => {
    const key = handle.toString();
    if (dirs.get(key)) return sftp.status(reqid, STATUS.EOF);
    dirs.set(key, true);
    sftp.name(reqid, [
      { filename: 'readme.txt', longname: '-rw-r--r-- 1 u u 12 Jan 1 00:00 readme.txt',
        attrs: { mode: fsc.S_IFREG | 0o644, size: 12, atime: 0, mtime: 0 } },
      { filename: 'secret.cfg', longname: '-rw------- 1 root root 11 Jan 1 00:00 secret.cfg',
        attrs: { mode: fsc.S_IFREG | 0o600, size: 11, atime: 0, mtime: 0 } },
      { filename: 'subdir', longname: 'drwxr-xr-x 1 u u 0 Jan 1 00:00 subdir',
        attrs: { mode: fsc.S_IFDIR | 0o755, size: 0, atime: 0, mtime: 0 } },
    ]);
  });
  const asDir = (reqid) => sftp.attrs(reqid, { mode: fsc.S_IFDIR | 0o755, size: 0, atime: 0, mtime: 0 });
  // Uploads are not implemented: record which files a client tried to write, then refuse.
  const README = Buffer.from('hello world\n');
  const files = new Map();
  sftp.on('OPEN', (reqid, filename, flags) => {
    if (utils.sftp.flagsToString(flags) === 'r' && filename === '/readme.txt') {
      const h = Buffer.from('f' + seq++);
      files.set(h.toString(), README);
      return sftp.handle(reqid, h);
    }
    // Readable only by root: the login user gets the same answer OpenSSH gives.
    if (filename === '/secret.cfg' || filename === '/protected.txt') return sftp.status(reqid, STATUS.PERMISSION_DENIED);
    // The app's private temp files (used for sudo uploads) are writable.
    if (filename.startsWith('/tmp/.aossh-')) {
      const h = Buffer.from('w' + seq++);
      writes.set(h.toString(), filename);
      stats.tmpFiles.set(filename, Buffer.alloc(0));
      return sftp.handle(reqid, h);
    }
    stats.opened.push(filename);
    sftp.status(reqid, STATUS.FAILURE);
  });
  sftp.on('FSTAT', (reqid, handle) => {
    const data = files.get(handle.toString());
    if (!data) return sftp.status(reqid, STATUS.FAILURE);
    sftp.attrs(reqid, { mode: fsc.S_IFREG | 0o644, size: data.length, atime: 0, mtime: 0 });
  });
  sftp.on('READ', (reqid, handle, offset, length) => {
    const data = files.get(handle.toString());
    if (!data) return sftp.status(reqid, STATUS.FAILURE);
    if (offset >= data.length) return sftp.status(reqid, STATUS.EOF);
    sftp.data(reqid, data.subarray(offset, offset + length));
  });
  const writes = new Map();   // write handle → temp file path
  sftp.on('WRITE', (reqid, handle, offset, data) => {
    const name = writes.get(handle.toString());
    if (!name) return sftp.status(reqid, STATUS.FAILURE);
    const old = stats.tmpFiles.get(name);
    const buf = Buffer.alloc(Math.max(old.length, offset + data.length));
    old.copy(buf); data.copy(buf, offset);
    stats.tmpFiles.set(name, buf);
    sftp.status(reqid, STATUS.OK);
  });
  sftp.on('FSETSTAT', (reqid) => sftp.status(reqid, STATUS.OK));
  sftp.on('REMOVE', (reqid, p) => { stats.tmpFiles.delete(p); sftp.status(reqid, STATUS.OK); });
  sftp.on('STAT', (reqid, p) => p === '/readme.txt'
    ? sftp.attrs(reqid, { mode: fsc.S_IFREG | 0o644, size: README.length, atime: 0, mtime: 0 })
    : asDir(reqid));
  sftp.on('LSTAT', asDir);
  sftp.on('CLOSE', (reqid, handle) => { dirs.delete(handle.toString()); files.delete(handle.toString()); sftp.status(reqid, STATUS.OK); });
}

function startMockSsh() {
  return new Promise((resolve) => {
    // rootFiles: files only root may touch; tmpFiles: the app's temp uploads in /tmp.
    const stats = { opened: [], execs: [], tmpFiles: new Map(),
      rootFiles: new Map([['/secret.cfg', Buffer.from('top secret\n')]]) };
    // `sudo -S -p '' -- sh -c '<cmd>'` as the app sends it for root reads and writes:
    // <cmd> is either  cat '<file>'  or  cat '<tmp>' > '<target>'.
    const SUDO_SH = "LC_ALL=C sudo -S -p '' -- sh -c ";
    const runAsRoot = (command) => {
      const inner = command.slice(SUDO_SH.length).replace(/'\\''/g, '\u0000').slice(1, -1).replace(/\u0000/g, "'");
      // An agent's command run as root: stdin detached, then the command itself.
      const agent = inner.match(/^exec <\/dev\/null\necho (.*)$/s);
      if (agent) return Buffer.from('as root: ' + agent[1] + '\n');
      const copy = inner.match(/^cat '([^']+)' > '([^']+)'$/);
      if (copy) {
        if (!stats.tmpFiles.has(copy[1])) return null;
        stats.rootFiles.set(copy[2], stats.tmpFiles.get(copy[1]));
        return Buffer.alloc(0);
      }
      const read = inner.match(/^cat '([^']+)'$/);
      return read && stats.rootFiles.has(read[1]) ? stats.rootFiles.get(read[1]) : null;
    };
    const server = new Server({ hostKeys: [genHostKey()] }, (client) => {
      client.on('authentication', (ctx) => {
        if (ctx.method === 'password' && ctx.username === 'testuser' && ctx.password === 'testpass') ctx.accept();
        else if (ctx.method === 'none') ctx.reject(['password']);
        else ctx.reject();
      });
      client.on('ready', () => {
        client.on('session', (accept) => {
          const session = accept();
          session.on('pty', (a) => a && a());
          session.on('shell', (a) => {
            const stream = a();
            stream.write('MOCK-SSH ready\r\n$ ');
            let line = '';
            stream.on('data', (d) => {
              stream.write(d);                             // echo typed input
              line += d.toString();
              if (!/[\r\n]/.test(line)) return;
              const cmd = line.trim(); line = '';
              if (cmd === 'exit') { stream.exit(0); stream.end(); }   // clean shell exit
              else if (cmd === 'drop') client.end();                  // connection lost, no exit status
            });
          });
          // `sudo cat` of the protected file: needs the login password on stdin.
          session.on('exec', (a, _reject, info) => {
            const stream = a();
            let stdin = '';
            stream.on('data', (d) => { stdin += d.toString(); });
            stream.on('end', () => {
              stats.execs.push(info.command);
              if (info.command.startsWith(SUDO_SH)) {
                const out = stdin === 'testpass\n' ? runAsRoot(info.command) : null;
                if (stdin !== 'testpass\n') { stream.stderr.write('Sorry, try again.\n'); stream.exit(1); }
                else if (out === null) { stream.stderr.write('cat: No such file or directory\n'); stream.exit(1); }
                else { stream.write(out); stream.exit(0); }
                return stream.end();
              }
              // Plain commands, as an agent runs them through the app's MCP server.
              if (info.command.startsWith('echo ')) {
                stream.write(info.command.slice(5) + '\n'); stream.exit(0);
                return stream.end();
              }
              if (info.command.startsWith('sudo -n ')) {   // sudo typed into the command: no password available
                stream.stderr.write('sudo: a password is required\n'); stream.exit(1);
                return stream.end();
              }
              if (info.command === 'fail') {
                stream.stderr.write('it failed\n'); stream.exit(3);
                return stream.end();
              }
              if (info.command ==="sudo -S -p '' cat -- '/secret.cfg'" && stdin === 'testpass\n') {
                stream.write('top secret\n'); stream.exit(0);
              } else {
                stream.stderr.write('sudo: a password is required\n'); stream.exit(1);
              }
              stream.end();
            });
          });
          session.on('sftp', (a) => setupSftp(a(), stats));
        });
      });
      client.on('error', () => {});
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({ port: server.address().port, stats, close: () => server.close() });
    });
  });
}

module.exports = { startMockSsh };
