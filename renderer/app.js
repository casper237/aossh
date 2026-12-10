// ── State ─────────────────────────────────────────────────────────────────────
let connections = [];
let tabs = [];
let activeTabId = null;
let terminals = {};
let terminalPasteHandlersRegistered = false;
let selectedConnId = null;
const sftpProgressListeners = new Set();
let collapsedGroups = JSON.parse(localStorage.getItem('collapsedGroups') || '{}');
window.addEventListener('DOMContentLoaded', async () => {
  initDelegation();
  initAgent();
  const st = await window.api.vaultStatus().catch(() => null);
  if (st?.enabled && !st.unlocked) { renderLockTitlebar(); showUnlockModal(); return; }  // lock screen first
  await startApp();
});

async function startApp() {
  connections = await window.api.loadConnections();
  // Reset all statuses to offline on startup
  connections = connections.map(c => ({ ...c, status: 'offline' }));
  render();
  notifyGpuFallback();
  setTimeout(() => {
    window.api.checkUpdate().then(r => {
      if (r?.hasUpdate) showUpdateModal(r.currentVersion, r.latestVersion, r.url);
    }).catch(() => {});
  }, 5000);
}

// ── Event delegation ────────────────────────────────────────────────────────
// All interactive behaviour is wired through delegated listeners attached ONCE
// to `document`. HTML is rendered with static `data-action` / `data-context` /
// `data-dblclick` / `data-hover` / `data-keydown` / `data-input` / `data-change`
// attributes plus `data-*` parameters (escaped for attribute context by escHtml
// and read back via dataset/getAttribute). No dynamic value is ever concatenated
// into executable code, so no inline script handlers are needed and the CSP can
// forbid inline scripts entirely.
let _lastHoverEl = null;

function initDelegation() {
  // Left-clicks: dispatch data-action, then overlay close, then menu close.
  document.addEventListener('click', e => {
    // Ignore right/middle clicks — on some Electron/Windows builds contextmenu
    // also fires a click event, which would immediately close a just-opened menu.
    if (e.button !== 0) return;

    const actEl = e.target.closest ? e.target.closest('[data-action]') : null;
    if (actEl) {
      handleClickAction(actEl.dataset.action, actEl, e);
      // Keep the tools menu open when its own toggle button was clicked.
      if (actEl.dataset.action === 'toggle-tools-menu') return;
    }

    // Modal overlay: close only if both mousedown and click landed on the overlay.
    if (overlayClick(e)) return;

    // Don't close context menu when clicking inside it (its item action handles it).
    if (document.getElementById('ctx-menu')?.contains(e.target)) return;
    hideContextMenu();
    const m = document.getElementById('tools-menu');
    if (m && !m.contains(e.target)) m.style.display = 'none';
  });

  document.addEventListener('contextmenu', e => {
    const el = e.target.closest ? e.target.closest('[data-context]') : null;
    if (!el) return;
    switch (el.dataset.context) {
      case 'group-ctx':    showCtxMenu(e, el.getAttribute('data-group'), null); break;
      case 'subgroup-ctx': showCtxMenu(e, el.getAttribute('data-group'), el.getAttribute('data-subgroup')); break;
      case 'conn-ctx':     showConnCtxMenu(e, Number(el.dataset.connId)); break;
      case 'file-ctx':     e.stopPropagation(); sftpFileCtxMenu(e, el); break;
    }
  });

  document.addEventListener('dblclick', e => {
    const el = e.target.closest ? e.target.closest('[data-dblclick]') : null;
    if (!el) return;
    switch (el.dataset.dblclick) {
      case 'select-conn': selectConn(Number(el.dataset.connId)); break;
      case 'file-open': {
        const tab = tabs.find(t => t.id === activeTabId);
        handleFileClick(el.dataset.name, el.dataset.type, el.getAttribute('data-cur-path') || (tab?.sftpPath || '/'));
        break;
      }
    }
  });

  // Emulate mouseenter via bubbling mouseover (mouseenter does not bubble).
  document.addEventListener('mouseover', e => {
    const el = e.target.closest ? e.target.closest('[data-hover]') : null;
    if (el === _lastHoverEl) return;
    _lastHoverEl = el;
    if (!el) return;
    switch (el.dataset.hover) {
      case 'move-submenu':   showMoveSubmenu(e, Number(el.dataset.connId), el); break;
      case 'subgroup-level': showSubgroupLevel(e, Number(el.dataset.connId), el.getAttribute('data-group'), el); break;
    }
  });

  document.addEventListener('keydown', e => {
    if (e.key !== 'Enter') return;
    const t = e.target;
    if (!t || !t.dataset) return;
    switch (t.dataset.keydown) {
      case 'input-modal':  confirmInputModal(); break;
      case 'sudo-password': confirmSudo(); break;
      case 'sftp-path':    navigateSftp(t.value); break;
      case 'vault-unlock': doVaultUnlock(); break;
      case 'vault-reset-confirm': doVaultReset(); break;
      case 'import-decrypt': doImportDecrypt(); break;
    }
  });

  document.addEventListener('input', e => {
    const t = e.target;
    if (t && t.dataset && t.dataset.input === 'search') renderSidebar(t.value);
  });

  document.addEventListener('change', e => {
    const t = e.target;
    if (!t || !t.dataset) return;
    switch (t.dataset.change) {
      case 'auth':  toggleAuth(t.value); break;
      case 'group': onGroupChange(t.value); break;
      case 'sub':   onSubChange(t.value); break;
      case 'agent-kind': localStorage.setItem('agentKind', t.value); renderAgentSettings(); break;
    }
  });

  // Modal overlay mousedown marker (used by overlayClick).
  document.addEventListener('mousedown', overlayDown);

  // SFTP drag & drop upload (delegated on the recreated #file-list container).
  document.addEventListener('dragover', e => {
    const el = e.target.closest ? e.target.closest('#file-list') : null;
    if (!el) return;
    e.preventDefault();
    el.classList.add('drag-over');
  });
  document.addEventListener('dragleave', e => {
    const el = e.target.closest ? e.target.closest('#file-list') : null;
    if (!el) return;
    if (!el.contains(e.relatedTarget)) el.classList.remove('drag-over');
  });
  document.addEventListener('drop', e => {
    const el = e.target.closest ? e.target.closest('#file-list') : null;
    if (!el) return;
    sftpHandleDrop(e, el);
  });
}

function handleClickAction(action, el, e) {
  switch (action) {
    // Titlebar / tools
    case 'open-agent-settings': openAgentSettings(); break;
    case 'toggle-tools-menu':  toggleToolsMenu(e); break;
    case 'export-connections': showExportModal(); break;
    case 'export-encrypted':   doExportEncrypted(); break;
    case 'export-plaintext':   doExportPlaintext(); break;
    case 'import-merge':       importConnections('merge'); break;
    case 'import-replace':     importConnections('replace'); break;
    case 'import-decrypt':     doImportDecrypt(); break;
    case 'win-minimize':       window.api.minimize(); break;
    case 'win-maximize':       window.api.maximize(); break;
    case 'win-close':          window.api.close(); break;
    // Sidebar
    case 'open-modal-new':     openModal(); break;
    case 'toggle-group':       toggleGroup(el.getAttribute('data-group-key')); break;
    case 'highlight-conn':     highlightConn(Number(el.dataset.connId)); break;
    // Modals
    case 'close-modal':        closeModal(); break;
    case 'open-update-page':   openUpdatePage(); break;
    case 'confirm-modal':      confirmModal(); break;
    case 'confirm-input-modal':confirmInputModal(); break;
    // Group / connection context menus
    case 'ctx-connect':        selectConn(Number(el.dataset.connId)); hideContextMenu(); break;
    case 'ctx-edit':           openModal(Number(el.dataset.connId)); hideContextMenu(); break;
    case 'ctx-delete-conn':    deleteConn(Number(el.dataset.connId)); hideContextMenu(); break;
    case 'move-conn':          moveConn(Number(el.dataset.connId), el.getAttribute('data-group'), el.getAttribute('data-subgroup')); hideContextMenu(); break;
    case 'ctx-add-subgroup':   addSubgroup(el.getAttribute('data-group')); break;
    case 'ctx-rename-group':   renameGroup(el.getAttribute('data-group'), el.getAttribute('data-subgroup')); break;
    case 'ctx-delete-group':   deleteGroup(el.getAttribute('data-group'), el.getAttribute('data-subgroup')); break;
    // Toolbar
    case 'switch-tab-type':    switchTabType(el.getAttribute('data-tab-type')); break;
    case 'sftp-upload':        sftpUpload(); break;
    case 'upload-overwrite':   resolveUploadConflict('overwrite'); break;
    case 'upload-skip':        resolveUploadConflict('skip'); break;
    case 'sftp-mkdir':         sftpMkdir(); break;
    case 'sftp-refresh':       sftpRefresh(); break;
    case 'disconnect-tab':     disconnectTab(); break;
    // Tabs
    case 'set-active-tab':     setActiveTab(Number(el.dataset.tabId)); break;
    case 'close-tab':          closeTab(e, Number(el.dataset.tabId)); break;
    // SFTP file list / status
    case 'cancel-upload':      cancelUpload(); break;
    case 'sudo-download':      doSudoDownload(); break;
    case 'download-file':      { const row = el.closest('.file-row'); if (row) downloadFile(row.dataset.path); break; }
    case 'delete-file':        { const row = el.closest('.file-row'); if (row) deleteFile(row.dataset.path, row.dataset.type); break; }
    // SFTP file context menu (params come from window._sftpCtxFile)
    case 'ctx-download-file':  downloadFile(window._sftpCtxFile.fp); hideContextMenu(); break;
    case 'ctx-download-dir':   downloadDir(window._sftpCtxFile.fp); hideContextMenu(); break;
    case 'ctx-edit-file':      sftpEditFile(window._sftpCtxFile.fp); hideContextMenu(); break;
    case 'ctx-rename-file':    sftpRenameFile(window._sftpCtxFile.fp, window._sftpCtxFile.name); hideContextMenu(); break;
    case 'ctx-delete-file':    deleteFile(window._sftpCtxFile.fp, window._sftpCtxFile.type); hideContextMenu(); break;
    case 'save-edit':          sftpSaveEdit(); break;
    case 'sudo-confirm':       confirmSudo(); break;
    // Connection modal
    case 'browse-key':         browseKeyFile(); break;
    case 'delete-conn':        deleteConn(Number(el.dataset.connId)); break;
    case 'save-conn':          { const raw = el.dataset.editId; saveConn(raw ? Number(raw) : null); break; }
    // Master-password vault
    case 'open-vault-settings':openVaultSettings(); break;
    // Agent access (MCP)
    case 'toggle-agent':        doToggleAgent(el); break;
    case 'agent-copy-token':    copyAgentConfig('token'); break;
    case 'agent-copy-config':   copyAgentConfig(agentKind()); break;
    case 'agent-new-token':     doAgentNewToken(el); break;
    case 'agent-allow':         answerAgent(true); break;
    case 'agent-deny':          answerAgent(false); break;
    // Display / rendering
    case 'open-render-settings':openRenderSettings(); break;
    case 'toggle-gpu':          doToggleGpu(el); break;
    case 'relaunch-app':        doRelaunch(el); break;
    case 'vault-unlock':        doVaultUnlock(); break;
    case 'vault-reset':         showResetConfirm(); break;
    case 'vault-reset-cancel':  showUnlockModal(); break;
    case 'vault-reset-confirm': doVaultReset(); break;
    case 'vault-enable':        doVaultEnable(); break;
    case 'vault-disable':       doVaultDisable(); break;
    case 'vault-change':        doVaultChange(); break;
  }
}

function render() {
  document.getElementById('titlebar-host').innerHTML = `
    <div class="titlebar">
      <div class="titlebar-logo"><div class="dot">⚡</div><span>AOSSH</span></div>
      <div class="tabs" id="tabs-container"></div>
      <div class="drag-zone"></div>
      <div class="titlebar-tools">
        <button class="tools-btn" id="agent-btn" data-action="open-agent-settings" title="Agent access (MCP)">🤖</button>
        <button class="tools-btn" id="tools-menu-btn" data-action="toggle-tools-menu" title="Tools">⚙️</button>
        <div class="tools-menu" id="tools-menu" style="display:none">
          <div class="ctx-section">Connections</div>
          <div class="ctx-item" data-action="export-connections">Export...</div>
          <div class="ctx-divider"></div>
          <div class="ctx-section">Import</div>
          <div class="ctx-item" data-action="import-merge">AOSSH — merge</div>
          <div class="ctx-item" data-action="import-replace">AOSSH — replace all</div>
          <div class="ctx-divider"></div>
          <div class="ctx-section">Security</div>
          <div class="ctx-item" data-action="open-vault-settings">🔑 Master password...</div>
          <div class="ctx-item" data-action="open-agent-settings">🤖 Agent access (MCP)...</div>
          <div class="ctx-divider"></div>
          <div class="ctx-section">Display</div>
          <div class="ctx-item" data-action="open-render-settings">🖥️ GPU acceleration...</div>
        </div>
      </div>
      <div class="win-controls">
        <button class="win-btn win-minimize" data-action="win-minimize" title="Minimize"></button>
        <button class="win-btn win-maximize" data-action="win-maximize" title="Maximize"></button>
        <button class="win-btn win-close" data-action="win-close" title="Close"></button>
      </div>
    </div>`;

  document.getElementById('root').innerHTML = `
    <div class="sidebar">
      <div class="sidebar-top">
        <input class="search" placeholder="🔍 Search..." data-input="search" />
        <button class="btn primary" data-action="open-modal-new">＋ New Connection</button>
      </div>
      <div class="conn-list" id="conn-list"></div>
      <div class="sidebar-footer" id="sidebar-footer"></div>
    </div>
    <div class="content">
      <div class="toolbar" id="toolbar"></div>
      <div class="pane" id="pane"></div>
    </div>`;

  renderSidebar('');
  renderTabs();
  renderPane();
  syncAgentButton();
}

