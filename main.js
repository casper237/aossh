const { app, BrowserWindow, ipcMain, dialog, shell, safeStorage, Menu, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const { Client } = require('ssh2');
const os = require('os');
const crypto = require('crypto');
const { ENC_PREFIX, VAULT_PREFIX, SCRYPT, deriveKey, gcmEncrypt, gcmDecrypt, isEncrypted, keyFingerprint } = require('./lib/crypto');
const { parseMobaXterm } = require('./lib/mobaxterm');
const { isNewerVersion } = require('./lib/version');
const { createMcpServer } = require('./lib/mcp');

// ── App settings (settings.json in userData) ────────────────────────────────────
// Read synchronously at startup because GPU switches must be set before `ready`.
const SETTING_TYPES = { disableGpu: 'boolean', gpuAutoDisabled: 'boolean' };
function settingsFile() { return path.join(app.getPath('userData'), 'settings.json'); }
function readSettings() {
  try { const s = JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); return (s && typeof s === 'object') ? s : {}; } catch { return {}; }
}
function writeSettings(s) {
  try { fs.writeFileSync(settingsFile(), JSON.stringify(s, null, 2)); return true; } catch { return false; }
}

// GPU acceleration is ON by default - the terminal's WebGL renderer needs it to
// draw crisp, artifact-free text in fast-redrawing TUIs. Some virtual machines /
// Windows Server hosts show a black screen with the GPU on, so there are three
// ways to turn it off, two of which work even when the window cannot render:
//   1. Settings → GPU acceleration (persisted as `disableGpu`)
//   2. the `--disable-gpu` command-line flag or AOSSH_DISABLE_GPU=1
//   3. automatically, after the GPU process crashes (see child-process-gone below)
const gpuOffByFlag = process.argv.includes('--disable-gpu') || process.env.AOSSH_DISABLE_GPU === '1';
const gpuOffAtStart = !!readSettings().disableGpu;
const gpuDisabled = gpuOffByFlag || gpuOffAtStart;
if (gpuDisabled) {
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('disable-gpu');
  app.commandLine.appendSwitch('in-process-gpu');
  // No `disable-software-rasterizer` here: leaving it out keeps WebGL available on
  // the software D3D driver, so the terminal stays on the WebGL renderer without a GPU.
}

// If the GPU process dies abnormally, persist software rendering so the next start
// is safe. With no live SSH sessions (the black-screen-at-startup case) restart
// right away; otherwise leave the running app alone and tell the user.
let gpuCrashHandled = false;
app.on('child-process-gone', (_e, details) => {
  if (details.type !== 'GPU' || gpuDisabled || gpuCrashHandled) return;
  if (details.reason === 'clean-exit' || details.reason === 'killed') return;
  gpuCrashHandled = true;
  const s = readSettings();
  s.disableGpu = true;
  s.gpuAutoDisabled = true;
  if (!writeSettings(s)) return;
  if (sessions.size === 0) { app.relaunch(); app.quit(); }
  else for (const w of BrowserWindow.getAllWindows()) w.webContents.send('app:gpuCrashed');
});

const sessions = new Map();

// ── Secret encryption at rest ───────────────────────────────────────────────────
// Two schemes:
//   enc:v1:  Windows DPAPI via Electron safeStorage (user-account bound; default).
//   enc:v2:  master-password vault - scrypt-derived key + AES-256-GCM (opt-in).
// When the vault is enabled and unlocked, secrets are written as v2; otherwise v1.
let vaultEnabled = false;   // mirrors vault.json { enabled }
let vaultKey = null;        // derived key Buffer, held only while unlocked

function vaultFile() { return path.join(app.getPath('userData'), 'vault.json'); }
function loadVaultMeta() { try { return JSON.parse(fs.readFileSync(vaultFile(), 'utf8')); } catch { return null; } }
function saveVaultMeta(m) { fs.writeFileSync(vaultFile(), JSON.stringify(m, null, 2)); }

function encryptSecret(s) {
  if (!s || typeof s !== 'string' || isEncrypted(s)) return s;
  if (vaultKey) return VAULT_PREFIX + gcmEncrypt(vaultKey, s);
  try {
    if (safeStorage.isEncryptionAvailable())
      return ENC_PREFIX + safeStorage.encryptString(s).toString('base64');
  } catch {}
  return s;
}
function decryptSecret(s) {
  if (typeof s !== 'string') return s;
  if (s.startsWith(VAULT_PREFIX)) {
    if (!vaultKey) return '';
    try { return gcmDecrypt(vaultKey, s.slice(VAULT_PREFIX.length)); } catch { return ''; }
  }
  if (s.startsWith(ENC_PREFIX)) {
    try { return safeStorage.decryptString(Buffer.from(s.slice(ENC_PREFIX.length), 'base64')); } catch { return ''; }
  }
  return s;
}

// ── Known hosts (TOFU host key pinning) ─────────────────────────────────────────
function knownHostsFile() { return path.join(app.getPath('userData'), 'known_hosts.json'); }
function loadKnownHosts() { try { return JSON.parse(fs.readFileSync(knownHostsFile(), 'utf8')); } catch { return {}; } }
function saveKnownHosts(kh) { try { fs.writeFileSync(knownHostsFile(), JSON.stringify(kh, null, 2)); } catch {} }

// AOSSH_HIDE_WINDOW=1 keeps the window off the screen (the automated tests use it
// so they do not pop up over whatever the user is doing). A hidden page would stop
// drawing, so background throttling is switched off with it.
const hideWindow = process.env.AOSSH_HIDE_WINDOW === '1';

// Where the window was left last time, if that place is still on a screen.
function savedWindowBounds() {
  const b = readSettings().windowBounds;
  if (hideWindow || !b || ![b.x, b.y, b.width, b.height].every(Number.isFinite)) return null;
  const visible = screen.getAllDisplays().some(d => {
    const a = d.workArea;
    return b.x < a.x + a.width - 100 && b.x + b.width > a.x + 100 && b.y >= a.y - 10 && b.y < a.y + a.height - 100;
  });
  return visible ? b : null;
}

function createWindow() {
  const saved = savedWindowBounds();
  const win = new BrowserWindow({
    width: 1280, height: 800,
    ...(saved ? { x: saved.x, y: saved.y, width: Math.max(900, saved.width), height: Math.max(600, saved.height) } : {}),
    minWidth: 900, minHeight: 600,
    frame: false,
    show: false,
    icon: path.join(__dirname, 'icon.ico'),
    backgroundColor: '#0d1117',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      enableBlinkFeatures: 'Clipboard',
      backgroundThrottling: !hideWindow,
    }
  });
  win.loadFile('renderer/index.html');
  win.once('ready-to-show', () => {
    if (hideWindow) return;
    if (saved && saved.maximized) win.maximize();
    win.show();
  });
  // F11 toggles full screen (the application menu that used to provide it is removed)
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown' || input.key !== 'F11' || input.control || input.alt || input.shift || input.meta) return;
    e.preventDefault();
    win.setFullScreen(!win.isFullScreen());
  });
  win.on('close', () => {
    if (hideWindow) return;
    writeSettings({ ...readSettings(), windowBounds: { ...win.getNormalBounds(), maximized: win.isMaximized() } });
  });
}

