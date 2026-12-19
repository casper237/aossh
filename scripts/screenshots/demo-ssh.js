// A local stand-in SSH server for README screenshots: it accepts any password,
// answers a few commands with canned output and serves a made-up file listing.
// Everything it shows is invented demo data.
const { Server, utils } = require('ssh2');
const crypto = require('crypto');
const fsc = require('fs').constants;

const STATUS = utils.sftp.STATUS_CODE;
const HOSTS = { deploy: 'web-01', staging: 'staging-web' };

const G = '\x1b[32m', B = '\x1b[34m', C = '\x1b[36m', Y = '\x1b[33m', D = '\x1b[2m', W = '\x1b[1m', R = '\x1b[0m';

const MOTD = [
  'Welcome to Ubuntu 24.04.1 LTS (GNU/Linux 6.8.0-49-generic x86_64)',
  '',
  '  System load:  0.21               Processes:             148',
  '  Usage of /:   38.4% of 77.35GB   Users logged in:       1',
  '  Memory usage: 41%                IPv4 address for eth0: 203.0.113.10',
  '',
  'Last login: Tue Dec 15 09:41:12 2026 from 198.51.100.24',
];

const COMMANDS = {
  uptime: [' 14:32:07 up 41 days,  3:12,  1 user,  load average: 0.21, 0.18, 0.15'],
  'df -h /': [
    'Filesystem      Size  Used Avail Use% Mounted on',
    '/dev/vda1        78G   30G   48G  39% /',
  ],
  'systemctl status nginx': [
    `${G}●${R} nginx.service - A high performance web server and a reverse proxy server`,
    `     Loaded: loaded (/usr/lib/systemd/system/nginx.service; ${G}enabled${R}; preset: ${G}enabled${R})`,
    `     Active: ${G}${W}active (running)${R} since Wed 2026-11-04 11:19:52 UTC; 1 month 11 days ago`,
    '       Docs: man:nginx(8)',
    '   Main PID: 912 (nginx)',
    '      Tasks: 5 (limit: 4614)',
    '     Memory: 14.2M (peak: 21.7M)',
    '     CGroup: /system.slice/nginx.service',
    '             ├─ 912 "nginx: master process /usr/sbin/nginx -g daemon on; master_process on;"',
    '             ├─4107 "nginx: worker process"',
    '             └─4108 "nginx: worker process"',
  ],
  'docker ps': [
    'CONTAINER ID   IMAGE                  COMMAND                  CREATED       STATUS       PORTS                      NAMES',
    '3f2a9c1d7b40   example/app:1.8.2      "node server.js"         12 days ago   Up 12 days   0.0.0.0:8080->8080/tcp     app-web',
    'a81e55c02f6e   example/app:1.8.2      "node worker.js"         12 days ago   Up 12 days                              app-worker',
    'c4d0b7a93e15   postgres:17            "docker-entrypoint.s…"   6 weeks ago   Up 5 weeks   127.0.0.1:5432->5432/tcp   postgres',
    '9b6f13e8d2a7   redis:7-alpine         "docker-entrypoint.s…"   6 weeks ago   Up 5 weeks   127.0.0.1:6379->6379/tcp   redis',
  ],
};

const day = (s) => Math.floor(new Date(s).getTime() / 1000);
const dir = (name, mtime) => ({ name, mode: fsc.S_IFDIR | 0o755, size: 4096, mtime: day(mtime) });
const file = (name, size, mtime, mode = 0o644) => ({ name, mode: fsc.S_IFREG | mode, size, mtime: day(mtime) });
const LISTING = [
  dir('app', '2026-12-14T10:02:00Z'),
  dir('backups', '2026-12-15T03:00:00Z'),
  dir('logs', '2026-12-15T14:30:00Z'),
  dir('releases', '2026-12-14T10:01:00Z'),
  file('.env.production', 612, '2026-11-20T08:15:00Z', 0o600),
  file('deploy.sh', 2184, '2026-12-01T16:40:00Z', 0o755),
  file('docker-compose.yml', 1873, '2026-12-14T09:58:00Z'),
  file('nginx.conf', 3420, '2026-11-04T11:18:00Z'),
  file('README.md', 4096, '2026-10-12T12:00:00Z'),
  file('release-2026-12-14.tar.gz', 48211456, '2026-12-14T10:00:00Z'),
];

function setupSftp(sftp, home) {
  const open = new Map();
  let seq = 0;
  sftp.on('REALPATH', (id, p) => {
    const resolved = (p === '.' || p === '') ? home : p;
    sftp.name(id, [{ filename: resolved, longname: resolved, attrs: {} }]);
  });
  sftp.on('OPENDIR', (id) => { const h = Buffer.from(String(seq++)); open.set(h.toString(), false); sftp.handle(id, h); });
  sftp.on('READDIR', (id, handle) => {
    const key = handle.toString();
    if (open.get(key)) return sftp.status(id, STATUS.EOF);
    open.set(key, true);
    sftp.name(id, LISTING.map(e => ({
      filename: e.name,
      longname: `${(e.mode & fsc.S_IFDIR) ? 'd' : '-'}rw-r--r-- 1 deploy deploy ${e.size} Dec 14 10:00 ${e.name}`,
      attrs: { mode: e.mode, size: e.size, uid: 1000, gid: 1000, atime: e.mtime, mtime: e.mtime },
    })));
  });
  const asDir = (id) => sftp.attrs(id, { mode: fsc.S_IFDIR | 0o755, size: 4096, uid: 1000, gid: 1000, atime: 0, mtime: 0 });
  sftp.on('STAT', asDir);
  sftp.on('LSTAT', asDir);
  sftp.on('OPEN', (id) => sftp.status(id, STATUS.PERMISSION_DENIED));
  sftp.on('CLOSE', (id, handle) => { open.delete(handle.toString()); sftp.status(id, STATUS.OK); });
}

function startDemoSsh() {
  const hostKey = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'pkcs1', format: 'pem' },
  }).privateKey;
  return new Promise((resolve) => {
    const server = new Server({ hostKeys: [hostKey] }, (client) => {
      let user = 'deploy';
      client.on('authentication', (ctx) => {
        user = ctx.username;
        if (ctx.method === 'password') ctx.accept();
        else ctx.reject(['password']);
      });
      client.on('ready', () => {
        client.on('session', (accept) => {
          const session = accept();
          const host = HOSTS[user] || 'server';
          const prompt = `${G}${W}${user}@${host}${R}:${B}${W}~${R}$ `;
          session.on('pty', (a) => a && a());
          session.on('window-change', (a) => a && a());
          session.on('shell', (a) => {
            const stream = a();
            stream.write(MOTD.join('\r\n') + '\r\n' + prompt);
            let line = '';
            stream.on('data', (d) => {
              for (const ch of d.toString()) {
                if (ch === '\r' || ch === '\n') {
                  const out = COMMANDS[line.trim()];
                  stream.write('\r\n' + (out ? out.join('\r\n') + '\r\n' : '') + prompt);
                  line = '';
                } else { line += ch; stream.write(ch); }
              }
            });
          });
          session.on('exec', (a) => { const s = a(); s.exit(0); s.end(); });
          session.on('sftp', (a) => setupSftp(a(), `/home/${user}`));
        });
      });
      client.on('error', () => {});
    });
    server.listen(0, '127.0.0.1', () => resolve({ port: server.address().port, close: () => server.close() }));
  });
}

module.exports = { startDemoSsh, COMMANDS };