// ── Agent access (MCP) ──────────────────────────────────────────────────────────
// The main process runs a local MCP server for AI agents (see main.js). Here: the
// settings window, the per-connection access level and the approval pop-up.
const AGENT_ACCESS_LABELS = {
  off:      'Off — hidden from agents',
  readonly: 'Read-only — list folders and read files',
  ask:      'Ask me — commands and file writes need my approval',
  full:     'Full — commands and file writes without asking',
};
const agentAccessOf = c => (c && AGENT_ACCESS_LABELS[c.agentAccess]) ? c.agentAccess : 'off';

let agentState = null;           // last status reported by the main process
const agentConfirmQueue = [];    // approval requests waiting for an answer

function initAgent() {
  window.api.onAgentConfirm(req => { agentConfirmQueue.push(req); renderAgentConfirm(); });
  // The main process gave up on a request (timeout, agent access switched off).
  window.api.onAgentConfirmDone(({ id }) => {
    const i = agentConfirmQueue.findIndex(r => r.id === id);
    if (i === -1) return;
    agentConfirmQueue.splice(i, 1);
    renderAgentConfirm();
  });
  window.api.onAgentActivity(entry => {
    if (agentState) { agentState.log.push(entry); if (agentState.log.length > 50) agentState.log.shift(); }
    const log = document.getElementById('agent-log');
    if (log) log.innerHTML = agentLogHtml();
    const btn = document.getElementById('agent-btn');
    if (btn) { btn.classList.add('busy'); setTimeout(() => btn.classList.remove('busy'), 1200); }
  });
  refreshAgentState();
}

async function refreshAgentState() {
  agentState = await window.api.agentStatus().catch(() => null);
  syncAgentButton();
  return agentState;
}

function syncAgentButton() {
  const btn = document.getElementById('agent-btn');
  if (!btn) return;
  btn.classList.toggle('active', !!agentState?.running);
  btn.title = agentState?.running ? 'Agent access (MCP) — on' : 'Agent access (MCP)';
}

function agentLogHtml() {
  const log = agentState?.log || [];
  if (!log.length) return '<div class="agent-log-empty">Nothing yet.</div>';
  return log.slice(-30).reverse().map(e => {
    const ok = e.result === 'ok';
    return `<div class="agent-log-row ${ok ? '' : 'failed'}">
      <span class="agent-log-time">${new Date(e.time).toLocaleTimeString()}</span>
      <span class="agent-log-what"><b>${escHtml(e.connection)}</b> · ${escHtml(e.tool)}${e.detail ? ' · <code>' + escHtml(e.detail) + '</code>' : ''}${ok ? '' : '<br>✗ ' + escHtml(e.result)}</span>
    </div>`;
  }).join('');
}

async function openAgentSettings() {
  const tm = document.getElementById('tools-menu'); if (tm) tm.style.display = 'none';
  await refreshAgentState();
  renderAgentSettings();
}

function renderAgentSettings() {
  const st = agentState || { log: [] };
  const open = connections.filter(c => agentAccessOf(c) !== 'off');
  document.getElementById('modal-container').innerHTML = `
    <div class="modal-overlay">
      <div class="modal agent-modal">
        <h2>Agent access (MCP) <span class="icon-btn modal-x" data-action="close-modal">✕</span></h2>
        <p class="modal-note">
          Lets an AI agent on this computer — Claude Code or any other MCP client — run commands and work
          with files on your servers through AOSSH. The agent never sees passwords or keys and only reaches
          the connections you open to it.
        </p>
        <label class="modal-check">
          <input type="checkbox" id="agent-enabled" data-action="toggle-agent" ${st.enabled ? 'checked' : ''} />
          Allow agents to connect
        </label>
        ${st.error ? `<div class="modal-warn">⚠️ ${escHtml(st.error)}</div>` : ''}
        ${st.running ? `
        <div class="agent-section">
          <div class="form-group"><label>Server address</label><input id="agent-url" readonly value="${escHtml(st.url)}" /></div>
          <div class="form-group">
            <label>Access token</label>
            <div class="key-input-row">
              <input id="agent-token" type="password" readonly value="${escHtml(st.token)}" />
              <button class="btn" type="button" data-action="agent-copy-token">Copy</button>
            </div>
          </div>
          <div class="form-group">
            <label>Connect an agent</label>
            <select id="agent-kind" data-change="agent-kind">
              ${Object.entries(AGENT_KINDS).map(([k, a]) => `<option value="${k}" ${k === agentKind() ? 'selected' : ''}>${escHtml(a.name)}</option>`).join('')}
            </select>
          </div>
          <p class="modal-note agent-hint" id="agent-where">${escHtml(AGENT_KINDS[agentKind()].where)}</p>
          <pre class="agent-detail agent-config" id="agent-config">${escHtml(agentConfigText(agentKind(), '••••••••'))}</pre>
          <div class="modal-actions agent-buttons">
            <button class="btn primary" data-action="agent-copy-config">Copy (with the token)</button>
            <button class="btn" data-action="agent-new-token">Replace token</button>
          </div>
          <p class="modal-note agent-hint">
            Agents can connect only while AOSSH is running — keep it open (and unlocked, if you use a master password).
            Anyone who has the token can use the opened connections — replace it if it leaks.
          </p>
        </div>` : ''}
        <p class="modal-note agent-section" id="agent-open-count">
          <b>${open.length}</b> of ${connections.length} connections are open to agents${open.length ? ': ' + open.map(c => escHtml(c.name)).join(', ') : ''}.
          Set it per connection: right-click → Edit → Agent access.
        </p>
        <div class="ctx-section agent-log-title">Recent agent activity</div>
        <div class="agent-log" id="agent-log">${agentLogHtml()}</div>
        <div class="modal-actions">
          <button class="btn" data-action="close-modal">Close</button>
        </div>
      </div>
    </div>`;
}

async function doToggleAgent(el) {
  try {
    agentState = await window.api.agentSetEnabled(el.checked);
  } catch (e) {
    el.checked = !el.checked;
    showToast('❌ ' + ipcErrorText(e));
    return;
  }
  syncAgentButton();
  renderAgentSettings();
}

// What each agent needs to reach the server: a ready command or the entry for its
// configuration file. `where` tells the user what to do with the copied text.
const agentJson = server => JSON.stringify({ mcpServers: { aossh: server } }, null, 2);
const AGENT_KINDS = {
  claude: {
    name: 'Claude Code',
    where: 'Run this command once in a terminal.',
    text: (url, auth) => `claude mcp add --transport http --scope user aossh ${url} --header "Authorization: ${auth}"`,
  },
  cursor: {
    name: 'Cursor',
    where: 'Add this to ~/.cursor/mcp.json (merge "aossh" into "mcpServers" if the file already has some), then restart Cursor.',
    text: (url, auth) => agentJson({ url, headers: { Authorization: auth } }),
  },
  codex: {
    name: 'Codex (OpenAI)',
    where: 'Add this to ~/.codex/config.toml.',
    text: (url, auth) => `[mcp_servers.aossh]\nurl = "${url}"\nhttp_headers = { "Authorization" = "${auth}" }`,
  },
  gemini: {
    name: 'Gemini CLI',
    where: 'Add this to ~/.gemini/settings.json (merge "aossh" into "mcpServers" if the file already has some).',
    text: (url, auth) => agentJson({ httpUrl: url, headers: { Authorization: auth } }),
  },
  other: {
    name: 'Other MCP client',
    where: 'Any client that supports MCP over HTTP: give it the address above and this header. Many accept this JSON as is.',
    text: (url, auth) => agentJson({ type: 'http', url, headers: { Authorization: auth } }),
  },
};
const agentKind = () => AGENT_KINDS[localStorage.getItem('agentKind')] ? localStorage.getItem('agentKind') : 'claude';

// `shownToken` replaces the real token in the text drawn on screen.
function agentConfigText(kind, shownToken) {
  const { url, token } = agentState || {};
  if (!url || !token) return '';
  if (kind === 'token') return token;
  return (AGENT_KINDS[kind] || AGENT_KINDS.other).text(url, `Bearer ${shownToken || token}`);
}

async function copyAgentConfig(kind) {
  const text = agentConfigText(kind);
  if (!text) return;
  await window.api.clipboardWrite(text);
  showToast('✅ Copied');
}

// A new token cuts off every agent set up with the old one, so the first click
// only turns the button into an explicit confirmation.
async function doAgentNewToken(el) {
  if (el.dataset.confirmed !== '1') {
    el.dataset.confirmed = '1';
    el.textContent = 'Sure? Click again';
    return;
  }
  try { agentState = await window.api.agentNewToken(); }
  catch (e) { showToast('❌ ' + ipcErrorText(e)); return; }
  renderAgentSettings();
  showToast('✅ Token replaced');
}

// Approval pop-up. It has its own layer above the ordinary modals, so a request
// never replaces a window the user is working in (the file editor, for one).
function renderAgentConfirm() {
  const host = document.getElementById('agent-confirm-container');
  const req = agentConfirmQueue[0];
  if (!req) { host.innerHTML = ''; delete host.dataset.shown; return; }
  if (host.dataset.shown === String(req.id)) {
    const more = host.querySelector('.agent-more');
    if (more) more.textContent = agentConfirmQueue.length > 1 ? `${agentConfirmQueue.length - 1} more request(s) waiting.` : '';
    return;
  }
  host.dataset.shown = String(req.id);
  host.innerHTML = `
    <div class="agent-overlay">
      <div class="modal agent-confirm">
        <h2>🤖 Agent request: ${escHtml(req.title)}</h2>
        <p class="modal-note">An AI agent asks to do this on <b>${escHtml(req.connection)}</b> (<code>${escHtml(req.target)}</code>).</p>
        <pre class="agent-detail">${escHtml(req.detail)}</pre>
        <p class="modal-note agent-more">${agentConfirmQueue.length > 1 ? `${agentConfirmQueue.length - 1} more request(s) waiting.` : ''}</p>
        <div class="modal-actions">
          <button class="btn" data-action="agent-deny">Deny</button>
          <button class="btn primary" data-action="agent-allow" id="agent-allow-btn" disabled>Allow</button>
        </div>
      </div>
    </div>`;
  // Allow is armed after a moment, so a click already on its way to whatever was
  // under the pop-up cannot approve a request the user has not read.
  setTimeout(() => { const b = document.getElementById('agent-allow-btn'); if (b && host.dataset.shown === String(req.id)) b.disabled = false; }, 700);
}

function answerAgent(allow) {
  const req = agentConfirmQueue.shift();
  if (!req) return;
  window.api.agentConfirmReply({ id: req.id, allow });
  renderAgentConfirm();
}

// ── Update Modal ──────────────────────────────────────────────────────────────
function showUpdateModal(current, latest, url) {
  window._updateUrl = url;
  const mc = document.getElementById('modal-container');
  mc.innerHTML = `
    <div class="modal-overlay">
      <div class="modal" style="width:360px">
        <h2>Update Available <span class="icon-btn" data-action="close-modal" style="font-size:18px">✕</span></h2>
        <p style="color:#8b949e;font-size:13px;margin:0 0 8px">A new version of AOSSH is available.</p>
        <p style="font-size:13px;margin:0 0 20px">
          Current: <span style="color:#8b949e">v${escHtml(current)}</span>
          &nbsp;→&nbsp;
          Latest: <span style="color:#3fb950;font-weight:600">v${escHtml(latest)}</span>
        </p>
        <div class="modal-actions">
          <button class="btn" data-action="close-modal">Later</button>
          <button class="btn primary" data-action="open-update-page">⬇ Download</button>
        </div>
      </div>
    </div>`;
}

function openUpdatePage() {
  if (window._updateUrl) window.api.openExternal(window._updateUrl);
  closeModal();
}

// ── Master-password vault UI ────────────────────────────────────────────────────
// Minimal titlebar so the lock screen stays draggable and closable (window controls).
function renderLockTitlebar() {
  document.getElementById('titlebar-host').innerHTML = `
    <div class="titlebar">
      <div class="titlebar-logo"><div class="dot">⚡</div><span>AOSSH</span></div>
      <div class="drag-zone" style="flex:1"></div>
      <div class="win-controls">
        <button class="win-btn win-minimize" data-action="win-minimize" title="Minimize"></button>
        <button class="win-btn win-maximize" data-action="win-maximize" title="Maximize"></button>
        <button class="win-btn win-close" data-action="win-close" title="Close"></button>
      </div>
    </div>`;
}