app.whenReady().then(() => {
  const m = loadVaultMeta();
  vaultEnabled = !!(m && m.enabled);
  // No application menu: its hidden accelerators (Ctrl+W closes the window, Ctrl+R
  // reloads, Ctrl+- zooms the page) would take keys that belong to the terminal.
  Menu.setApplicationMenu(null);
  createWindow();
  if (readSettings().agentEnabled) startAgentServer();
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

// An ssh2 client set up the way every AOSSH connection is: password or key file,
// keyboard-interactive answered with the saved password, and host key verification
// (TOFU / accept-new): trust the key on first connect, refuse if a previously-seen
// host later presents a different key (possible MITM).
// `hostKey` is filled in during the handshake: status 'new' | 'ok' | 'changed'.
function newSshClient({ host, port, username, password, privateKey }) {
  const conn = new Client();
  const connOpts = { host, port: port || 22, username };
  if (privateKey) connOpts.privateKey = fs.readFileSync(privateKey);
  else {
    connOpts.password = password;
    connOpts.tryKeyboard = true;
  }
  const hostKey = { id: `${host}:${port || 22}`, status: null, fp: null };
  connOpts.hostVerifier = (key, cb) => {
    hostKey.fp = keyFingerprint(key);
    const kh = loadKnownHosts();
    const known = kh[hostKey.id];
    if (!known) { kh[hostKey.id] = hostKey.fp; saveKnownHosts(kh); hostKey.status = 'new'; return cb(true); }
    if (known === hostKey.fp) { hostKey.status = 'ok'; return cb(true); }
    hostKey.status = 'changed'; return cb(false);
  };
  conn.on('keyboard-interactive', (_name, _instr, _lang, prompts, finish) => {
    // Respond to each prompt (usually just password) with the saved password
    finish(prompts.map(() => password));
  });
  return { conn, connOpts, hostKey };
}
const hostKeyChangedText = hk =>
  `Host key for ${hk.id} has CHANGED: possible man-in-the-middle attack. Connection refused. If this change is expected, remove the host from known_hosts.json and reconnect. Presented key: ${hk.fp}`;

// SSH Connect
ipcMain.handle('ssh:connect', (event, { id, host, port, username, password, privateKey }) => {
  return new Promise((resolve, reject) => {
    const { conn, connOpts, hostKey } = newSshClient({ host, port, username, password, privateKey });

    conn.on('ready', () => {
      conn.shell({ term: 'xterm-256color' }, (err, stream) => {
        if (err) return reject(err.message);
        // The login password is kept with the session only for "download through sudo".
        sessions.set(id, { conn, stream, sudoPassword: password || null });
        if (hostKey.status === 'new')
          event.sender.send(`ssh:data:${id}`, `\x1b[33m[AOSSH] New host key for ${hostKey.id} pinned: ${hostKey.fp}\x1b[0m\r\n`);
        stream.on('data', d => event.sender.send(`ssh:data:${id}`, d.toString()));
        stream.stderr.on('data', d => event.sender.send(`ssh:data:${id}`, d.toString()));
        // 'exit' with a status code means the remote shell ended by itself (`exit`,
        // logout, Ctrl+D). A dropped connection closes the stream without it, and a
        // shell killed by a signal reports no code - both count as an unclean close.
        let exitedCleanly = false;
        stream.on('exit', code => { if (code !== null && code !== undefined) exitedCleanly = true; });
        stream.on('close', () => {
          // A reconnect may already have stored a newer session under this id.
          if (sessions.get(id)?.stream === stream) sessions.delete(id);
          conn.end();
          if (!event.sender.isDestroyed()) event.sender.send(`ssh:closed:${id}`, { clean: exitedCleanly });
        });
        resolve({ ok: true });
      });
    });
    conn.on('error', err => {
      if (hostKey.status === 'changed') return reject(hostKeyChangedText(hostKey));
      reject(err.message);
    });
    conn.connect(connOpts);
  });
});

ipcMain.handle('ssh:write', (_, { id, data }) => {
  sessions.get(id)?.stream?.write(data);
});

ipcMain.handle('ssh:resize', (_, { id, cols, rows }) => {
  sessions.get(id)?.stream?.setWindow(rows, cols, 0, 0);
});

ipcMain.handle('ssh:disconnect', (_, { id }) => {
  const s = sessions.get(id);
  s?.conn?.end();
  sessions.delete(id);
});

// SFTP - shared subsystem per session
function clearSftp(id) {
  const s = sessions.get(id);
  if (s) s.sftp = null;
}

function getSftp(id) {
  return new Promise((resolve, reject) => {
    const s = sessions.get(id);
    if (!s) return reject('Not connected');
    if (s.sftp) return resolve(s.sftp);
    s.conn.sftp((err, sftp) => {
      if (err) return reject(err.message);
      s.sftp = sftp;
      sftp.on('end',   () => clearSftp(id));
      sftp.on('close', () => clearSftp(id));
      sftp.on('error', () => clearSftp(id));
      resolve(sftp);
    });
  });
}

function fastPutSmart(sftp, src, dest, step) {
  return new Promise((resolve, reject) => {
    sftp.fastPut(src, dest, { concurrency: 64, chunkSize: 65536, step }, err => {
      if (!err) return resolve();
      if (!String(err).toLowerCase().includes('failure')) return reject(err.message);
      sftp.fastPut(src, dest, { concurrency: 4, step }, err2 => err2 ? reject(err2.message) : resolve());
    });
  });
}

// Download counterpart of fastPutSmart: some servers refuse many parallel reads,
// so a failed fast transfer is retried once, sequentially.
function fastGetSmart(sftp, src, dest, step) {
  return new Promise((resolve, reject) => {
    sftp.fastGet(src, dest, { step }, err => {
      if (!err) return resolve();
      const msg = String(err.message || err).toLowerCase();
      if (msg.includes('permission denied') || msg.includes('no such file')) return reject(err.message);
      sftp.fastGet(src, dest, { concurrency: 1, step }, err2 => err2 ? reject(err2.message) : resolve());
    });
  });
}

// Native dialogs are opened as children of the app window; without a parent they
// can appear behind it and look as if nothing happened.
const dialogParent = event => BrowserWindow.fromWebContents(event.sender) || undefined;

// Run fn(sftp), retry once with a fresh channel unless error is definitively non-transient
async function withSftp(id, fn) {
  try {
    return await fn(await getSftp(id));
  } catch (err) {
    const msg = String(err).toLowerCase();
    if (msg.includes('permission denied') || msg.includes('no such file')) throw err;
    clearSftp(id);
    return fn(await getSftp(id));
  }
}

ipcMain.handle('sftp:list', (_, { id, remotePath }) =>
  withSftp(id, sftp => new Promise((resolve, reject) => {
    sftp.readdir(remotePath, (err, list) => {
      if (err) return reject(err.message);
      resolve(list.map(f => ({
        name: f.filename,
        type: f.attrs.isDirectory() ? 'dir' : 'file',
        size: f.attrs.size,
        modified: new Date(f.attrs.mtime * 1000).toLocaleString(),
        mtime: f.attrs.mtime,
      })).sort((a, b) => {
        if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
        return a.name.localeCompare(b.name);
      }));
    });
  }))
);

ipcMain.handle('sftp:download', async (event, { id, remotePath }) => {
  const name = path.posix.basename(remotePath);
  const { filePath } = await dialog.showSaveDialog(dialogParent(event), { defaultPath: name });
  if (!filePath) return { cancelled: true };
  try {
    await withSftp(id, sftp => fastGetSmart(sftp, remotePath, filePath,
      (transferred, chunk, total) => event.sender.send(`sftp:progress:${id}`, { name, transferred, total })));
    return { ok: true, filePath };
  } catch (err) {
    // The SFTP server answers exactly "Permission denied" when the login user may
    // not read the file (a local write error reads "EACCES: permission denied, …").
    // Remember the request so the renderer can offer to repeat it through sudo.
    if (!/^permission denied$/i.test(String(err).trim())) throw err;
    pendingSudoDownloads.set(id, { remotePath, filePath, name });
    return { denied: true, name };
  } finally {
    event.sender.send(`sftp:progress:${id}`, null);
  }
});

// ── Download through sudo ───────────────────────────────────────────────────────
// SFTP runs with the login user's rights and cannot elevate. For a file that user
// may not read, run `sudo cat` over the same SSH connection and save its output.
const pendingSudoDownloads = new Map();   // session id → { remotePath, filePath, name }
const shQuote = s => "'" + String(s).replace(/'/g, "'\\''") + "'";

function sudoCatToFile(conn, remotePath, filePath, password, onProgress) {
  return new Promise((resolve, reject) => {
    // With a password: -S reads it from stdin and -p '' keeps the prompt out of the
    // output. Without one: -n, so sudo fails at once instead of waiting for input.
    const cmd = (password ? "sudo -S -p '' " : 'sudo -n ') + 'cat -- ' + shQuote(remotePath);
    conn.exec(cmd, (err, stream) => {
      if (err) return reject(err.message);
      const partial = filePath + '.part';
      const out = fs.createWriteStream(partial);
      let stderr = '', transferred = 0, settled = false;
      const fail = msg => {
        if (settled) return; settled = true;
        out.destroy();
        fs.rm(partial, { force: true }, () => reject(msg));
      };
      out.on('error', e => fail(e.message));
      stream.on('data', d => { transferred += d.length; onProgress(transferred); });
      stream.stderr.on('data', d => { if (stderr.length < 2000) stderr += d.toString(); });
      stream.pipe(out);
      stream.on('close', code => {
        if (code !== 0) return fail(stderr.trim() || `sudo exited with code ${code}`);
        const done = () => {
          if (settled) return; settled = true;
          fs.rename(partial, filePath, e => e ? reject(e.message) : resolve());
        };
        out.writableFinished ? done() : out.once('finish', done).end();
      });
      // Closing stdin right after the password makes a wrong password fail
      // immediately instead of leaving sudo waiting for another attempt.
      stream.end(password ? password + '\n' : undefined);
    });
  });
}

ipcMain.handle('sftp:downloadSudo', async (event, { id }) => {
  const pending = pendingSudoDownloads.get(id);
  pendingSudoDownloads.delete(id);
  const s = sessions.get(id);
  if (!pending || !s) throw 'Nothing to download';
  const { remotePath, filePath, name } = pending;
  try {
    await sudoCatToFile(s.conn, remotePath, filePath, s.sudoPassword,
      transferred => event.sender.send(`sftp:progress:${id}`, { name, transferred, total: null }));
    return { ok: true, filePath };
  } finally {
    event.sender.send(`sftp:progress:${id}`, null);
  }
});

ipcMain.handle('sftp:downloadDir', async (event, { id, remotePath }) => {
  const { filePaths } = await dialog.showOpenDialog(dialogParent(event), { properties: ['openDirectory'] });
  if (!filePaths?.length) return { cancelled: true };
  const localBase = path.join(filePaths[0], path.basename(remotePath));
  return withSftp(id, async sftp => {
    let done = 0;
    async function downloadRecursive(remPath, localPath) {
      await fs.promises.mkdir(localPath, { recursive: true });
      const list = await new Promise((resolve, reject) =>
        sftp.readdir(remPath, (err, l) => err ? reject(err.message) : resolve(l))
      );
      const baseResolved = path.resolve(localBase);
      for (const item of list) {
        const fn = item.filename;
        // Guard against path traversal / zip-slip from a malicious server:
        // reject names with separators, dot-segments or NUL, and verify the
        // resolved local path stays inside the chosen destination folder.
        if (fn === '.' || fn === '..' || fn.includes('/') || fn.includes('\\') || fn.includes('\0')) continue;
        const rItem = remPath.replace(/\/$/, '') + '/' + fn;
        const lItem = path.join(localPath, fn);
        const resolved = path.resolve(lItem);
        if (resolved !== baseResolved && !resolved.startsWith(baseResolved + path.sep)) continue;
        if (item.attrs.isDirectory()) {
          await downloadRecursive(rItem, lItem);
        } else {
          event.sender.send(`sftp:progress:${id}`, { name: fn, transferred: done, total: null });
          await new Promise((resolve, reject) =>
            sftp.fastGet(rItem, lItem, {
              step: (transferred, chunk, total) =>
                event.sender.send(`sftp:progress:${id}`, { name: fn, transferred, total }),
            }, err => err ? reject(err.message) : resolve())
          );
          done++;
        }
      }
    }
    await downloadRecursive(remotePath, localBase);
    event.sender.send(`sftp:progress:${id}`, null);
    return { ok: true };
  });
});

// Pick local files for upload. The upload itself goes through sftp:uploadFiles
// after the renderer has asked about files that already exist on the server.
ipcMain.handle('sftp:pickFiles', async event => {
  const { filePaths } = await dialog.showOpenDialog(dialogParent(event), { properties: ['openFile', 'multiSelections'] });
  return filePaths || [];
});

ipcMain.handle('sftp:cancelUpload', (_, { id }) => { clearSftp(id); return { ok: true }; });

ipcMain.handle('sftp:delete', (_, { id, remotePath }) =>
  withSftp(id, sftp => new Promise((resolve, reject) => {
    sftp.unlink(remotePath, err => err ? reject(err.message) : resolve({ ok: true }));
  }))
);

ipcMain.handle('sftp:deleteDir', (_, { id, remotePath }) =>
  withSftp(id, async sftp => {
    async function rmrf(p) {
      const list = await new Promise((res, rej) =>
        sftp.readdir(p, (err, l) => err ? rej(err.message) : res(l))
      );
      for (const item of list) {
        const fn = item.filename;
        // Ignore any name a malicious server returns that could escape the target dir
        if (fn === '.' || fn === '..' || fn.includes('/') || fn.includes('\\') || fn.includes('\0')) continue;
        const full = p.replace(/\/$/, '') + '/' + fn;
        if (item.attrs.isDirectory()) await rmrf(full);
        else await new Promise((res, rej) =>
          sftp.unlink(full, err => err ? rej(err.message) : res())
        );
      }
      await new Promise((res, rej) =>
        sftp.rmdir(p, err => err ? rej(err.message) : res())
      );
    }
    await rmrf(remotePath);
    return { ok: true };
  })
);

ipcMain.handle('sftp:mkdir', (_, { id, remotePath }) =>
  withSftp(id, sftp => new Promise((resolve, reject) => {
    sftp.mkdir(remotePath, err => err ? reject(err.message) : resolve({ ok: true }));
  }))
);

ipcMain.handle('sftp:rename', (_, { id, oldPath, newPath }) =>
  withSftp(id, sftp => new Promise((resolve, reject) => {
    sftp.rename(oldPath, newPath, err => err ? reject(err.message) : resolve({ ok: true }));
  }))
);

ipcMain.handle('sftp:readFile', (_, { id, remotePath }) =>
  withSftp(id, sftp => new Promise((resolve, reject) => {
    const chunks = [];
    const stream = sftp.createReadStream(remotePath);
    stream.on('data', chunk => chunks.push(chunk));
    stream.on('end', () => resolve({ content: Buffer.concat(chunks).toString('utf8') }));
    stream.on('error', err => reject(err.message));
  }))
);

ipcMain.handle('sftp:writeFile', (_, { id, remotePath, content }) =>
  withSftp(id, sftp => new Promise((resolve, reject) => {
    const stream = sftp.createWriteStream(remotePath);
    stream.on('close', () => resolve({ ok: true }));
    stream.on('error', err => reject(err.message));
    stream.end(content);
  }))
);

ipcMain.handle('sftp:uploadFiles', (event, { id, remotePath, localPaths }) => {
  const remote = remotePath.replace(/\/$/, '');
  return withSftp(id, sftp => Promise.all(localPaths.map(localFile => {
    const name = path.basename(localFile);
    return fastPutSmart(sftp, localFile, remote + '/' + name,
      (transferred, chunk, total) => event.sender.send(`sftp:progress:${id}`, { name, transferred, total }));
  })).then(() => {
    event.sender.send(`sftp:progress:${id}`, null);
    return { ok: true, count: localPaths.length };
  }));
});

// ── sudo fallback for SFTP ──────────────────────────────────────────────────────
// SFTP runs as the login user, so root-owned files and folders are refused with
// "permission denied". When the user agrees, the same operation is repeated as
// root: data goes through a private temp file written over SFTP, and a `sudo`
// command (run over the same SSH connection) copies it into place or reads the
// target. The commands never read stdin, so the password line fed to `sudo -S`
// cannot end up in a file even when sudo does not ask for it (NOPASSWD / cached).
function sudoExec(id, password, command) {
  return new Promise((resolve, reject) => {
    const s = sessions.get(id);
    if (!s) return reject('Not connected');
    s.conn.exec(`LC_ALL=C sudo -S -p '' -- sh -c ${shQuote(command)}`, (err, stream) => {
      if (err) return reject(err.message);
      const out = [], errOut = [];
      stream.on('data', d => out.push(d));
      stream.stderr.on('data', d => errOut.push(d));
      stream.on('close', code => {
        if (code === 0) return resolve(Buffer.concat(out));
        const msg = Buffer.concat(errOut).toString('utf8').trim();
        if (/try again|incorrect password|no password was provided|a password is required/i.test(msg)) return reject('SUDO_AUTH');
        reject(msg || `sudo command failed (exit code ${code})`);
      });
      stream.end((password || '') + '\n');
    });
  });
}

// Write a temp file with writeTmp(sftp, tmpPath), then copy it over `target` as root.
// `cat > target` keeps the owner and mode of an existing file; the temp file is
// readable only by the login user and is always removed.
async function sudoPut(id, password, target, writeTmp) {
  const sftp = await getSftp(id);
  const tmp = `/tmp/.aossh-${crypto.randomBytes(8).toString('hex')}`;
  try {
    await writeTmp(sftp, tmp);
    await sudoExec(id, password, `cat ${shQuote(tmp)} > ${shQuote(target)}`);
  } finally {
    await new Promise(done => sftp.unlink(tmp, () => done()));
  }
}

ipcMain.handle('sftp:sudoUploadFiles', async (event, { id, remotePath, localPaths, password }) => {
  const remote = remotePath.replace(/\/$/, '');
  try {
    for (const localFile of localPaths) {
      const name = path.basename(localFile);
      await sudoPut(id, password, remote + '/' + name, (sftp, tmp) => new Promise((resolve, reject) =>
        sftp.fastPut(localFile, tmp, {
          mode: 0o600,
          step: (transferred, chunk, total) => event.sender.send(`sftp:progress:${id}`, { name, transferred, total }),
        }, err => err ? reject(err.message) : resolve())));
    }
    return { ok: true, count: localPaths.length };
  } finally {
    event.sender.send(`sftp:progress:${id}`, null);
  }
});

ipcMain.handle('sftp:sudoReadFile', async (_, { id, remotePath, password }) =>
  ({ content: (await sudoExec(id, password, `cat ${shQuote(remotePath)}`)).toString('utf8') }));

ipcMain.handle('sftp:sudoWriteFile', async (_, { id, remotePath, content, password }) => {
  await sudoPut(id, password, remotePath, (sftp, tmp) => new Promise((resolve, reject) => {
    const stream = sftp.createWriteStream(tmp, { mode: 0o600 });
    stream.on('close', () => resolve());
    stream.on('error', err => reject(err.message));
    stream.end(content);
  }));
  return { ok: true };
});

// Clipboard
ipcMain.handle('clipboard:read', () => {
  const { clipboard } = require('electron');
  return clipboard.readText();
});
ipcMain.handle('clipboard:write', (_, text) => {
  const { clipboard } = require('electron');
  clipboard.writeText(text);
});

ipcMain.handle('settings:get', () => {
  // Agent access has its own IPC (agent:*); its token never travels with the settings.
  const { agentToken, agentPort, agentEnabled, ...s } = readSettings();
  return { ...s, gpuOffByFlag, gpuOffAtStart };
});
// Merge a patch of known keys into settings.json. Returns false if nothing was saved.
ipcMain.handle('settings:set', (_, patch) => {
  if (!patch || typeof patch !== 'object') return false;
  const s = readSettings();
  for (const [k, v] of Object.entries(patch)) {
    if (typeof v !== SETTING_TYPES[k]) return false;
    s[k] = v;
  }
  return writeSettings(s);
});
// quit() rather than exit(): lets windows close and shutdown handlers run.
ipcMain.handle('app:relaunch', () => { app.relaunch(); app.quit(); });
const configPath = path.join(app.getPath('userData'), 'connections.json');

ipcMain.handle('config:load', () => {
  if (vaultEnabled && !vaultKey) return [];   // locked - renderer must unlock first
  try {
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    const arr = Array.isArray(raw) ? raw : [];
    // One-time migration: if any secret is still plaintext (from before encryption
    // was added, or an imported file), re-encrypt the whole store on disk now.
    const hasPlaintext = arr.some(c => c && typeof c.password === 'string' && c.password && !isEncrypted(c.password));
    if (hasPlaintext && (vaultKey || safeStorage.isEncryptionAvailable())) {
      try { fs.writeFileSync(configPath, JSON.stringify(arr.map(c => ({ ...c, password: encryptSecret(c.password) })), null, 2)); } catch {}
    }
    return arr.map(c => ({ ...c, password: decryptSecret(c.password) }));
  } catch { return []; }
});

ipcMain.handle('config:save', (_, data) => {
  if (vaultEnabled && !vaultKey) return { ok: false, error: 'Vault locked' };
  const toStore = (Array.isArray(data) ? data : []).map(c => ({ ...c, password: encryptSecret(c.password) }));
  fs.writeFileSync(configPath, JSON.stringify(toStore, null, 2));
  return { ok: true };
});

ipcMain.handle('dialog:browse', async (_, opts) => {
  const { filePaths } = await dialog.showOpenDialog({
    title: opts?.title || 'Select File',
    filters: opts?.filters || [{ name: 'All Files', extensions: ['*'] }],
    properties: ['openFile'],
  });
  return filePaths?.[0] || null;
});

ipcMain.handle('config:export', async () => {
  const warn = await dialog.showMessageBox({
    type: 'warning',
    buttons: ['Cancel', 'Export anyway'],
    defaultId: 0,
    cancelId: 0,
    title: 'Export Connections',
    message: 'The exported file will contain your passwords in readable form.',
    detail: 'This is required so the file can be imported on another machine. Keep it somewhere safe and do not share it: anyone who opens it can read your saved passwords.',
  });
  if (warn.response !== 1) return { cancelled: true };
  const { filePath } = await dialog.showSaveDialog({
    title: 'Export Connections',
    defaultPath: 'aossh-connections.json',
    filters: [{ name: 'JSON', extensions: ['json'] }],
  });
  if (!filePath) return { cancelled: true };
  let data = [];
  try { data = JSON.parse(fs.readFileSync(configPath, 'utf8')); } catch {}
  const plain = (Array.isArray(data) ? data : []).map(c => ({ ...c, password: decryptSecret(c.password) }));
  fs.writeFileSync(filePath, JSON.stringify(plain, null, 2));
  return { ok: true };
});

// Passphrase-encrypted, portable export (scrypt + AES-256-GCM). Unlike the DPAPI
// store this can be decrypted on another machine with the passphrase.
ipcMain.handle('config:exportEncrypted', async (_, passphrase) => {
  if (!passphrase || String(passphrase).length < 6) return { error: 'Passphrase too short' };
  const { filePath } = await dialog.showSaveDialog({
    title: 'Export Connections (encrypted)',
    defaultPath: 'aossh-connections.aossh',
    filters: [{ name: 'AOSSH encrypted export', extensions: ['aossh'] }],
  });
  if (!filePath) return { cancelled: true };
  let data = [];
  try { data = JSON.parse(fs.readFileSync(configPath, 'utf8')); } catch {}
  const plain = (Array.isArray(data) ? data : []).map(c => ({ ...c, password: decryptSecret(c.password) }));
  const salt = crypto.randomBytes(16).toString('base64');
  const key = deriveKey(passphrase, salt);
  const blob = gcmEncrypt(key, JSON.stringify(plain));
  fs.writeFileSync(filePath, JSON.stringify({ aossh_encrypted: 1, kdf: 'scrypt', N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, salt, data: blob }, null, 2));
  return { ok: true };
});

ipcMain.handle('config:import:mobaxterm', async () => {
  const { filePaths } = await dialog.showOpenDialog({
    title: 'Import from MobaXterm',
    filters: [{ name: 'MobaXterm Sessions', extensions: ['mxtsessions'] }],
    properties: ['openFile'],
  });
  if (!filePaths?.length) return { cancelled: true };
  try {
    const text = fs.readFileSync(filePaths[0], 'utf8');
    const data = parseMobaXterm(text).map(c => ({ id: Date.now() + Math.random(), status: 'offline', ...c }));
    return { ok: true, data };
  } catch(e) { return { error: e.message }; }
});

let _pendingImportRaw = null;   // stashed encrypted-import file awaiting its passphrase

ipcMain.handle('config:import', async () => {
  const { filePaths } = await dialog.showOpenDialog({
    title: 'Import Connections',
    filters: [{ name: 'AOSSH export', extensions: ['json', 'aossh'] }, { name: 'All Files', extensions: ['*'] }],
    properties: ['openFile'],
  });
  if (!filePaths?.length) return { cancelled: true };
  try {
    const parsed = JSON.parse(fs.readFileSync(filePaths[0], 'utf8'));
    if (parsed && parsed.aossh_encrypted) { _pendingImportRaw = parsed; return { encrypted: true }; }
    if (!Array.isArray(parsed)) return { error: 'Invalid format' };
    return { ok: true, data: parsed };
  } catch(e) { return { error: 'Invalid file: ' + e.message }; }
});

ipcMain.handle('config:importDecrypt', (_, passphrase) => {
  const p = _pendingImportRaw;
  if (!p) return { error: 'Nothing to decrypt' };
  try {
    const key = deriveKey(passphrase, p.salt, { N: p.N, r: p.r, p: p.p });
    const arr = JSON.parse(gcmDecrypt(key, p.data));
    if (!Array.isArray(arr)) return { error: 'Invalid format' };
    _pendingImportRaw = null;
    return { ok: true, data: arr };
  } catch { return { error: 'Wrong passphrase' }; }
});

// Check for updates via GitHub releases
ipcMain.handle('app:checkUpdate', () => {
  return new Promise((resolve) => {
    const https = require('https');
    const req = https.get({
      hostname: 'api.github.com',
      path: '/repos/casper237/aossh/releases/latest',
      headers: { 'User-Agent': 'AOSSH' },
    }, res => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          const latestRaw = (json.tag_name || '').replace(/^v/, '');
          const currentVersion = app.getVersion();
          const hasUpdate = isNewerVersion(currentVersion, latestRaw);
          resolve({ currentVersion, latestVersion: latestRaw, url: json.html_url || '', hasUpdate });
        } catch { resolve({ hasUpdate: false }); }
      });
    });
    req.on('error', () => resolve({ hasUpdate: false }));
    req.setTimeout(8000, () => { req.destroy(); resolve({ hasUpdate: false }); });
  });
});