function showUnlockModal(err) {
  document.getElementById('modal-container').innerHTML = `
    <div class="modal-overlay" data-persistent="1" style="top:40px">
      <div class="modal" style="width:360px">
        <h2>🔒 Unlock AOSSH <span class="icon-btn" data-action="win-close" title="Quit AOSSH" style="font-size:18px">✕</span></h2>
        <p style="color:#8b949e;font-size:13px;margin:0 0 12px">Enter your master password to decrypt saved passwords.</p>
        ${err ? `<p style="color:#f85149;font-size:12px;margin:0 0 12px">${escHtml(err)}</p>` : ''}
        <div class="form-group">
          <input id="vault-pw" type="password" placeholder="Master password" data-keydown="vault-unlock" />
        </div>
        <div class="modal-actions">
          <button class="btn" data-action="vault-reset">Forgot?</button>
          <button class="btn primary" data-action="vault-unlock">Unlock</button>
        </div>
      </div>
    </div>`;
  setTimeout(() => document.getElementById('vault-pw')?.focus(), 50);
}

async function doVaultUnlock() {
  const pw = document.getElementById('vault-pw')?.value || '';
  const r = await window.api.vaultUnlock(pw);
  if (r?.ok) { closeModal(); await startApp(); }
  else showUnlockModal(r?.error || 'Wrong password');
}

async function showResetConfirm() {
  const n = await window.api.vaultSecretCount().catch(() => 0);
  document.getElementById('modal-container').innerHTML = `
    <div class="modal-overlay" data-persistent="1" style="top:40px">
      <div class="modal" style="width:400px">
        <h2>⚠️ Reset master password <span class="icon-btn" data-action="vault-reset-cancel" title="Back" style="font-size:18px">✕</span></h2>
        <p style="color:#8b949e;font-size:13px;margin:0 0 8px">This permanently deletes <b style="color:#f85149">${n} saved password${n === 1 ? '' : 's'}</b>. Your connections stay, but you'll have to re-enter each password. This cannot be undone.</p>
        <div class="form-group">
          <label>Type <b>DELETE</b> to confirm</label>
          <input id="vault-reset-word" placeholder="DELETE" data-keydown="vault-reset-confirm" />
        </div>
        <div class="modal-actions">
          <button class="btn" data-action="vault-reset-cancel">Cancel</button>
          <button class="btn danger" data-action="vault-reset-confirm">Delete passwords</button>
        </div>
      </div>
    </div>`;
  setTimeout(() => document.getElementById('vault-reset-word')?.focus(), 50);
}

async function doVaultReset() {
  const word = (document.getElementById('vault-reset-word')?.value || '').trim().toUpperCase();
  if (word !== 'DELETE') { showToast('❌ Type DELETE to confirm'); return; }
  await window.api.vaultReset();
  closeModal();
  await startApp();
}

async function openVaultSettings() {
  const tm = document.getElementById('tools-menu'); if (tm) tm.style.display = 'none';
  const st = await window.api.vaultStatus();
  const mc = document.getElementById('modal-container');
  if (!st?.enabled) {
    mc.innerHTML = `
      <div class="modal-overlay">
        <div class="modal" style="width:380px">
          <h2>Enable master password <span class="icon-btn" data-action="close-modal" style="font-size:18px">✕</span></h2>
          <p style="color:#8b949e;font-size:13px;margin:0 0 14px">Encrypts saved passwords with a password only you know. You'll enter it each time AOSSH starts. If you forget it, saved passwords cannot be recovered.</p>
          <div class="form-group"><label>Master password</label><input id="vault-new" type="password" placeholder="At least 6 characters" /></div>
          <div class="form-group"><label>Repeat password</label><input id="vault-new2" type="password" placeholder="Repeat" /></div>
          <div class="modal-actions">
            <button class="btn" data-action="close-modal">Cancel</button>
            <button class="btn primary" data-action="vault-enable">Enable</button>
          </div>
        </div>
      </div>`;
  } else {
    mc.innerHTML = `
      <div class="modal-overlay">
        <div class="modal" style="width:380px">
          <h2>Master password <span class="icon-btn" data-action="close-modal" style="font-size:18px">✕</span></h2>
          <p style="color:#3fb950;font-size:13px;margin:0 0 14px">✓ Enabled — required at startup.</p>
          <div class="form-group"><label>Current password</label><input id="vault-old" type="password" placeholder="Current" /></div>
          <div class="form-group"><label>New password</label><input id="vault-new" type="password" placeholder="At least 6 characters" /></div>
          <div class="form-group"><label>Repeat new password</label><input id="vault-new2" type="password" placeholder="Repeat" /></div>
          <div class="modal-actions">
            <button class="btn danger" data-action="vault-disable">Disable</button>
            <button class="btn primary" data-action="vault-change">Change password</button>
          </div>
        </div>
      </div>`;
  }
}

async function doVaultEnable() {
  const p1 = document.getElementById('vault-new')?.value || '';
  const p2 = document.getElementById('vault-new2')?.value || '';
  if (p1.length < 6) { showToast('❌ Password too short (min 6)'); return; }
  if (p1 !== p2) { showToast('❌ Passwords do not match'); return; }
  const r = await window.api.vaultEnable(p1);
  if (r?.ok) { closeModal(); showToast('✅ Master password enabled'); }
  else showToast('❌ ' + (r?.error || 'Failed'));
}

async function doVaultChange() {
  const oldPw = document.getElementById('vault-old')?.value || '';
  const p1 = document.getElementById('vault-new')?.value || '';
  const p2 = document.getElementById('vault-new2')?.value || '';
  if (p1.length < 6) { showToast('❌ Password too short (min 6)'); return; }
  if (p1 !== p2) { showToast('❌ Passwords do not match'); return; }
  const r = await window.api.vaultChange({ oldPassword: oldPw, newPassword: p1 });
  if (r?.ok) { closeModal(); showToast('✅ Master password changed'); }
  else showToast('❌ ' + (r?.error || 'Failed'));
}

async function doVaultDisable() {
  const pw = document.getElementById('vault-old')?.value || '';
  const r = await window.api.vaultDisable(pw);
  if (r?.ok) { closeModal(); showToast('✅ Master password disabled'); }
  else showToast('❌ ' + (r?.error || 'Wrong password'));
}

// ── Display / rendering settings ────────────────────────────────────────────────
const GPU_RESTART_MSG = '⚠️ A restart is required for this change to take effect.';
const GPU_FALLBACK_MSG = '⚠️ GPU crashed — software rendering enabled (⚙️ → GPU acceleration)';

// Tell the user when the main process switched to software rendering by itself
// after a GPU crash (see child-process-gone in main.js).
async function notifyGpuFallback() {
  window.api.onGpuCrashed(() => showToast(GPU_FALLBACK_MSG + ' from the next start'));
  const s = await window.api.getSettings().catch(() => null);
  if (!s?.gpuAutoDisabled) return;
  showToast(GPU_FALLBACK_MSG);
  window.api.setSettings({ gpuAutoDisabled: false }).catch(() => {});
}

let gpuOffAtStart = false;   // value of the setting this process started with
async function openRenderSettings() {
  const tm = document.getElementById('tools-menu'); if (tm) tm.style.display = 'none';
  const s = await window.api.getSettings().catch(() => ({}));
  const disabled = !!s.disableGpu;
  gpuOffAtStart = !!s.gpuOffAtStart;
  const pending = disabled !== gpuOffAtStart;
  const active = terminals[activeTabId];
  const now = active ? (active.webgl ? 'WebGL (GPU)' : 'software (DOM)') : null;
  document.getElementById('modal-container').innerHTML = `
    <div class="modal-overlay">
      <div class="modal modal-wide">
        <h2>GPU acceleration <span class="icon-btn modal-x" data-action="close-modal">✕</span></h2>
        <p class="modal-note">
          With GPU acceleration on (recommended), the terminal uses the WebGL renderer for crisp,
          artifact-free text — no overlapping or ghosting in rich TUIs. Turn it off only if AOSSH
          shows a black screen on a virtual machine or Windows Server; the terminal then falls back
          to software rendering. If the window is black, start AOSSH with <code>--disable-gpu</code>.
        </p>
        ${now ? `<p class="modal-note">Current terminal renderer: <b>${now}</b></p>` : ''}
        ${s.gpuOffByFlag ? `<p class="modal-note">GPU is off for this run because of <code>--disable-gpu</code> / <code>AOSSH_DISABLE_GPU</code>.</p>` : ''}
        <label class="modal-check">
          <input type="checkbox" id="gpu-disabled" data-action="toggle-gpu" ${disabled ? 'checked' : ''} />
          Disable GPU acceleration (for VMs / Windows Server)
        </label>
        <div id="gpu-restart" class="modal-warn" style="display:${pending ? 'block' : 'none'}">${GPU_RESTART_MSG}</div>
        <div class="modal-actions">
          <button class="btn" data-action="close-modal">Close</button>
          <button class="btn primary" id="gpu-restart-btn" data-action="relaunch-app" style="display:${pending ? 'inline-flex' : 'none'}">Restart now</button>
        </div>
      </div>
    </div>`;
}

async function doToggleGpu(el) {
  let saved = false;
  try { saved = await window.api.setSettings({ disableGpu: el.checked, gpuAutoDisabled: false }); } catch (e) {}
  if (!saved) { el.checked = !el.checked; showToast('❌ Could not save the setting'); return; }
  // Only ask for a restart when the saved value differs from what is running now.
  const pending = el.checked !== gpuOffAtStart;
  const banner = document.getElementById('gpu-restart');
  const btn = document.getElementById('gpu-restart-btn');
  if (banner) { banner.textContent = GPU_RESTART_MSG; banner.style.display = pending ? 'block' : 'none'; }
  if (btn) { btn.textContent = 'Restart now'; delete btn.dataset.confirmed; btn.style.display = pending ? 'inline-flex' : 'none'; }
}

// Restarting drops every SSH session and in-flight transfer, so with open tabs the
// first click only turns the button into an explicit confirmation.
function doRelaunch(el) {
  const open = tabs.length;
  if (open && el.dataset.confirmed !== '1') {
    el.dataset.confirmed = '1';
    el.textContent = 'Restart anyway';
    const banner = document.getElementById('gpu-restart');
    if (banner) banner.textContent = `⚠️ ${open} open session${open > 1 ? 's' : ''} will be closed and any running file transfer interrupted.`;
    return;
  }
  window.api.relaunch();
}

// ── Tools Menu ────────────────────────────────────────────────────────────────
function toggleToolsMenu(e) {
  e.stopPropagation();
  const menu = document.getElementById('tools-menu');
  if (!menu) return;
  menu.style.display = menu.style.display === 'none' ? 'block' : 'none';
}

function showExportModal() {
  const tm = document.getElementById('tools-menu'); if (tm) tm.style.display = 'none';
  document.getElementById('modal-container').innerHTML = `
    <div class="modal-overlay">
      <div class="modal" style="width:380px">
        <h2>Export connections <span class="icon-btn" data-action="close-modal" style="font-size:18px">✕</span></h2>
        <p style="color:#8b949e;font-size:13px;margin:0 0 12px">Encrypt the export with a passphrase so it's safe to move between machines. A plaintext file is readable by anyone who opens it.</p>
        <div class="form-group"><label>Passphrase</label><input id="exp-pass" type="password" placeholder="At least 6 characters" /></div>
        <div class="form-group"><label>Repeat passphrase</label><input id="exp-pass2" type="password" placeholder="Repeat" /></div>
        <div class="modal-actions">
          <button class="btn" data-action="export-plaintext">Export plaintext</button>
          <button class="btn primary" data-action="export-encrypted">Export encrypted</button>
        </div>
      </div>
    </div>`;
  setTimeout(() => document.getElementById('exp-pass')?.focus(), 50);
}

async function doExportEncrypted() {
  const p1 = document.getElementById('exp-pass')?.value || '';
  const p2 = document.getElementById('exp-pass2')?.value || '';
  if (p1.length < 6) { showToast('❌ Passphrase too short (min 6)'); return; }
  if (p1 !== p2) { showToast('❌ Passphrases do not match'); return; }
  const r = await window.api.exportConnectionsEncrypted(p1);
  if (r?.cancelled) return;
  if (r?.ok) { closeModal(); showToast('✅ Exported (encrypted)'); }
  else showToast('❌ ' + (r?.error || 'Failed'));
}

async function doExportPlaintext() {
  closeModal();
  const r = await window.api.exportConnections();   // native warning + plaintext file
  if (r?.ok) showToast('✅ Exported (plaintext)');
  else if (r?.error) showToast('❌ ' + r.error);
}

async function importConnections(mode) {
  const tm = document.getElementById('tools-menu'); if (tm) tm.style.display = 'none';
  const result = await window.api.importConnections();
  if (result?.cancelled) return;
  if (result?.error) { showToast('❌ ' + result.error); return; }
  if (result?.encrypted) { window._importMode = mode; showImportPassphraseModal(); return; }
  applyImport(mode, result.data);
}

function applyImport(mode, data) {
  if (mode === 'replace') {
    connections = data.map(c => ({ ...c, status: 'offline', agentAccess: 'off' }));
  } else {
    // merge — skip duplicates by id
    const existingIds = new Set(connections.map(c => c.id));
    const newConns = data
      .filter(c => !existingIds.has(c.id))
      .map(c => ({ ...c, status: 'offline', agentAccess: 'off' }));
    connections = [...connections, ...newConns];
    showToast(`✅ Imported ${newConns.length} connection(s)`);
  }
  window.api.saveConnections(connections);
  renderSidebar('');
  if (mode === 'replace') showToast(`✅ Replaced with ${connections.length} connection(s)`);
}

function showImportPassphraseModal(err) {
  document.getElementById('modal-container').innerHTML = `
    <div class="modal-overlay">
      <div class="modal" style="width:360px">
        <h2>Encrypted import <span class="icon-btn" data-action="close-modal" style="font-size:18px">✕</span></h2>
        <p style="color:#8b949e;font-size:13px;margin:0 0 12px">This file is encrypted. Enter its passphrase.</p>
        ${err ? `<p style="color:#f85149;font-size:12px;margin:0 0 12px">${escHtml(err)}</p>` : ''}
        <div class="form-group"><input id="import-pass" type="password" placeholder="Passphrase" data-keydown="import-decrypt" /></div>
        <div class="modal-actions">
          <button class="btn" data-action="close-modal">Cancel</button>
          <button class="btn primary" data-action="import-decrypt">Import</button>
        </div>
      </div>
    </div>`;
  setTimeout(() => document.getElementById('import-pass')?.focus(), 50);
}

async function doImportDecrypt() {
  const pw = document.getElementById('import-pass')?.value || '';
  const r = await window.api.importDecrypt(pw);
  if (r?.error) { showImportPassphraseModal(r.error); return; }
  closeModal();
  applyImport(window._importMode || 'merge', r.data);
}


function showToast(msg) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.classList.add('toast-show'), 10);
  setTimeout(() => { t.classList.remove('toast-show'); setTimeout(() => t.remove(), 300); }, 3000);
}

// ── Sidebar ───────────────────────────────────────────────────────────────────
function toggleGroup(key) {
  collapsedGroups[key] = !collapsedGroups[key];
  localStorage.setItem('collapsedGroups', JSON.stringify(collapsedGroups));
  renderSidebar(document.querySelector('.search')?.value || '');
}

function renderSidebar(q = '') {
  const list = document.getElementById('conn-list');
  if (!list) return;

  // Build tree: { group: { __conns: [], subgroup: [conn,...] } }
  const tree = {};
  connections.forEach(c => {
    const g = c.group || 'Default';
    const s = c.subgroup || '';
    if (!tree[g]) tree[g] = { __conns: [] };
    if (s) { if (!tree[g][s]) tree[g][s] = []; if (!c.__placeholder__) tree[g][s].push(c); }
    else { if (!c.__placeholder__) tree[g].__conns.push(c); }
  });

  const ql = q.toLowerCase();
  const match = c => !q || c.name.toLowerCase().includes(ql) || c.host.toLowerCase().includes(ql);

  let html = '';
  Object.keys(tree).forEach(g => {
    const allConns = [
      ...tree[g].__conns,
      ...Object.keys(tree[g]).filter(k => k !== '__conns').flatMap(s => tree[g][s])
    ].filter(match);
    if (!allConns.length) return;

    const gCol = collapsedGroups[g];
    html += `<div class="group-header" data-action="toggle-group" data-group-key="${escHtml(g)}" data-context="group-ctx" data-group="${escHtml(g)}">
      <span class="group-arrow">${gCol ? '▶' : '▼'}</span>
      <span class="group-name">${escHtml(g)}</span>
      <span class="group-count">${allConns.length}</span>
    </div>`;

    if (!gCol) {
      tree[g].__conns.filter(match).forEach(c => { html += connItem(c, false); });
      // Subgroups (including empty ones from placeholders)
      const allSubs = [...new Set(
        connections.filter(c => (c.group||'Default') === g && c.subgroup).map(c => c.subgroup)
      )];
      allSubs.forEach(s => {
        const sc = (tree[g][s] || []).filter(match);
        const sk = `${g}/${s}`;
        const sCol = collapsedGroups[sk];
        html += `<div class="subgroup-header" data-action="toggle-group" data-group-key="${escHtml(sk)}" data-context="subgroup-ctx" data-group="${escHtml(g)}" data-subgroup="${escHtml(s)}">
          <span class="subgroup-arrow">${sCol ? '▶' : '▼'}</span>
          <span class="subgroup-name">${escHtml(s)}</span>
          <span class="group-count">${sc.length}</span>
        </div>`;
        if (!sCol) sc.forEach(c => { html += connItem(c, true); });
      });
    }
  });

  list.innerHTML = html;
  const footer = document.getElementById('sidebar-footer');
  if (footer) {
    const online = connections.filter(c => c.status === 'online').length;
    footer.textContent = `${online} online · ${connections.length} total`;
  }
}

function connItem(c, indented) {
  return `<div class="conn-item ${selectedConnId===c.id?'active':''} ${indented?'indented':''}"
    data-action="highlight-conn" data-conn-id="${c.id}"
    data-dblclick="select-conn"
    data-context="conn-ctx">
    <div class="conn-name">
      <div class="status-dot ${c.status||'offline'}"></div>
      <span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(c.name)}</span>
      ${agentAccessOf(c) !== 'off' ? `<span class="conn-agent" title="Open to AI agents: ${escHtml(AGENT_ACCESS_LABELS[agentAccessOf(c)])}">🤖</span>` : ''}
    </div>
    <div class="conn-host${indented?' indented':''}">${escHtml(c.username)}@${escHtml(c.host)}:${c.port||22}</div>
  </div>`;
}

// ── Context Menu ──────────────────────────────────────────────────────────────
function showCtxMenu(e, group, subgroup) {
  e.preventDefault(); e.stopPropagation();
  const menu = document.getElementById('ctx-menu');
  menu.innerHTML = subgroup !== null ? `
    <div class="ctx-item" data-action="ctx-rename-group" data-group="${escHtml(group)}" data-subgroup="${escHtml(subgroup)}">✏️ Rename</div>
    <div class="ctx-item ctx-danger" data-action="ctx-delete-group" data-group="${escHtml(group)}" data-subgroup="${escHtml(subgroup)}">🗑️ Delete</div>
  ` : `
    <div class="ctx-item" data-action="ctx-add-subgroup" data-group="${escHtml(group)}">＋ Add subgroup</div>
    <div class="ctx-divider"></div>
    <div class="ctx-item" data-action="ctx-rename-group" data-group="${escHtml(group)}">✏️ Rename</div>
    <div class="ctx-item ctx-danger" data-action="ctx-delete-group" data-group="${escHtml(group)}">🗑️ Delete</div>
  `;
  menu.style.display = 'block';
  menu.style.left = Math.min(e.clientX, window.innerWidth - 160) + 'px';
  menu.style.top = Math.min(e.clientY, window.innerHeight - 120) + 'px';
}

function hideContextMenu() {
  const m = document.getElementById('ctx-menu');
  if (m) m.style.display = 'none';
  document.querySelectorAll('.ctx-submenu').forEach(el => el.remove());
}

function showConnCtxMenu(e, connId) {
  e.preventDefault(); e.stopPropagation();
  const conn = connections.find(c => c.id === connId);
  if (!conn) return;
  const menu = document.getElementById('ctx-menu');

  // Build groups/subgroups list for Move submenu
  const allGroups = [...new Set(connections.map(c => c.group||'Default'))];

  menu.innerHTML = `
    <div class="ctx-item ctx-connect" data-action="ctx-connect" data-conn-id="${connId}">⚡ Connect</div>
    <div class="ctx-divider"></div>
    <div class="ctx-item" data-action="ctx-edit" data-conn-id="${connId}">✏️ Edit</div>
    <div class="ctx-item ctx-has-sub" data-hover="move-submenu" data-conn-id="${connId}">
      📂 Move to...
      <span class="ctx-arrow">▶</span>
    </div>
    <div class="ctx-divider"></div>
    <div class="ctx-item ctx-danger" data-action="ctx-delete-conn" data-conn-id="${connId}">🗑️ Delete</div>
  `;

  menu.style.display = 'block';
  menu.style.left = Math.min(e.clientX, window.innerWidth - 180) + 'px';
  menu.style.top = Math.min(e.clientY, window.innerHeight - 160) + 'px';
}

function showMoveSubmenu(e, connId, el) {
  document.querySelectorAll('.ctx-submenu').forEach(el => el.remove());

  const conn = connections.find(c => c.id === connId);
  if (!conn) return;

  const allGroups = [...new Set(connections.map(c => c.group||'Default'))];
  let html = '';
  allGroups.forEach(g => {
    const subs = [...new Set(
      connections.filter(c => (c.group||'Default') === g && c.subgroup).map(c => c.subgroup)
    )];
    const hasSubs = subs.length > 0;
    // Leaf groups (no subgroups) move on click; groups with subgroups open level 2 on hover.
    html += `<div class="ctx-item ctx-submenu-group ${hasSubs?'ctx-has-sub':''}"
      ${hasSubs?'':'data-action="move-conn"'} data-hover="subgroup-level"
      data-conn-id="${connId}" data-group="${escHtml(g)}">
      📁 ${escHtml(g)}${hasSubs?'<span class="ctx-arrow">▶</span>':''}
    </div>`;
  });

  const item = el || e.currentTarget;
  const rect = item.getBoundingClientRect();
  const menu = document.getElementById('ctx-menu');
  const menuRect = menu.getBoundingClientRect();

  const sub = document.createElement('div');
  sub.className = 'ctx-menu ctx-submenu ctx-submenu-l1';
  sub.id = 'ctx-submenu-l1';
  sub.innerHTML = html;
  sub.style.position = 'fixed';
  sub.style.top = rect.top + 'px';
  sub.style.left = (window.innerWidth - menuRect.right > 160 ? menuRect.right + 2 : menuRect.left - 162) + 'px';
  document.body.appendChild(sub);
}

function showSubgroupLevel(e, connId, group, el) {
  // Remove level 2 submenu if exists
  document.querySelectorAll('.ctx-submenu-l2').forEach(el => el.remove());

  const subs = [...new Set(
    connections.filter(c => (c.group||'Default') === group && c.subgroup).map(c => c.subgroup)
  )];
  if (!subs.length) return;

  let html = `<div class="ctx-item ctx-submenu-group" data-action="move-conn" data-conn-id="${connId}" data-group="${escHtml(group)}">
    📁 ${escHtml(group)} <span style="color:#484f58;font-size:11px">(root)</span>
  </div>
  <div class="ctx-divider"></div>`;

  subs.forEach(s => {
    html += `<div class="ctx-item ctx-submenu-sub" data-action="move-conn" data-conn-id="${connId}" data-group="${escHtml(group)}" data-subgroup="${escHtml(s)}">
      ↳ ${escHtml(s)}
    </div>`;
  });

  const item = el || e.currentTarget;
  const rect = item.getBoundingClientRect();
  const l1 = document.getElementById('ctx-submenu-l1');
  const l1Rect = l1 ? l1.getBoundingClientRect() : rect;

  const sub2 = document.createElement('div');
  sub2.className = 'ctx-menu ctx-submenu ctx-submenu-l2';
  sub2.innerHTML = html;
  sub2.style.position = 'fixed';
  sub2.style.top = rect.top + 'px';
  sub2.style.left = (window.innerWidth - l1Rect.right > 160 ? l1Rect.right + 2 : l1Rect.left - 162) + 'px';
  document.body.appendChild(sub2);
}

async function moveConn(connId, group, subgroup) {
  hideContextMenu();
  document.querySelectorAll('.ctx-submenu').forEach(el => el.remove());
  connections = connections.map(c =>
    c.id === connId ? { ...c, group, subgroup: subgroup || null } : c
  );
  await window.api.saveConnections(connections);
  renderSidebar(document.querySelector('.search')?.value || '');
}

function addSubgroup(group) {
  hideContextMenu();
  showInputModal(`Add subgroup to "${group}"`, 'Subgroup name', '', async name => {
    if (!name.trim()) return;
    // Check if subgroup already exists
    const exists = connections.some(c => (c.group||'Default') === group && (c.subgroup||'') === name.trim());
    if (exists) return;
    // Add a placeholder connection that marks the subgroup exists
    // It won't show as a real connection — we filter __placeholder__ in render
    connections.push({
      id: Date.now(),
      __placeholder__: true,
      name: `__subgroup__`,
      group,
      subgroup: name.trim(),
      host: '', port: 22, username: '', status: 'offline',
    });
    await window.api.saveConnections(connections);
    renderSidebar(document.querySelector('.search')?.value || '');
  });
}

function renameGroup(group, subgroup) {
  hideContextMenu();
  const current = subgroup || group;
  showInputModal('Rename', 'New name', current, newName => {
    if (!newName.trim() || newName.trim() === current) return;
    connections = connections.map(c => {
      if (subgroup !== null) {
        if ((c.group||'Default') === group && (c.subgroup||'') === subgroup)
          return { ...c, subgroup: newName.trim() };
      } else {
        if ((c.group||'Default') === group) return { ...c, group: newName.trim() };
      }
      return c;
    });
    window.api.saveConnections(connections);
    renderSidebar(document.querySelector('.search')?.value || '');
  });
}