ipcMain.handle('app:openExternal', (_, url) => {
  if (typeof url === 'string' && /^https?:\/\//i.test(url)) return shell.openExternal(url);
  return false;
});
ipcMain.handle('app:getVersion', () => app.getVersion());

// ── Master-password vault ───────────────────────────────────────────────────────
// Re-encrypt every stored secret from one key/scheme to another, in one pass.
function reencryptStore(mapSecret) {
  let arr = [];
  try { arr = JSON.parse(fs.readFileSync(configPath, 'utf8')); } catch {}
  arr = Array.isArray(arr) ? arr : [];
  fs.writeFileSync(configPath, JSON.stringify(arr.map(c => ({ ...c, password: mapSecret(c.password) })), null, 2));
}

ipcMain.handle('vault:status', () => ({ enabled: vaultEnabled, unlocked: !!vaultKey }));

ipcMain.handle('vault:unlock', (_, password) => {
  const m = loadVaultMeta();
  if (!m || !m.enabled) return { ok: false, error: 'Vault not enabled' };
  try {
    const key = deriveKey(password, m.salt);
    gcmDecrypt(key, m.verifier);   // throws on wrong password (GCM auth fails)
    vaultKey = key;
    return { ok: true };
  } catch { return { ok: false, error: 'Wrong password' }; }
});

ipcMain.handle('vault:lock', () => { vaultKey = null; agentDropAll(); return { ok: true }; });

ipcMain.handle('vault:enable', (_, password) => {
  if (vaultEnabled) return { ok: false, error: 'Already enabled' };
  if (!password || String(password).length < 6) return { ok: false, error: 'Password too short' };
  try {
    const salt = crypto.randomBytes(16).toString('base64');
    const key = deriveKey(password, salt);
    const verifier = gcmEncrypt(key, 'AOSSH-VAULT-OK');
    // Decrypt each secret with the CURRENT scheme (DPAPI/plaintext), then re-encrypt
    // with the vault key. vaultKey is still null here, so decryptSecret uses v1/plain.
    reencryptStore(pw => { const plain = decryptSecret(pw); return plain ? VAULT_PREFIX + gcmEncrypt(key, plain) : plain; });
    saveVaultMeta({ enabled: true, kdf: 'scrypt', salt, N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, keyLen: SCRYPT.keyLen, verifier });
    vaultKey = key;
    vaultEnabled = true;
    return { ok: true };
  } catch (e) { return { ok: false, error: String(e.message || e) }; }
});

ipcMain.handle('vault:disable', (_, password) => {
  const m = loadVaultMeta();
  if (!m || !m.enabled) return { ok: false, error: 'Not enabled' };
  let key;
  try { key = deriveKey(password, m.salt); gcmDecrypt(key, m.verifier); }
  catch { return { ok: false, error: 'Wrong password' }; }
  try {
    // Decrypt v2 with the vault key, then re-encrypt with DPAPI (or leave plaintext).
    reencryptStore(pw => {
      let plain = pw;
      if (typeof pw === 'string' && pw.startsWith(VAULT_PREFIX)) { try { plain = gcmDecrypt(key, pw.slice(VAULT_PREFIX.length)); } catch { plain = ''; } }
      if (!plain || isEncrypted(plain)) return plain;
      try { if (safeStorage.isEncryptionAvailable()) return ENC_PREFIX + safeStorage.encryptString(plain).toString('base64'); } catch {}
      return plain;
    });
    try { fs.unlinkSync(vaultFile()); } catch {}
    vaultKey = null; vaultEnabled = false;
    return { ok: true };
  } catch (e) { return { ok: false, error: String(e.message || e) }; }
});

ipcMain.handle('vault:change', (_, { oldPassword, newPassword }) => {
  const m = loadVaultMeta();
  if (!m || !m.enabled) return { ok: false, error: 'Not enabled' };
  if (!newPassword || String(newPassword).length < 6) return { ok: false, error: 'Password too short' };
  let oldKey;
  try { oldKey = deriveKey(oldPassword, m.salt); gcmDecrypt(oldKey, m.verifier); }
  catch { return { ok: false, error: 'Wrong current password' }; }
  try {
    const salt = crypto.randomBytes(16).toString('base64');
    const newKey = deriveKey(newPassword, salt);
    const verifier = gcmEncrypt(newKey, 'AOSSH-VAULT-OK');
    reencryptStore(pw => {
      let plain = pw;
      if (typeof pw === 'string' && pw.startsWith(VAULT_PREFIX)) { try { plain = gcmDecrypt(oldKey, pw.slice(VAULT_PREFIX.length)); } catch { plain = ''; } }
      return plain ? VAULT_PREFIX + gcmEncrypt(newKey, plain) : plain;
    });
    saveVaultMeta({ ...m, salt, verifier });
    vaultKey = newKey;
    return { ok: true };
  } catch (e) { return { ok: false, error: String(e.message || e) }; }
});

ipcMain.handle('vault:secretCount', () => {
  let arr = [];
  try { arr = JSON.parse(fs.readFileSync(configPath, 'utf8')); } catch {}
  arr = Array.isArray(arr) ? arr : [];
  return arr.filter(c => c && typeof c.password === 'string' && c.password.length > 0).length;
});

ipcMain.handle('vault:reset', () => {
  // Forgotten password: wipe saved passwords (unrecoverable), keep connections, disable vault.
  try { reencryptStore(() => ''); } catch {}
  try { fs.unlinkSync(vaultFile()); } catch {}
  vaultKey = null; vaultEnabled = false;
  return { ok: true };
});

// ── Agent access (MCP server) ───────────────────────────────────────────────────
// Lets an AI agent (Claude Code and other MCP clients) work on the saved servers
// through a local MCP endpoint: http://127.0.0.1:<port>/mcp with a bearer token.
// Off by default. Passwords and keys never leave this process: the agent names a
// connection and AOSSH opens its own SSH connection for it (separate from the
// terminal tabs). Each connection carries `agentAccess`:
//   off (default) - invisible to agents
//   readonly      - list folders and read files only
//   ask           - as readonly, plus commands and file writes the user approves one by one
//   full          - commands and file writes without asking
const AGENT_IDLE_MS = 5 * 60 * 1000;      // an unused agent SSH connection is closed after this
const AGENT_CONFIRM_MS = 120 * 1000;      // an unanswered approval counts as "no"
const AGENT_OUTPUT_CAP = 256 * 1024;      // per stream of a command
const AGENT_READ_CAP = 1024 * 1024;
const AGENT_ACCESS_NOTE = {
  readonly: 'read-only: sftp_list and sftp_read',
  ask: 'commands and file writes need the user\'s approval in AOSSH',
  full: 'full access, including commands as root (sudo)',
};

const agent = { server: null, port: null, token: null, error: null };
const agentConns = new Map();      // connection id → { key, client, sftp, busy, timer, ready }
const agentLog = [];               // recent actions, newest last
const agentConfirms = new Map();   // approval id → settle(answer)
let agentConfirmSeq = 0;

const clip = (s, n) => { s = String(s); return s.length > n ? s.slice(0, n) + '…' : s; };
const agentWindow = () => BrowserWindow.getAllWindows().find(w => !w.isDestroyed());

function agentRecord(connection, tool, detail, result) {
  const entry = { time: Date.now(), connection, tool, detail: clip(detail, 300), result: clip(result, 200) };
  agentLog.push(entry);
  if (agentLog.length > 200) agentLog.shift();
  const w = agentWindow();
  if (w) w.webContents.send('agent:activity', entry);
}

function agentConnections() {
  if (vaultEnabled && !vaultKey) throw 'AOSSH is locked with its master password. Ask the user to unlock it in the app.';
  let arr = [];
  try { arr = JSON.parse(fs.readFileSync(configPath, 'utf8')); } catch {}
  return (Array.isArray(arr) ? arr : []).filter(c => c && AGENT_ACCESS_NOTE[c.agentAccess]);
}

// `ref` is a connection name (case-insensitive) or its id from list_connections.
function agentResolve(ref) {
  if (typeof ref !== 'string' && typeof ref !== 'number') throw 'Missing "connection": pass a name from list_connections.';
  const want = String(ref).trim();
  const all = agentConnections();
  let found = all.filter(c => String(c.id) === want);
  if (!found.length) found = all.filter(c => String(c.name).toLowerCase() === want.toLowerCase());
  if (!found.length) throw `No connection "${want}" is open to agents. Call list_connections to see the available ones; the user decides which connections agents may use.`;
  if (found.length > 1) throw `Several connections are named "${want}". Use the id instead: ${found.map(c => `${c.id} (${c.username}@${c.host})`).join(', ')}.`;
  const c = found[0];
  return { ...c, password: decryptSecret(c.password) };
}

function agentDrop(id) {
  const e = agentConns.get(id);
  if (!e) return;
  agentConns.delete(id);
  clearTimeout(e.timer);
  try { e.client.end(); } catch {}
}
function agentDropAll() { for (const id of [...agentConns.keys()]) agentDrop(id); }

// Run fn(entry) on the agent's SSH connection to `c`, opening it when needed.
async function agentUse(c, fn) {
  const key = crypto.createHash('sha256')
    .update(JSON.stringify([c.host, c.port, c.username, c.password, c.privateKey])).digest('hex');
  let e = agentConns.get(c.id);
  if (e && e.key !== key) { agentDrop(c.id); e = null; }   // the connection was edited
  if (!e) {
    const { conn, connOpts, hostKey } = newSshClient({ host: c.host, port: c.port, username: c.username, password: c.password, privateKey: c.privateKey || null });
    const entry = e = { key, client: conn, sftp: null, busy: 0, timer: null };
    const forget = () => { if (agentConns.get(c.id) === entry) agentConns.delete(c.id); clearTimeout(entry.timer); };
    e.ready = new Promise((resolve, reject) => {
      conn.on('ready', () => resolve());
      conn.on('error', err => { forget(); reject(hostKey.status === 'changed' ? hostKeyChangedText(hostKey) : `SSH connection to ${hostKey.id} failed: ${err.message}`); });
      conn.on('close', forget);
      conn.connect({ ...connOpts, readyTimeout: 20000 });
    });
    e.ready.catch(() => {});
    agentConns.set(c.id, e);
  }
  clearTimeout(e.timer);
  e.busy++;
  try {
    await e.ready;
    return await fn(e);
  } finally {
    e.busy--;
    if (!e.busy && agentConns.get(c.id) === e) e.timer = setTimeout(() => agentDrop(c.id), AGENT_IDLE_MS);
  }
}

function agentSftp(e) {
  return new Promise((resolve, reject) => {
    if (e.sftp) return resolve(e.sftp);
    e.client.sftp((err, sftp) => {
      if (err) return reject(`SFTP is not available: ${err.message}`);
      e.sftp = sftp;
      const clear = () => { if (e.sftp === sftp) e.sftp = null; };
      sftp.on('end', clear); sftp.on('close', clear); sftp.on('error', clear);
      resolve(sftp);
    });
  });
}

// Collects command output up to a cap and reports how much was dropped.
function cappedOutput(cap) {
  const chunks = []; let kept = 0, total = 0;
  return {
    add(d) { total += d.length; if (kept < cap) { const part = d.subarray(0, cap - kept); chunks.push(part); kept += part.length; } },
    text() { return Buffer.concat(chunks).toString('utf8') + (total > kept ? `\n[truncated: ${total - kept} more bytes not shown]` : ''); },
  };
}

// No TTY. `stdin` (used only to hand sudo its password) is written and closed at
// once, so a command that waits for input sees end-of-file.
function agentExec(e, command, timeoutMs, stdin) {
  return new Promise((resolve, reject) => {
    e.client.exec(command, (err, stream) => {
      if (err) return reject(`Could not start the command: ${err.message}`);
      const out = cappedOutput(AGENT_OUTPUT_CAP), errOut = cappedOutput(AGENT_OUTPUT_CAP);
      let done = false;
      const finish = r => { if (done) return; done = true; clearTimeout(timer); resolve({ stdout: out.text(), stderr: errOut.text(), ...r }); };
      const timer = setTimeout(() => {
        try { stream.signal('KILL'); } catch {}
        try { stream.close(); } catch {}
        finish({ timedOut: true });
      }, timeoutMs);
      stream.on('data', d => out.add(d));
      stream.stderr.on('data', d => errOut.add(d));
      stream.on('close', (code, signal) => finish({ code, signal }));
      stream.end(stdin);
    });
  });
}

// Ask the user in the app window. Resolves 'allow' | 'deny' | 'timeout' | 'nowindow'.
function agentConfirm(c, title, detail) {
  const win = agentWindow();
  if (!win) return Promise.resolve('nowindow');
  return new Promise(resolve => {
    const id = ++agentConfirmSeq;
    const settle = answer => {
      if (!agentConfirms.delete(id)) return;
      clearTimeout(timer);
      if (!win.isDestroyed()) win.webContents.send('agent:confirmDone', { id });
      resolve(answer);
    };
    const timer = setTimeout(() => settle('timeout'), AGENT_CONFIRM_MS);
    agentConfirms.set(id, settle);
    win.webContents.send('agent:confirm', {
      id, title, detail: clip(detail, 20000),
      connection: c.name, target: `${c.username}@${c.host}:${c.port || 22}`,
    });
    if (!win.isFocused() && !hideWindow) win.flashFrame(true);
  });
}

// Gate for everything that changes the server (commands, file writes).
async function agentAuthorize(c, title, detail) {
  if (c.agentAccess === 'full') return;
  if (c.agentAccess !== 'ask' && c.agentAccess !== 'full')
    throw `"${c.name}" is read-only for agents: only sftp_list and sftp_read are allowed. Only the user can change this, in AOSSH (Edit connection → Agent access).`;
  const answer = await agentConfirm(c, title, detail);
  if (answer === 'allow') return;
  throw answer === 'deny' ? 'The user declined this action in AOSSH. Do not retry it without asking the user.'
    : answer === 'timeout' ? 'The user did not answer the approval request in AOSSH in time. Ask the user before retrying.'
    : 'AOSSH has no open window to ask the user for approval.';
}

const argText = (args, name, allowEmpty) => {
  const v = args[name];
  if (typeof v !== 'string' || (!allowEmpty && !v.trim())) throw `Missing "${name}" (a string is required).`;
  return v;
};
const CONNECTION_ARG = { type: 'string', description: 'Connection name (or id) from list_connections.' };

// A tool that works on one connection: resolves it, runs, and logs the outcome.
function agentTool(name, description, properties, required, describe, run) {
  return {
    name, description,
    inputSchema: { type: 'object', properties: { connection: CONNECTION_ARG, ...properties }, required: ['connection', ...required] },
    handler: async args => {
      let label = String(args.connection ?? '?'), detail = '';
      try {
        const c = agentResolve(args.connection);
        label = c.name;
        detail = describe(args);
        const result = await run(c, args);
        agentRecord(label, name, detail, 'ok');
        return result;
      } catch (e) {
        const msg = String((e && e.message) || e);
        agentRecord(label, name, detail, msg);
        throw msg;
      }
    },
  };
}

const agentTools = [
  {
    name: 'list_connections',
    description: 'List the SSH servers saved in AOSSH that the user has opened to agents, with the access level of each. Call this first.',
    inputSchema: { type: 'object', properties: {} },
    handler: async () => {
      const all = agentConnections();
      if (!all.length) return 'No connections are open to agents. The user can open one in AOSSH: right-click a connection → Edit → Agent access.';
      const dup = n => all.filter(c => c.name === n).length > 1;
      return `${all.length} connection(s) open to agents:\n` + all.map(c =>
        `- "${c.name}"${dup(c.name) ? ` [id ${c.id}]` : ''}, ${c.username}@${c.host}:${c.port || 22}` +
        `, group ${c.group || 'Default'}${c.subgroup ? '/' + c.subgroup : ''}, ${AGENT_ACCESS_NOTE[c.agentAccess]}`).join('\n');
    },
  },
  agentTool('run_command',
    'Run a shell command on a server over SSH and return its exit code, stdout and stderr. It runs as the connection\'s login user, or as root with "sudo": true. Non-interactive: no TTY and no stdin, so do not run commands that prompt (use non-interactive flags). Never put "sudo" inside the command: it cannot ask for a password here; set "sudo": true instead and AOSSH supplies the password itself. Depending on the connection the user may have to approve each command in AOSSH.',
    {
      command: { type: 'string', description: 'The command line, run by the login shell of the remote user (by sh when "sudo" is true). Do not prefix it with sudo.' },
      sudo: { type: 'boolean', description: 'Run the whole command as root through sudo. Use only when root is really needed.' },
      timeout_seconds: { type: 'number', description: 'Give up after this many seconds (default 60, maximum 600).' },
    },
    ['command'],
    args => (args.sudo === true ? 'sudo: ' : '') + String(args.command ?? ''),
    async (c, args) => {
      const command = argText(args, 'command');
      const timeout = Math.min(600, Math.max(1, Number(args.timeout_seconds) || 60));
      const asRoot = args.sudo === true;
      await agentAuthorize(c, asRoot ? 'Run a command as root (sudo)' : 'Run a command', command);
      // As root: sudo reads the connection's saved password from stdin (-S) with an
      // empty prompt. The command's own stdin is /dev/null, so when sudo needs no
      // password (NOPASSWD, cached) the unused password line cannot be read back.
      const r = await agentUse(c, e => asRoot
        ? agentExec(e, `LC_ALL=C sudo -S -p '' -- sh -c ${shQuote('exec </dev/null\n' + command)}`, timeout * 1000, (c.password || '') + '\n')
        : agentExec(e, command, timeout * 1000));
      if (asRoot && r.code === 1 && /try again|incorrect password|no password was provided|a password is required/i.test(r.stderr))
        throw c.password
          ? 'sudo did not accept the password saved for this connection. Tell the user; the command was not run.'
          : 'sudo needs a password, but this connection has none saved in AOSSH (it uses a key). Tell the user; the command was not run.';
      if (asRoot && r.code === 1 && /is not in the sudoers file|not allowed to (run|execute)/i.test(r.stderr))
        throw `The login user may not use sudo on this server: ${r.stderr.trim()}`;
      const head = r.timedOut ? `timed out after ${timeout} s (the command may still be running on the server)`
        : r.signal ? `terminated by signal ${r.signal}` : `exit code: ${r.code ?? 'unknown'}`;
      // An agent that wrote `sudo …` into the command itself gets told how to do it.
      const hint = !asRoot && /sudo: .*(a password is required|a terminal is required|no tty present)/i.test(r.stderr)
        ? '\n\nHint: sudo cannot ask for a password inside a command. Remove "sudo" from the command and call run_command again with the argument "sudo": true. AOSSH then supplies the password itself and the whole command runs as root.'
        : '';
      return head + (r.stdout ? `\nstdout:\n${r.stdout}` : '') + (r.stderr ? `\nstderr:\n${r.stderr}` : '')
        + (!r.stdout && !r.stderr ? '\n(no output)' : '') + hint;
    }),
  agentTool('sftp_list',
    'List a directory on a server: type (d = directory, l = link, - = file), size in bytes, modification time (UTC) and name of each entry.',
    { path: { type: 'string', description: 'Absolute directory path, e.g. /var/log.' } },
    ['path'],
    args => String(args.path ?? ''),
    async (c, args) => {
      const dir = argText(args, 'path');
      const list = await agentUse(c, async e => {
        const sftp = await agentSftp(e);
        return new Promise((resolve, reject) => sftp.readdir(dir, (err, l) => err ? reject(`${dir}: ${err.message}`) : resolve(l)));
      });
      if (!list.length) return `${dir}: empty directory`;
      const type = a => a.isDirectory() ? 'd' : a.isSymbolicLink() ? 'l' : '-';
      return `${dir}: ${list.length} entries\n` + list
        .sort((a, b) => a.filename < b.filename ? -1 : a.filename > b.filename ? 1 : 0)
        .map(f => `${type(f.attrs)} ${String(f.attrs.size).padStart(12)} ${new Date(f.attrs.mtime * 1000).toISOString().slice(0, 16).replace('T', ' ')} ${f.filename}`)
        .join('\n');
    }),
  agentTool('sftp_read',
    'Read a text file from a server as the login user. Large files are cut at max_bytes; binary files are refused.',
    {
      path: { type: 'string', description: 'Absolute file path.' },
      max_bytes: { type: 'number', description: `Read at most this many bytes from the start (default and maximum ${AGENT_READ_CAP}).` },
    },
    ['path'],
    args => String(args.path ?? ''),
    async (c, args) => {
      const file = argText(args, 'path');
      const max = Math.min(AGENT_READ_CAP, Math.max(1, Math.floor(Number(args.max_bytes)) || AGENT_READ_CAP));
      return agentUse(c, async e => {
        const sftp = await agentSftp(e);
        const st = await new Promise((resolve, reject) => sftp.stat(file, (err, s) => err ? reject(`${file}: ${err.message}`) : resolve(s)));
        if (st.isDirectory()) throw `${file} is a directory, use sftp_list.`;
        if (!st.size) return '';
        const buf = await new Promise((resolve, reject) => {
          const chunks = [];
          const rs = sftp.createReadStream(file, { start: 0, end: Math.min(st.size, max) - 1 });
          rs.on('data', d => chunks.push(d));
          rs.on('end', () => resolve(Buffer.concat(chunks)));
          rs.on('error', err => reject(`${file}: ${err.message}`));
        });
        if (buf.includes(0)) throw `${file} looks like a binary file (${st.size} bytes) and is not shown.`;
        return buf.toString('utf8') + (st.size > buf.length ? `\n[truncated: first ${buf.length} of ${st.size} bytes]` : '');
      });
    }),
  agentTool('sftp_write',
    'Create a text file on a server or replace its whole content, as the login user. Depending on the connection the user may have to approve the write in AOSSH.',
    {
      path: { type: 'string', description: 'Absolute file path. An existing file is overwritten.' },
      content: { type: 'string', description: 'The complete new content of the file.' },
    },
    ['path', 'content'],
    args => `${args.path ?? ''} (${Buffer.byteLength(String(args.content ?? ''))} bytes)`,
    async (c, args) => {
      const file = argText(args, 'path');
      const content = argText(args, 'content', true);
      const bytes = Buffer.byteLength(content);
      await agentAuthorize(c, 'Write a file', `${file}\n${bytes} bytes\n\n${content}`);
      await agentUse(c, async e => {
        const sftp = await agentSftp(e);
        await new Promise((resolve, reject) => {
          const ws = sftp.createWriteStream(file);
          ws.on('close', () => resolve());
          ws.on('error', err => reject(`${file}: ${err.message}`));
          ws.end(content);
        });
      });
      return `Wrote ${bytes} bytes to ${file}`;
    }),
];

// The token is kept DPAPI-encrypted like saved passwords, but independent of the
// master password so the server can start before the vault is unlocked.
function protectAgentToken(t) {
  try { if (safeStorage.isEncryptionAvailable()) return ENC_PREFIX + safeStorage.encryptString(t).toString('base64'); } catch {}
  return t;
}

async function startAgentServer() {
  if (agent.server) return;
  const s = readSettings();
  let token = decryptSecret(s.agentToken);
  if (!token) { token = crypto.randomBytes(32).toString('hex'); s.agentToken = protectAgentToken(token); }
  agent.token = token;
  const server = createMcpServer({
    serverInfo: { name: 'aossh', version: app.getVersion() },
    instructions: 'AOSSH is the user\'s SSH client. These tools act on the SSH servers the user saved in it and opened to agents. ' +
      'Call list_connections first and refer to a connection by its name. Commands run non-interactively (no TTY, no stdin) as the login user. ' +
      'On some connections every command and file write must be approved by the user in the AOSSH window; a declined or unanswered request comes back as an error: ask the user before retrying it.',
    tools: agentTools,
    getToken: () => agent.token,
  });
  try {
    // The port is kept between runs so an agent's saved configuration stays valid.
    agent.port = await server.listen(s.agentPort || 0);
    agent.server = server;
    agent.error = null;
    s.agentPort = agent.port;
  } catch (e) {
    agent.port = null;
    agent.error = e.code === 'EADDRINUSE' ? `Port ${s.agentPort} is already in use. Is another AOSSH running?` : String(e.message || e);
  }
  writeSettings(s);
}

async function stopAgentServer() {
  const server = agent.server;
  agent.server = null; agent.port = null; agent.error = null;
  for (const settle of [...agentConfirms.values()]) settle('deny');
  agentDropAll();
  if (server) await server.close();
}

function agentStatus() {
  const running = !!agent.server;
  return {
    enabled: !!readSettings().agentEnabled, running, error: agent.error,
    url: running ? `http://127.0.0.1:${agent.port}/mcp` : null,
    token: running ? agent.token : null,
    log: agentLog.slice(-50),
  };
}

// Start/stop requests are serialised so quick toggling cannot interleave them.
let agentQueue = Promise.resolve();
const agentQueued = fn => (agentQueue = agentQueue.then(fn, fn));

ipcMain.handle('agent:status', () => agentQueued(agentStatus));
ipcMain.handle('agent:setEnabled', (_, on) => agentQueued(async () => {
  const s = readSettings();
  s.agentEnabled = !!on;
  if (!writeSettings(s)) throw 'Could not save the setting';
  if (on) await startAgentServer(); else await stopAgentServer();
  return agentStatus();
}));
// A new token cuts off every agent configured with the old one.
ipcMain.handle('agent:newToken', () => agentQueued(() => {
  const s = readSettings();
  const token = crypto.randomBytes(32).toString('hex');
  s.agentToken = protectAgentToken(token);
  if (!writeSettings(s)) throw 'Could not save the new token';
  agent.token = token;
  return agentStatus();
}));
ipcMain.handle('agent:confirmReply', (_, { id, allow }) => { agentConfirms.get(id)?.(allow ? 'allow' : 'deny'); });
app.on('before-quit', agentDropAll);

// Window controls
ipcMain.on('win:minimize', () => BrowserWindow.getFocusedWindow()?.minimize());
ipcMain.on('win:maximize', () => {
  const w = BrowserWindow.getFocusedWindow();
  w?.isMaximized() ? w.unmaximize() : w?.maximize();
});
ipcMain.on('win:close', () => BrowserWindow.getFocusedWindow()?.close());