function showConfirmModal(title, message, onConfirm) {
  const mc = document.getElementById('modal-container');
  mc.innerHTML = `
    <div class="modal-overlay">
      <div class="modal" style="width:320px">
        <h2>${escHtml(title)} <span class="icon-btn" data-action="close-modal" style="font-size:18px">✕</span></h2>
        <p style="color:#8b949e;font-size:13px;margin-bottom:20px">${escHtml(message)}</p>
        <div class="modal-actions">
          <button class="btn" data-action="close-modal">Cancel</button>
          <button class="btn danger" data-action="confirm-modal">Delete</button>
        </div>
      </div>
    </div>`;
  window._confirmModalCallback = onConfirm;
}

function confirmModal() {
  const cb = window._confirmModalCallback;
  closeModal();
  if (cb) cb();
}

function showInputModal(title, label, defaultVal, onConfirm) {
  const mc = document.getElementById('modal-container');
  mc.innerHTML = `
    <div class="modal-overlay">
      <div class="modal" style="width:320px">
        <h2>${escHtml(title)} <span class="icon-btn" data-action="close-modal" style="font-size:18px">✕</span></h2>
        <div class="form-group">
          <label>${escHtml(label)}</label>
          <input id="input-modal-val" value="${escHtml(defaultVal)}" placeholder="${escHtml(label)}" data-keydown="input-modal" />
        </div>
        <div class="modal-actions">
          <button class="btn" data-action="close-modal">Cancel</button>
          <button class="btn primary" data-action="confirm-input-modal">Confirm</button>
        </div>
      </div>
    </div>`;
  setTimeout(() => {
    const inp = document.getElementById('input-modal-val');
    if (inp) { inp.focus(); inp.select(); }
  }, 50);
  window._inputModalCallback = onConfirm;
}

function confirmInputModal() {
  const val = document.getElementById('input-modal-val')?.value || '';
  const cb = window._inputModalCallback;
  closeModal();
  if (cb) cb(val);
}

function deleteGroup(group, subgroup) {
  hideContextMenu();
  const label = subgroup ? `subgroup "${subgroup}"` : `group "${group}"`;
  const count = connections.filter(c =>
    (c.group||'Default') === group && (subgroup ? (c.subgroup||'') === subgroup : true)
  ).length;
  showConfirmModal('Delete', `Delete ${label} and all ${count} connection(s)?`, async () => {
    connections = connections.filter(c =>
      subgroup
        ? !((c.group||'Default') === group && (c.subgroup||'') === subgroup)
        : (c.group||'Default') !== group
    );
    window.api.saveConnections(connections);
    renderSidebar(document.querySelector('.search')?.value || '');
  });
}

// ── Tabs ──────────────────────────────────────────────────────────────────────
function renderTabs() {
  const el = document.getElementById('tabs-container');
  if (!el) return;
  el.innerHTML = tabs.map(t => `
    <div class="tab ${t.id===activeTabId?'active':''}" data-action="set-active-tab" data-tab-id="${t.id}">
      <span>${t.type==='sftp'?'📁':'⚡'}</span>
      <span style="overflow:hidden;text-overflow:ellipsis">${escHtml(t.label)}</span>
      <span class="tab-close" data-action="close-tab" data-tab-id="${t.id}">✕</span>
    </div>`).join('');
}

function renderToolbar() {
  const el = document.getElementById('toolbar');
  if (!el) return;
  const tab = tabs.find(t => t.id === activeTabId);
  if (!tab) { el.innerHTML = ''; return; }
  el.innerHTML = `
    <button class="toolbar-btn ${tab.type==='terminal'?'active':''}" data-action="switch-tab-type" data-tab-type="terminal">⚡ SSH Terminal</button>
    <button class="toolbar-btn ${tab.type==='sftp'?'active':''}" data-action="switch-tab-type" data-tab-type="sftp">📁 SFTP</button>
    <div style="flex:1"></div>
    ${tab.type==='sftp'?`
      <button class="toolbar-btn" data-action="sftp-upload">📤 Upload</button>
      <button class="toolbar-btn" data-action="sftp-mkdir">📁 New Folder</button>
      <button class="toolbar-btn" data-action="sftp-refresh">🔄 Refresh</button>`:''}
    <button class="toolbar-btn" data-action="disconnect-tab" style="color:#f85149">🔌 Disconnect</button>`;
}

function renderPane() {
  renderToolbar();
  const pane = document.getElementById('pane');
  if (!pane) return;
  const tab = tabs.find(t => t.id === activeTabId);
  detachTerminals(tab && tab.type === 'terminal' ? tab.id : null);
  if (!tab) {
    pane.innerHTML = `
      <div class="welcome">
        <div class="welcome-logo">
          <div class="welcome-dot">⚡</div>
          <div class="welcome-title">AOSSH</div>
          <div class="welcome-sub">SSH & SFTP Client</div>
          <div class="welcome-version" id="welcome-version">v...</div>
        </div>
        <div class="welcome-manual">
          <div class="manual-section">
            <div class="manual-title">🖱 Connections</div>
            <div class="manual-item"><span class="manual-key">Single click</span> — select connection</div>
            <div class="manual-item"><span class="manual-key">Double click</span> — connect</div>
            <div class="manual-item"><span class="manual-key">Right click</span> — Connect / Edit / Move / Delete</div>
          </div>
          <div class="manual-section">
            <div class="manual-title">📁 Groups</div>
            <div class="manual-item"><span class="manual-key">Click on group</span> — collapse / expand</div>
            <div class="manual-item"><span class="manual-key">Right click on group</span> — add subgroup / rename / delete</div>
          </div>
          <div class="manual-section">
            <div class="manual-title">⚡ Sessions</div>
            <div class="manual-item"><span class="manual-key">SSH Terminal</span> — interactive shell</div>
            <div class="manual-item"><span class="manual-key">SFTP</span> — file manager, upload & download</div>
            <div class="manual-item"><span class="manual-key">Multiple tabs</span> — connect to several servers at once</div>
          </div>
          <div class="manual-section">
            <div class="manual-title">📂 SFTP</div>
            <div class="manual-item"><span class="manual-key">Drag & drop</span> — upload files into the file list</div>
            <div class="manual-item"><span class="manual-key">Right click file/folder</span> — download, edit, rename, delete</div>
            <div class="manual-item"><span class="manual-key">✕ in status bar</span> — cancel active upload</div>
          </div>
          <div class="manual-section">
            <div class="manual-title">🤖 AI agents</div>
            <div class="manual-item"><span class="manual-key">🤖 button</span> — let Claude Code and other MCP agents use your servers</div>
            <div class="manual-item"><span class="manual-key">Edit → Agent access</span> — off, read-only, ask or full, per connection</div>
            <div class="manual-item"><span class="manual-key">Passwords</span> — never shown to the agent</div>
          </div>
          <div class="manual-section">
            <div class="manual-title">🔐 Security</div>
            <div class="manual-item"><span class="manual-key">Host key</span> — verified on connect; warns if a known server's key changes</div>
            <div class="manual-item"><span class="manual-key">Passwords</span> — encrypted on disk, never stored in plaintext</div>
            <div class="manual-item"><span class="manual-key">⚙️ → Master password</span> — encrypt with a passphrase, asked at startup</div>
            <div class="manual-item"><span class="manual-key">Export</span> — optionally passphrase-encrypted for safe transfer</div>
          </div>
        </div>
      </div>`;
    window.api.getVersion().then(v => {
      const el = document.getElementById('welcome-version');
      if (el) el.textContent = 'v' + v;
    });
    return;
  }
  if (tab.type === 'terminal') {
    const entry = terminals[tab.id];
    if (entry && pane.contains(entry.host)) return;   // already on screen — nothing to rebuild
    pane.innerHTML = `<div id="terminal-container"></div><div class="terminal-footer"></div>`;
    if (!entry) initTerminal(tab);
    showTerminal(tab);
  } else {
    pane.innerHTML = `
      <div class="sftp-path">
        <span>📁</span>
        <input id="sftp-path-input" value="${escHtml(tab.sftpPath||'/')}" data-keydown="sftp-path" />
        <button class="icon-btn" data-action="sftp-refresh">↻</button>
      </div>
      <div class="file-header"><span>Name</span><span>Size</span><span>Modified</span><span>Actions</span></div>
      <div class="file-list" id="file-list">
        <div style="padding:20px;color:#484f58;text-align:center">Loading...</div>
      </div>
      <div class="sftp-status">
        <div id="sftp-status-default"><span id="sftp-count">—</span><span>Drop files here to upload</span></div>
        <div id="sftp-progress-bar" class="sftp-progress-bar" style="display:none"></div>
      </div>`;
    loadSftp(tab);
  }
}

// ── Terminal ──────────────────────────────────────────────────────────────────
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Establish (or re-establish) SSH connection and register IPC data/close listeners.
// Returns a promise that resolves on success, rejects on failure.
function doSshConnect(tab, term, conn) {
  const id = String(tab.id);
  conn.status = 'connecting'; renderSidebar('');
  window.api.removeListeners(id);
  // Listen before connecting: the server's first output (banner, prompt) can reach
  // this window before the connect call itself reports success.
  window.api.onData(id, d => term.write(d));
  return window.api.connect({ id, host:conn.host, port:conn.port||22, username:conn.username, password:conn.password, privateKey:conn.privateKey||null })
    .then(() => {
      conn.status = 'online'; renderSidebar('');
      const entry = terminals[tab.id];
      if (entry) { entry.reconnectCancel = null; entry.manualReconnect = null; }
      // A new shell starts at the default PTY size; give it the real one.
      window.api.resize({ id, cols: term.cols, rows: term.rows });
      window.api.onClosed(id, info => {
        conn.status = 'offline'; renderSidebar('');
        if (info.clean) {
          // The remote shell ended by itself (exit / logout / Ctrl+D): not a drop.
          term.writeln('\x1b[33m\r\nSession ended.\x1b[0m');
          offerManualReconnect(tab, term, conn);
          return;
        }
        term.writeln('\x1b[1;31m\r\nConnection closed.\x1b[0m');
        startReconnect(tab, term, conn);
      });
    });
}

// Leave the tab idle but let Enter start a fresh connection.
function offerManualReconnect(tab, term, conn) {
  const entry = terminals[tab.id];
  if (!entry) return;
  term.writeln('\x1b[90mPress Enter to reconnect.\x1b[0m');
  entry.manualReconnect = () => {
    term.writeln(`\x1b[1;34mConnecting to ${conn.host}:${conn.port||22}...\x1b[0m`);
    doSshConnect(tab, term, conn).catch(err => {
      term.writeln(`\x1b[1;31mConnection failed: ${err}\x1b[0m`);
      conn.status = 'offline'; renderSidebar('');
      offerManualReconnect(tab, term, conn);
    });
  };
}

// Auto-reconnect after a dropped connection: one attempt after each of these
// delays, then give up (endless retries with a stale password get an IP banned).
const RECONNECT_DELAYS = [10, 30, 60];

async function startReconnect(tab, term, conn) {
  const entry = terminals[tab.id];
  if (!entry) return;

  let cancelled = false;
  entry.reconnectCancel = () => {
    cancelled = true;
    entry.reconnectCancel = null;
    term.writeln('\x1b[33m\r\nReconnect cancelled.\x1b[0m');
    offerManualReconnect(tab, term, conn);
  };
  // Stop on Ctrl+C or when the tab has been closed meanwhile.
  const stopped = () => cancelled || terminals[tab.id] !== entry;

  for (let attempt = 1; attempt <= RECONNECT_DELAYS.length; attempt++) {
    for (let i = RECONNECT_DELAYS[attempt - 1]; i > 0; i--) {
      if (stopped()) return;
      term.write(`\r\x1b[2K\x1b[33mReconnecting in ${i}s... [Ctrl+C to cancel]\x1b[0m`);
      await sleep(1000);
    }
    if (stopped()) return;

    term.writeln(`\r\x1b[2K\x1b[1;34mAttempt ${attempt} of ${RECONNECT_DELAYS.length}...\x1b[0m`);
    try {
      await doSshConnect(tab, term, conn);
      term.writeln('\x1b[1;32mReconnected!\x1b[0m');
      return;
    } catch (_) {
      conn.status = 'offline'; renderSidebar('');
    }
  }
  if (stopped()) return;
  entry.reconnectCancel = null;
  term.writeln(`\x1b[1;31mCould not reconnect after ${RECONNECT_DELAYS.length} attempts.\x1b[0m`);
  offerManualReconnect(tab, term, conn);
}

// Each terminal lives in its own persistent host element (`entry.host`) that is
// created once and moved in and out of #terminal-container as tabs change. xterm
// must not be open()ed twice — in xterm 6 a second open() is a no-op — so the pane
// re-attaches the host instead of re-opening the terminal.

// Fit the terminal to its host and push the size to the remote PTY.
function fitTerm(tab, entry) {
  // A detached host has no size; fitting it would shrink the PTY to nothing.
  if (!entry.host.isConnected) return;
  const d = entry.fitAddon.proposeDimensions();
  if (!d || !Number.isFinite(d.cols) || !Number.isFinite(d.rows)) return;
  const rows = Math.max(1, d.rows - 1);
  if (entry.term.cols !== d.cols || entry.term.rows !== rows) entry.term.resize(d.cols, rows);
  window.api.resize({ id: String(tab.id), cols: entry.term.cols, rows: entry.term.rows });
}

// Renderer: WebGL (GPU-accelerated glyph atlas) — the same crisp, artifact-free
// renderer VS Code/Termius use. It handles fractional display scaling correctly,
// so text never smears or overlaps in fast-redrawing TUIs (Claude Code, htop…).
// We deliberately do NOT use the Canvas addon: on Windows at 125%/150% scaling
// its atlas leaves ghost glyphs and overlapping text. If WebGL is unavailable
// (GPU acceleration disabled for a VM, or context loss), xterm uses its built-in
// DOM renderer, which is slower on huge dumps but always renders cleanly.
//
// Only the visible terminal holds a WebGL context: Chromium caps live contexts
// per page (~16) and force-loses the oldest, so one context per open tab would
// silently degrade old tabs. Attaching on show also retries after a context loss.
function attachWebgl(tab, entry) {
  if (entry.webgl) return;
  try {
    const webgl = new WebglAddon.WebglAddon();
    // The browser can drop the context (OOM, GPU reset, suspend). Dispose the addon
    // on loss so xterm reverts to the DOM renderer instead of freezing.
    webgl.onContextLoss(() => { releaseWebgl(entry); updateTerminalFooter(tab.id); });
    entry.term.loadAddon(webgl);
    entry.webgl = webgl;
  } catch (e) {
    entry.webgl = null;
    console.warn('WebGL renderer unavailable, using DOM renderer:', e);
  }
}
function releaseWebgl(entry) {
  const webgl = entry.webgl;
  entry.webgl = null;
  if (webgl) { try { webgl.dispose(); } catch (e) {} }
}

// The footer stays empty in the normal (WebGL) case and only speaks up on fallback.
function updateTerminalFooter(tabId) {
  if (activeTabId !== tabId) return;
  const entry = terminals[tabId];
  const f = document.querySelector('.terminal-footer');
  if (!entry || !f) return;
  f.dataset.renderer = entry.webgl ? 'webgl' : 'dom';
  f.textContent = entry.webgl ? '' : 'software rendering (WebGL unavailable)';
}

// Take every terminal except `exceptTabId` off screen and free its WebGL context.
function detachTerminals(exceptTabId) {
  for (const [id, entry] of Object.entries(terminals)) {
    if (String(exceptTabId) === id) continue;
    releaseWebgl(entry);
    entry.host.remove();
  }
}

// Put an existing terminal into the freshly rendered #terminal-container.
function showTerminal(tab) {
  const entry = terminals[tab.id];
  const container = document.getElementById('terminal-container');
  if (!entry || !container) return;
  container.appendChild(entry.host);
  attachWebgl(tab, entry);
  updateTerminalFooter(tab.id);
  fitTerm(tab, entry);
  entry.term.refresh(0, entry.term.rows - 1);
  // Cell metrics may not be measured yet right after (re)attaching; fit again.
  setTimeout(() => { if (terminals[tab.id] === entry) fitTerm(tab, entry); }, 50);
}

// Create the terminal for a tab and start its SSH connection. Called once per tab.
function initTerminal(tab) {
  const conn = connections.find(c => c.id === tab.connId);
  const termTheme = { background:'#0d1117', foreground:'#c9d1d9', cursor:'#58a6ff', selectionBackground:'rgba(88,166,255,0.3)',
    scrollbarSliderBackground:'#30363d', scrollbarSliderHoverBackground:'#484f58', scrollbarSliderActiveBackground:'#484f58' };
  // allowProposedApi is required for the Unicode11 addon (term.unicode is a
  // "proposed" API) — without it the addon throws and text falls back to
  // Unicode 6 widths, garbling emoji/box-drawing TUIs.
  const term = new Terminal({ allowProposedApi:true, cursorBlink:true, fontSize:13, fontFamily:"'Cascadia Code','JetBrains Mono','Fira Code','Consolas',monospace", theme:termTheme, scrollback:5000, scrollOnUserInput:true,
    // xterm 6 draws its own scrollbar; this width is also what the fit addon reserves.
    overviewRuler:{ width:6 } });
  // Correct character widths (emoji, box-drawing, CJK, braille spinners) so the
  // monospace grid stays aligned in rich TUIs. Without this xterm uses old
  // Unicode 6 width tables and text drifts / words merge.
  try { term.loadAddon(new Unicode11Addon.Unicode11Addon()); term.unicode.activeVersion = '11'; } catch (e) { console.warn('Unicode11 addon failed to load:', e); }
  const fitAddon = new FitAddon.FitAddon();
  term.loadAddon(fitAddon);
  const container = document.getElementById('terminal-container');
  if (!container) return;
  const host = document.createElement('div');
  host.className = 'term-host';
  container.appendChild(host);   // attach before open() so xterm can measure cells
  term.open(host);
  const entry = { term, fitAddon, host, webgl: null, reconnectCancel: null, manualReconnect: null, resizeObserver: null };
  terminals[tab.id] = entry;
  // One observer for the terminal's whole life: the host element never changes.
  entry.resizeObserver = new ResizeObserver(() => fitTerm(tab, entry));
  entry.resizeObserver.observe(host);
  if (!conn) { term.writeln('\x1b[1;31mConnection config not found.\x1b[0m'); return; }

  // Keystrokes → SSH (registered once; works across reconnects via same tab id)
  term.onData(d => {
    // With no live session, Enter starts a manual reconnect and other keys do nothing.
    if (entry.manualReconnect) {
      if (d === '\r') { const go = entry.manualReconnect; entry.manualReconnect = null; go(); }
      return;
    }
    window.api.write({ id:String(tab.id), data:d });
  });

  // Paste text respecting bracketed paste mode (fixes YAML/indentation corruption)
  const pasteToTerminal = text => {
    if (!text) return;
    const bracketed = terminals[tab.id]?.term?.modes?.bracketedPasteMode;
    const data = bracketed ? '\x1b[200~' + text + '\x1b[201~' : text;
    window.api.write({ id: String(tab.id), data });
  };

  // Ctrl+V paste, Ctrl+C copy/cancel-reconnect, Shift+Insert paste
  term.attachCustomKeyEventHandler(e => {
    if (e.type !== 'keydown') return true;
    if ((e.ctrlKey && e.code === 'KeyV') || (e.code === 'Insert' && e.shiftKey)) {
      window.api.clipboardRead().then(pasteToTerminal);
      return false;
    }
    if (e.ctrlKey && e.code === 'KeyC') {
      if (term.hasSelection()) {
        window.api.clipboardWrite(term.getSelection());
        return false;
      }
      // Cancel pending reconnect if active
      const entry = terminals[tab.id];
      if (entry?.reconnectCancel) { entry.reconnectCancel(); return false; }
    }
    return true;
  });

  // Auto-copy on mouse selection
  term.onSelectionChange(() => {
    const sel = term.getSelection();
    if (sel) window.api.clipboardWrite(sel);
  });

  // Register window-level paste/contextmenu handlers once (shared across all tabs).
  // Window-level capture fires before xterm's own document/window listeners,
  // preventing double-paste on Ctrl+V and enabling right-click paste.
  if (!terminalPasteHandlersRegistered) {
    terminalPasteHandlersRegistered = true;

    // Block paste events so xterm never processes them (our Ctrl+V handler does it)
    window.addEventListener('paste', e => {
      const tc = document.getElementById('terminal-container');
      if (tc && tc.contains(e.target)) {
        e.stopImmediatePropagation();
        e.preventDefault();
      }
    }, true);

    // Right-click → paste clipboard into active terminal
    window.addEventListener('contextmenu', e => {
      const tc = document.getElementById('terminal-container');
      if (!tc || !tc.contains(e.target)) return;
      e.stopImmediatePropagation();
      e.preventDefault();
      const tid = activeTabId;
      const bracketed = terminals[tid]?.term?.modes?.bracketedPasteMode;
      window.api.clipboardRead().then(text => {
        if (!text) return;
        window.api.write({ id: String(tid), data: bracketed ? '\x1b[200~' + text + '\x1b[201~' : text });
      });
    }, true);
  }

  term.writeln(`\x1b[1;34mConnecting to ${conn.host}:${conn.port||22}...\x1b[0m`);
  doSshConnect(tab, term, conn)
    .catch(err => {
      term.writeln(`\x1b[1;31mConnection failed: ${err}\x1b[0m`); conn.status='offline'; renderSidebar('');
      offerManualReconnect(tab, term, conn);
    });
}

// ── SFTP ──────────────────────────────────────────────────────────────────────
function updateSftpProgress(data) {
  const bar = document.getElementById('sftp-progress-bar');
  const status = document.getElementById('sftp-status-default');
  if (!bar || !status) return;
  if (!data) {
    bar.style.display = 'none';
    status.style.display = '';
    return;
  }
  status.style.display = 'none';
  bar.style.display = 'flex';
  const pct = data.total ? Math.round((data.transferred / data.total) * 100) : null;
  const tab = tabs.find(t => t.id === activeTabId);
  bar.innerHTML = `<span class="sftp-progress-name">${escHtml(data.name)}</span><div class="sftp-progress-track"><div class="sftp-progress-fill" style="width:${pct ?? 50}%"></div></div><span class="sftp-progress-pct">${pct !== null ? pct + '%' : '...'}</span><button class="sftp-cancel-btn" title="Cancel" data-action="cancel-upload">✕</button>`;
}

async function cancelUpload() {
  const tab = tabs.find(t => t.id === activeTabId);
  if (!tab) return;
  await window.api.sftpCancelUpload({ id: String(tab.id) });
  updateSftpProgress(null);
}

async function loadSftp(tab) {
  if (!sftpProgressListeners.has(tab.id)) {
    sftpProgressListeners.add(tab.id);
    window.api.onSftpProgress(String(tab.id), data => updateSftpProgress(data));
  }
  if (!terminals[tab.id]) {
    const conn = connections.find(c => c.id === tab.connId);
    if (!conn) return;
    try {
      await window.api.connect({ id:String(tab.id), host:conn.host, port:conn.port||22, username:conn.username, password:conn.password, privateKey:conn.privateKey||null });
      conn.status = 'online'; renderSidebar('');
    } catch(e) {
      const l = document.getElementById('file-list');
      if (l) l.innerHTML = `<div style="padding:20px;color:#f85149">Connection failed: ${escHtml(String(e))}</div>`;
      return;
    }
  }
  try {
    const files = await window.api.sftpList({ id:String(tab.id), remotePath:tab.sftpPath||'/' });
    const list = document.getElementById('file-list');
    const count = document.getElementById('sftp-count');
    if (!list) return;
    if (count) count.textContent = `${files.length} items`;
    list.innerHTML = [{ name:'..', type:'dir', size:null, modified:'' }, ...files].map(f => {
      const fp = f.name==='..' ? parentPath(tab.sftpPath||'/') : joinPath(tab.sftpPath||'/', f.name);
      return `<div class="file-row"
        data-path="${escHtml(fp)}" data-name="${escHtml(f.name)}" data-type="${escHtml(f.type)}"
        data-cur-path="${escHtml(tab.sftpPath||'/')}"
        data-dblclick="file-open" data-context="file-ctx">
        <div class="file-name">${f.type==='dir'?'📁':'📄'}<span>${escHtml(f.name)}</span></div>
        <div class="file-size">${f.size!=null?formatSize(f.size):'—'}</div>
        <div class="file-date">${escHtml(f.modified||'—')}</div>
        <div class="file-actions">
          ${f.type==='file'?`<button class="icon-btn" title="Download" data-action="download-file">⬇</button>`:''}
          ${f.name!=='..'?`<button class="icon-btn del" title="Delete" data-action="delete-file">🗑️</button>`:''}
        </div>
      </div>`;
    }).join('');
  } catch(e) {
    const list = document.getElementById('file-list');
    if (list) list.innerHTML = `<div style="padding:20px;color:#f85149">Error: ${escHtml(String(e))}</div>`;
  }
}

function handleFileClick(name, type, currentPath) {
  if (type !== 'dir') return;
  const tab = tabs.find(t => t.id === activeTabId);
  if (!tab) return;
  tab.sftpPath = name === '..' ? parentPath(currentPath) : joinPath(currentPath, name);
  const inp = document.getElementById('sftp-path-input');
  if (inp) inp.value = tab.sftpPath;
  loadSftp(tab);
}

function navigateSftp(path) { const tab = tabs.find(t => t.id===activeTabId); if (tab) { tab.sftpPath=path; loadSftp(tab); } }
async function downloadFile(p) {
  const tab = tabs.find(t => t.id===activeTabId); if (!tab) return;
  try {
    const r = await window.api.sftpGet({ id:String(tab.id), remotePath:p });
    if (r?.cancelled) return;
    if (r?.denied) { offerSudoDownload(tab, r.name); return; }
    showToast('✅ Saved to ' + r.filePath);
  } catch(e) { showToast('❌ Download failed: ' + ipcErrorText(e)); }
}

// Electron wraps a rejected IPC call as "Error: Error invoking remote method 'x': <reason>".
function ipcErrorText(e) {
  return String(e).replace(/^Error: Error invoking remote method '[^']*': /, '').replace(/^Error: /, '');
}

// The server refused to let the login user read the file: offer to fetch it with sudo.
let sudoDownloadTabId = null;
function offerSudoDownload(tab, name) {
  const conn = connections.find(c => c.id === tab.connId);
  sudoDownloadTabId = tab.id;
  document.getElementById('modal-container').innerHTML = `
    <div class="modal-overlay">
      <div class="modal modal-wide">
        <h2>No permission to read <span class="icon-btn modal-x" data-action="close-modal">✕</span></h2>
        <p class="modal-note">User <code>${escHtml(conn?.username || '?')}</code> is not allowed to read <code>${escHtml(name)}</code> on the server.</p>
        <p class="modal-note">Download it with <code>sudo</code>? AOSSH will run <code>sudo cat</code> on the server${conn?.password ? ', using this connection’s saved password' : ' (this connection has no saved password, so passwordless sudo is required)'}.</p>
        <div class="modal-actions">
          <button class="btn" data-action="close-modal">Cancel</button>
          <button class="btn primary" data-action="sudo-download">Download with sudo</button>
        </div>
      </div>
    </div>`;
}

async function doSudoDownload() {
  const tabId = sudoDownloadTabId;
  sudoDownloadTabId = null;
  closeModal();
  if (tabId == null) return;
  try {
    const r = await window.api.sftpGetSudo({ id:String(tabId) });
    showToast('✅ Saved to ' + r.filePath);
  } catch(e) { showToast('❌ sudo download failed: ' + ipcErrorText(e)); }
}
async function downloadDir(p) {
  const tab = tabs.find(t => t.id===activeTabId); if (!tab) return;
  showToast('⬇ Downloading folder...');
  try {
    const r = await window.api.sftpDownloadDir({ id:String(tab.id), remotePath:p });
    if (!r?.cancelled) showToast('✅ Folder downloaded');
  } catch(e) { showToast('❌ ' + e); }
}
async function deleteFile(p, type) {
  showConfirmModal('Delete', `Delete "${p}"?`, async () => {
    const tab = tabs.find(t => t.id===activeTabId);
    if (!tab) return;
    if (type === 'dir') await window.api.sftpDeleteDir({ id:String(tab.id), remotePath:p });
    else await window.api.sftpDelete({ id:String(tab.id), remotePath:p });
    loadSftp(tab);
  });
}
async function sftpUpload() {
  const tab = tabs.find(t => t.id===activeTabId); if (!tab) return;
  const localPaths = await window.api.sftpPickFiles();
  if (localPaths?.length) uploadLocalFiles(tab, localPaths);
}

// Upload local files into the tab's current remote folder (Upload button and
// drag-and-drop both end up here). Files whose name already exists on the server
// are never overwritten silently: the user chooses Overwrite / Skip / Cancel.
let pendingUpload = null;
const localBaseName = p => p.split(/[\\/]/).pop();

async function uploadLocalFiles(tab, localPaths) {
  const remotePath = tab.sftpPath || '/';
  let existing;
  try {
    existing = await window.api.sftpList({ id:String(tab.id), remotePath });
  } catch (e) { showToast('❌ Upload failed: ' + e); return; }
  const byName = new Map(existing.map(f => [f.name, f.type]));

  // A folder with the same name cannot be replaced by a file — never upload those.
  const blocked   = localPaths.filter(p => byName.get(localBaseName(p)) === 'dir');
  const conflicts = localPaths.filter(p => byName.get(localBaseName(p)) === 'file');
  const fresh     = localPaths.filter(p => !byName.has(localBaseName(p)));
  if (blocked.length) showToast(`⚠️ Skipped ${blocked.length}: a folder with that name exists`);
  if (!conflicts.length) { if (fresh.length) doUpload(tab, remotePath, fresh, 0); return; }

  pendingUpload = { tab, remotePath, fresh, conflicts };
  const shown = conflicts.slice(0, 8).map(p => `<div class="upload-conflict-name">${escHtml(localBaseName(p))}</div>`).join('');
  const more = conflicts.length > 8 ? `<div class="upload-conflict-name">…and ${conflicts.length - 8} more</div>` : '';
  document.getElementById('modal-container').innerHTML = `
    <div class="modal-overlay">
      <div class="modal modal-wide">
        <h2>Overwrite files? <span class="icon-btn modal-x" data-action="close-modal">✕</span></h2>
        <p class="modal-note">${conflicts.length === 1 ? 'This file already exists' : `These ${conflicts.length} files already exist`} in <code>${escHtml(remotePath)}</code>:</p>
        <div class="upload-conflict-list">${shown}${more}</div>
        <div class="modal-actions">
          <button class="btn" data-action="close-modal">Cancel</button>
          ${fresh.length || conflicts.length > 1 ? `<button class="btn" data-action="upload-skip">Skip existing</button>` : ''}
          <button class="btn danger" data-action="upload-overwrite">Overwrite</button>
        </div>
      </div>
    </div>`;
}

function resolveUploadConflict(choice) {
  const p = pendingUpload;
  pendingUpload = null;
  closeModal();
  if (!p) return;
  const paths = choice === 'overwrite' ? [...p.fresh, ...p.conflicts] : p.fresh;
  const skipped = choice === 'overwrite' ? 0 : p.conflicts.length;
  if (!paths.length) { showToast(`Skipped ${skipped} existing file(s) — nothing uploaded`); return; }
  doUpload(p.tab, p.remotePath, paths, skipped);
}

// `sudoPassword` is set when the upload is being repeated as root (see offerSudo).
async function doUpload(tab, remotePath, localPaths, skipped, sudoPassword) {
  const viaSudo = sudoPassword !== undefined;
  const args = { id:String(tab.id), remotePath, localPaths };
  showToast(`⬆ Uploading ${localPaths.length} file(s)${viaSudo ? ' with sudo' : ''}...`);
  try {
    if (viaSudo) await window.api.sftpSudoUploadFiles({ ...args, password: sudoPassword });
    else await window.api.sftpUploadFiles(args);
    showToast(`✅ Uploaded ${localPaths.length} file(s)` + (viaSudo ? ' with sudo' : '') + (skipped ? `, skipped ${skipped} existing` : ''));
  } catch (e) {
    if (viaSudo) throw e;   // reported by runSudo
    if (isPermissionError(e)) {
      offerSudo(tab, `Upload to ${remotePath}`, pw => doUpload(tab, remotePath, localPaths, skipped, pw));
      return;
    }
    showToast('❌ Upload failed: ' + e);
  }
  // Refresh only if the user is still looking at that folder.
  if (activeTabId === tab.id && tab.type === 'sftp' && (tab.sftpPath || '/') === remotePath) loadSftp(tab);
}

// ── sudo fallback ─────────────────────────────────────────────────────────────
// SFTP works as the login user. When the server refuses an upload or a file
// read/save with "permission denied", offer to repeat it as root via sudo.
const isPermissionError = e => /permission denied/i.test(String(e));
let pendingSudo = null;

// `run(password)` repeats the operation as root and reports its own success.
// `onCancel` runs if the user declines (e.g. to give the editor its text back).
function offerSudo(tab, what, run, onCancel, problem) {
  const conn = connections.find(c => c.id === tab.connId);
  // "Don't ask again" was ticked earlier in this tab: go straight to sudo.
  if (tab.sudoRemembered && !problem) { runSudo(tab, what, run, onCancel, tab.sudoPassword, true); return; }
  pendingSudo = { tab, what, run, onCancel };
  const hasSaved = !!(tab.sudoPassword || conn?.password);
  document.getElementById('modal-container').innerHTML = `
    <div class="modal-overlay">
      <div class="modal modal-wide">
        <h2>Permission denied <span class="icon-btn modal-x" data-action="close-modal">✕</span></h2>
        <p class="modal-note"><b>${escHtml(what)}</b> was refused by the server: <code>${escHtml(conn?.username || 'this user')}</code> has no access.
          Retry as root with <code>sudo</code>?</p>
        ${problem ? `<div class="modal-warn sudo-problem">${escHtml(problem)}</div>` : ''}
        <div class="form-group"><input id="sudo-password" type="password" data-keydown="sudo-password"
          placeholder="${hasSaved ? 'sudo password (empty = use the saved password)' : 'sudo password'}" /></div>
        <label class="modal-check"><input type="checkbox" id="sudo-remember" /> Don't ask again in this tab</label>
        <div class="modal-actions">
          <button class="btn" data-action="close-modal">Cancel</button>
          <button class="btn primary" data-action="sudo-confirm">Retry with sudo</button>
        </div>
      </div>
    </div>`;
  setTimeout(() => document.getElementById('sudo-password')?.focus(), 50);
}

function confirmSudo() {
  const p = pendingSudo;
  if (!p) return;
  const conn = connections.find(c => c.id === p.tab.connId);
  const typed = document.getElementById('sudo-password')?.value || '';
  const remember = !!document.getElementById('sudo-remember')?.checked;
  pendingSudo = null;   // cleared first so closeModal() does not treat this as a cancel
  closeModal();
  runSudo(p.tab, p.what, p.run, p.onCancel, typed || p.tab.sudoPassword || conn?.password || '', remember);
}

async function runSudo(tab, what, run, onCancel, password, remember) {
  try {
    await run(password);
    tab.sudoPassword = password;   // kept in memory for this tab only
    if (remember) tab.sudoRemembered = true;
  } catch (e) {
    if (String(e).includes('SUDO_AUTH')) {
      tab.sudoRemembered = false;
      offerSudo(tab, what, run, onCancel, 'sudo did not accept the password.');
    } else {
      showToast(`❌ ${what} failed: ${e}`);
      if (onCancel) onCancel();
    }
  }
}

function sftpMkdir() {
  showInputModal('New Folder', 'Folder name', '', async name => {
    if (!name) return;
    const tab = tabs.find(t => t.id===activeTabId); if (!tab) return;
    try {
      await window.api.sftpMkdir({ id:String(tab.id), remotePath:joinPath(tab.sftpPath||'/', name) });
      loadSftp(tab);
    } catch(e) { showToast('❌ ' + e); }
  });
}
function sftpRefresh() { const tab = tabs.find(t => t.id===activeTabId); if (tab) loadSftp(tab); }

async function sftpHandleDrop(e, el) {
  e.preventDefault();
  (el || e.currentTarget).classList.remove('drag-over');
  const tab = tabs.find(t => t.id===activeTabId); if (!tab) return;
  const files = [...e.dataTransfer.files];
  if (!files.length) return;
  const localPaths = files.map(f => window.api.getPathForFile(f)).filter(Boolean);
  if (!localPaths.length) return;
  uploadLocalFiles(tab, localPaths);
}

function sftpFileCtxMenu(e, row) {
  e.preventDefault();
  hideContextMenu();
  const fp   = row.dataset.path;
  const name = row.dataset.name;
  const type = row.dataset.type;
  window._sftpCtxFile = { fp, name, type };
  const isFile   = type === 'file';
  const isParent = name === '..';
  const menu = document.getElementById('ctx-menu');
  menu.innerHTML = `
    ${isFile  ? `<div class="ctx-item" data-action="ctx-download-file">⬇️ Download</div>` : ''}
    ${!isFile && !isParent ? `<div class="ctx-item" data-action="ctx-download-dir">⬇️ Download folder</div>` : ''}
    ${isFile ? `<div class="ctx-item" data-action="ctx-edit-file">✏️ Edit</div>` : ''}
    ${!isParent ? `<div class="ctx-item" data-action="ctx-rename-file">📝 Rename</div>` : ''}
    ${!isParent ? `<div class="ctx-divider"></div><div class="ctx-item ctx-danger" data-action="ctx-delete-file">🗑️ Delete</div>` : ''}
  `;
  menu.style.display = 'block';
  menu.style.left = Math.min(e.clientX, window.innerWidth - 160) + 'px';
  menu.style.top  = Math.min(e.clientY, window.innerHeight - 130) + 'px';
}

function sftpRenameFile(fp, currentName) {
  showInputModal('Rename', 'New name', currentName, async newName => {
    if (!newName || newName === currentName) return;
    const tab = tabs.find(t => t.id===activeTabId); if (!tab) return;
    const newPath = fp.slice(0, fp.lastIndexOf('/') + 1) + newName;
    try {
      await window.api.sftpRename({ id:String(tab.id), oldPath:fp, newPath });
      loadSftp(tab);
    } catch(e) { showToast('❌ Rename failed: ' + e); }
  });
}

async function sftpEditFile(fp, sudoPassword) {
  const tab = tabs.find(t => t.id===activeTabId); if (!tab) return;
  const viaSudo = sudoPassword !== undefined;
  const args = { id:String(tab.id), remotePath:fp };
  showToast('📄 Loading file...');
  try {
    const r = viaSudo ? await window.api.sftpSudoReadFile({ ...args, password: sudoPassword })
                      : await window.api.sftpReadFile(args);
    showFileEditModal(fp, r.content);
  } catch(e) {
    if (viaSudo) throw e;   // reported by runSudo
    if (isPermissionError(e)) { offerSudo(tab, `Open ${fp}`, pw => sftpEditFile(fp, pw)); return; }
    showToast('❌ ' + e);
  }
}

function showFileEditModal(fp, content) {
  window._editFilePath = fp;
  const mc = document.getElementById('modal-container');
  mc.innerHTML = `
    <div class="modal-overlay">
      <div class="modal" style="width:720px;max-width:92vw">
        <h2>Edit: ${escHtml(fp.split('/').pop())} <span class="icon-btn" data-action="close-modal" style="font-size:18px">✕</span></h2>
        <textarea id="file-edit-content" class="file-editor">${escHtml(content)}</textarea>
        <div class="modal-actions">
          <button class="btn" data-action="close-modal">Cancel</button>
          <button class="btn primary" data-action="save-edit">Save</button>
        </div>
      </div>
    </div>`;
  setTimeout(() => document.getElementById('file-edit-content')?.focus(), 50);
}

function sftpSaveEdit() {
  const fp      = window._editFilePath;
  const content = document.getElementById('file-edit-content')?.value;
  if (!fp || content === undefined) return;
  const tab = tabs.find(t => t.id===activeTabId); if (!tab) return;
  closeModal();
  saveRemoteFile(tab, fp, content);
}

// Save editor text to the server. If the save fails or sudo is declined, the
// editor is reopened with the text so nothing typed is lost.
async function saveRemoteFile(tab, fp, content, sudoPassword) {
  const viaSudo = sudoPassword !== undefined;
  const args = { id:String(tab.id), remotePath:fp, content };
  const reopen = () => showFileEditModal(fp, content);
  try {
    if (viaSudo) await window.api.sftpSudoWriteFile({ ...args, password: sudoPassword });
    else await window.api.sftpWriteFile(args);
    showToast('✅ File saved' + (viaSudo ? ' with sudo' : ''));
    if (activeTabId === tab.id && tab.type === 'sftp') loadSftp(tab);
  } catch(e) {
    if (viaSudo) throw e;   // reported by runSudo, which reopens the editor
    if (isPermissionError(e)) { offerSudo(tab, `Save ${fp}`, pw => saveRemoteFile(tab, fp, content, pw), reopen); return; }
    showToast('❌ Save failed: ' + e);
    reopen();
  }
}

// ── Tab management ────────────────────────────────────────────────────────────
function highlightConn(id) {
  selectedConnId = id;
  // Update selection in place instead of rebuilding the list: re-rendering the
  // nodes on the first click would replace the element mid-gesture and stop the
  // browser from recognising the second click as a double-click (connect).
  document.querySelectorAll('#conn-list .conn-item').forEach(el =>
    el.classList.toggle('active', Number(el.dataset.connId) === id)
  );
}

function selectConn(id) {
  selectedConnId = id; renderSidebar('');
  const conn = connections.find(c => c.id===id); if (!conn) return;
  const ex = tabs.find(t => t.connId===id && t.type==='terminal');
  if (ex) { setActiveTab(ex.id); return; }
  addTab(conn, 'terminal');
}
function addTab(conn, type) { const id=Date.now(); tabs.push({ id, connId:conn.id, type, label:conn.name+(type==='sftp'?' — SFTP':''), sftpPath:'/' }); setActiveTab(id); }
function setActiveTab(id) { activeTabId=id; renderTabs(); renderPane(); }
function closeTab(e, id) {
  e.stopPropagation();
  window.api.disconnect({ id:String(id) }).catch(()=>{});
  const entry = terminals[id];
  if (entry) {
    delete terminals[id];
    if (entry.resizeObserver) entry.resizeObserver.disconnect();
    releaseWebgl(entry);
    entry.term.dispose();
    entry.host.remove();
  }
  tabs = tabs.filter(t => t.id!==id);
  if (activeTabId===id) activeTabId = tabs.length ? tabs[tabs.length-1].id : null;
  renderTabs(); renderPane();
}
function newTabForSelected() { const conn = connections.find(c => c.id===selectedConnId); if (conn) addTab(conn,'terminal'); }
function switchTabType(type) {
  const tab = tabs.find(t => t.id===activeTabId); if (!tab||tab.type===type) return;
  tab.type=type; const conn=connections.find(c=>c.id===tab.connId);
  tab.label=(conn?.name||'?')+(type==='sftp'?' — SFTP':''); renderTabs(); renderPane();
}
function disconnectTab() { const tab=tabs.find(t=>t.id===activeTabId); if (tab) closeTab({stopPropagation:()=>{}},tab.id); }

// ── Connection Modal ──────────────────────────────────────────────────────────
function openModal(editId=null, prefillGroup=null, prefillSub=null) {
  const c = (editId ? connections.find(c=>c.id===editId) : null) ?? {};
  const allGroups = [...new Set(connections.map(c=>c.group||'Default'))];
  if (!allGroups.length) allGroups.push('Default');
  const curGroup = c.group || prefillGroup || allGroups[0];
  const allSubs = [...new Set(connections.filter(c=>(c.group||'Default')===curGroup && c.subgroup).map(c=>c.subgroup))];
  const curSub = c.subgroup || prefillSub || '';

  document.getElementById('modal-container').innerHTML = `
    <div class="modal-overlay">
      <div class="modal">
        <h2>${editId?'Edit':'New'} Connection <span class="icon-btn" data-action="close-modal" style="font-size:18px">✕</span></h2>
        <div class="form-group"><label>Name</label><input id="m-name" value="${escHtml(c.name||'')}" placeholder="My Server" /></div>
        <div class="form-row">
          <div class="form-group"><label>Host / IP</label><input id="m-host" value="${escHtml(c.host||'')}" placeholder="192.168.1.1" /></div>
          <div class="form-group" style="max-width:80px"><label>Port</label><input id="m-port" value="${c.port||22}" type="number" min="1" max="65535" /></div>
        </div>
        <div class="form-group"><label>Username</label><input id="m-user" value="${escHtml(c.username||'')}" placeholder="root" /></div>
        <div class="form-group">
          <label>Auth Type</label>
          <select id="m-auth" data-change="auth">
            <option value="password" ${(c.authType||'password')==='password'?'selected':''}>Password</option>
            <option value="key" ${c.authType==='key'?'selected':''}>SSH Key (file path)</option>
          </select>
        </div>
        <div class="form-group" id="m-pass-group" style="${c.authType==='key'?'display:none':''}">
          <label>Password</label><input id="m-pass" type="password" value="${escHtml(c.password||'')}" placeholder="••••••••" />
        </div>
        <div class="form-group" id="m-key-group" style="${c.authType==='key'?'':'display:none'}">
          <label>Private Key Path</label>
          <div class="key-input-row">
            <input id="m-key" value="${escHtml(c.privateKey||'')}" placeholder="C:\\Users\\you\\.ssh\\id_rsa" />
            <button class="btn" type="button" data-action="browse-key">Browse...</button>
          </div>
        </div>
        <div class="form-row">
          <div class="form-group">
            <label>Group</label>
            <select id="m-group-select" data-change="group">
              ${allGroups.map(g=>`<option value="${escHtml(g)}" ${g===curGroup?'selected':''}>${escHtml(g)}</option>`).join('')}
              <option value="__new__">＋ New group...</option>
            </select>
          </div>
          <div class="form-group">
            <label>Subgroup <span style="color:#484f58;font-weight:400">(optional)</span></label>
            <select id="m-sub-select" data-change="sub">
              <option value="" ${!curSub?'selected':''}>— None —</option>
              ${allSubs.map(s=>`<option value="${escHtml(s)}" ${s===curSub?'selected':''}>${escHtml(s)}</option>`).join('')}
              <option value="__new__">＋ New subgroup...</option>
            </select>
          </div>
        </div>
        <div class="form-group">
          <label>Agent access <span style="color:#484f58;font-weight:400">(AI agents over MCP, see 🤖)</span></label>
          <select id="m-agent">
            ${Object.entries(AGENT_ACCESS_LABELS).map(([k, label]) => `<option value="${k}" ${k===agentAccessOf(c)?'selected':''}>${escHtml(label)}</option>`).join('')}
          </select>
        </div>
        <div class="form-group" id="m-newgroup-wrap" style="display:none">
          <label>New group name</label><input id="m-group-new" placeholder="Production" />
        </div>
        <div class="form-group" id="m-newsub-wrap" style="${prefillSub&&!allSubs.includes(prefillSub)?'':'display:none'}">
          <label>New subgroup name</label><input id="m-sub-new" value="${escHtml(prefillSub||'')}" placeholder="Web" />
        </div>
        <div class="modal-actions">
          <button class="btn" data-action="close-modal">Cancel</button>
          ${editId?`<button class="btn danger" data-action="delete-conn" data-conn-id="${editId}">Delete</button>`:''}
          <button class="btn primary" data-action="save-conn" ${editId?`data-edit-id="${editId}"`:''}>${editId?'Save Changes':'Add Connection'}</button>
        </div>
      </div>
    </div>`;
}

function onGroupChange(val) {
  document.getElementById('m-newgroup-wrap').style.display = val==='__new__' ? '' : 'none';
  if (val !== '__new__') {
    const subs = [...new Set(connections.filter(c=>(c.group||'Default')===val&&c.subgroup).map(c=>c.subgroup))];
    document.getElementById('m-sub-select').innerHTML =
      `<option value="">— None —</option>` +
      subs.map(s=>`<option value="${escHtml(s)}">${escHtml(s)}</option>`).join('') +
      `<option value="__new__">＋ New subgroup...</option>`;
    document.getElementById('m-newsub-wrap').style.display = 'none';
  }
}

function onSubChange(val) {
  document.getElementById('m-newsub-wrap').style.display = val==='__new__' ? '' : 'none';
}

async function browseKeyFile() {
  const result = await window.api.browseFile({
    title: 'Select Private Key',
    filters: [
      { name: 'Private Key', extensions: ['pem', 'ppk', 'key', 'rsa'] },
      { name: 'All Files', extensions: ['*'] }
    ]
  });
  if (result) document.getElementById('m-key').value = result;
}

function toggleAuth(v) {
  document.getElementById('m-pass-group').style.display = v==='key' ? 'none' : '';
  document.getElementById('m-key-group').style.display  = v==='key' ? '' : 'none';
}

function closeModal() {
  document.getElementById('modal-container').innerHTML = '';
  // Closing the sudo question (Cancel, ✕ or a click outside) declines it.
  if (pendingSudo) { const { onCancel } = pendingSudo; pendingSudo = null; if (onCancel) onCancel(); }
}
// Overlay helpers (called via delegation): only close if both mousedown and click
// landed directly on the overlay element itself, preventing accidental close when
// mouseup lands on the overlay after clicking a button that disappeared.
function overlayDown(e) {
  const o = e.target;
  if (o && o.classList && o.classList.contains('modal-overlay')) o.dataset.down = '1';
}
function overlayClick(e) {
  const o = e.target;
  if (o && o.dataset && o.dataset.persistent) return false;   // lock screen — not dismissable by click-outside
  if (e.button === 0 && o && o.classList && o.classList.contains('modal-overlay') && o.dataset.down) {
    closeModal();
    return true;
  }
  return false;
}

async function saveConn(editId) {
  const name = document.getElementById('m-name').value.trim();
  const host = document.getElementById('m-host').value.trim();
  if (!name||!host) { alert('Name and Host are required'); return; }
  const gSel = document.getElementById('m-group-select').value;
  const group = gSel==='__new__' ? (document.getElementById('m-group-new').value.trim()||'Default') : gSel;
  const sSel = document.getElementById('m-sub-select').value;
  const subgroup = sSel==='__new__' ? (document.getElementById('m-sub-new').value.trim()||'') : sSel;
  const conn = {
    id: editId||Date.now(), name, host,
    port: parseInt(document.getElementById('m-port').value)||22,
    username: document.getElementById('m-user').value.trim(),
    authType: document.getElementById('m-auth').value,
    password: document.getElementById('m-pass').value,
    privateKey: document.getElementById('m-key').value.trim()||null,
    group, subgroup: subgroup||null,
    agentAccess: document.getElementById('m-agent').value,
    status: editId ? (connections.find(c=>c.id===editId)?.status||'offline') : 'offline',
  };
  if (editId) connections = connections.map(c=>c.id===editId?conn:c);
  else connections.push(conn);
  await window.api.saveConnections(connections);
  closeModal(); renderSidebar('');
}

async function deleteConn(id) {
  const conn = connections.find(c => c.id === id);
  showConfirmModal('Delete Connection', `Delete "${conn?.name || 'this connection'}"?`, async () => {
    connections = connections.filter(c => c.id !== id);
    await window.api.saveConnections(connections);
    closeModal();
    renderSidebar('');
  });
}

// ── Helpers ───────────────────────────────────────────────────────────────────
function formatSize(b) {
  if (b===0) return '0 B'; if (b<1024) return b+' B';
  if (b<1048576) return (b/1024).toFixed(1)+' KB';
  if (b<1073741824) return (b/1048576).toFixed(1)+' MB';
  return (b/1073741824).toFixed(1)+' GB';
}
function joinPath(base, name) { return (base.replace(/\/$/,'')+'/'+name).replace(/\/+/g,'/'); }
function parentPath(p) { const parts=p.replace(/\/$/,'').split('/'); parts.pop(); return parts.join('/')||'/'; }
function escHtml(str) {
  return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}
