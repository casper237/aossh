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
  initDialogs();
  applyTermSettings();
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

// ── Icons ───────────────────────────────────────────────────────────────────
// One set of line icons drawn on a 24×24 grid, inlined as SVG so they take the
// colour and size of the text around them.
const ICONS = {
  bolt:            '<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>',
  terminal:        '<path d="m5 7 5 5-5 5"/><path d="M12 18h7"/>',
  folder:          '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  'folder-plus':   '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M12 11v5"/><path d="M9.5 13.5h5"/>',
  file:            '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>',
  upload:          '<path d="M12 16V4"/><path d="m7 9 5-5 5 5"/><path d="M4 20h16"/>',
  download:        '<path d="M12 4v12"/><path d="m7 11 5 5 5-5"/><path d="M4 20h16"/>',
  refresh:         '<path d="M20 12a8 8 0 1 1-2.6-5.9"/><path d="M20 4v5h-5"/>',
  trash:           '<path d="M4 7h16"/><path d="M9 7V4h6v3"/><path d="m6 7 1 13h10l1-13"/><path d="M10 11v5"/><path d="M14 11v5"/>',
  edit:            '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13 7 4 4"/>',
  rename:          '<path d="M9 4h6"/><path d="M12 4v16"/><path d="M9 20h6"/>',
  power:           '<path d="M12 3v9"/><path d="M6.3 6.3a8 8 0 1 0 11.4 0"/>',
  sliders:         '<path d="M4 6h9"/><path d="M19 6h1"/><circle cx="16" cy="6" r="2.2"/><path d="M4 12h2"/><path d="M12 12h8"/><circle cx="9" cy="12" r="2.2"/><path d="M4 18h9"/><path d="M19 18h1"/><circle cx="16" cy="18" r="2.2"/>',
  bot:             '<rect x="5" y="8" width="14" height="11" rx="2.5"/><path d="M12 8V4.5"/><circle cx="12" cy="3.5" r="1"/><path d="M9.5 12.5v2"/><path d="M14.5 12.5v2"/><path d="M2.5 12.5v3"/><path d="M21.5 12.5v3"/>',
  plus:            '<path d="M12 5v14"/><path d="M5 12h14"/>',
  key:             '<circle cx="8" cy="15" r="4"/><path d="m11 12 9-9"/><path d="m16 7 3 3"/>',
  monitor:         '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8"/><path d="M12 16v4"/>',
  server:          '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01"/><path d="M7 16.5h.01"/>',
  lock:            '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  x:               '<path d="m6 6 12 12"/><path d="M18 6 6 18"/>',
  check:           '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  warn:            '<path d="M12 3.5 22 20H2z"/><path d="M12 10v4.5"/><path d="M12 17.2h.01"/>',
  'x-circle':      '<circle cx="12" cy="12" r="9"/><path d="m9 9 6 6"/><path d="m15 9-6 6"/>',
  'chevron-right': '<path d="m9 6 6 6-6 6"/>',
  'chevron-down':  '<path d="m6 9 6 6 6-6"/>',
  'chevron-up':    '<path d="m6 15 6-6 6 6"/>',
  search:          '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>',
  command:         '<path d="M9 9h6v6H9z"/><path d="M9 9V6.5A2.5 2.5 0 1 0 6.5 9H9"/><path d="M15 9V6.5A2.5 2.5 0 1 1 17.5 9H15"/><path d="M9 15v2.5A2.5 2.5 0 1 1 6.5 15H9"/><path d="M15 15v2.5a2.5 2.5 0 1 0 2.5-2.5H15"/>',
};
function icon(name, cls = '') {
  return `<svg class="icon${cls ? ' ' + cls : ''}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ''}</svg>`;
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
    // Ignore right/middle clicks - on some Electron/Windows builds contextmenu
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

  // Escape closes the open menu or window. Captured before the terminal sees the
  // key, and only swallowed when there was something to close.
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || !closeTopmost()) return;
    e.preventDefault(); e.stopPropagation();
  }, true);

  // App shortcuts, captured before the terminal sees the key.
  document.addEventListener('keydown', e => {
    if (!handleShortcut(e)) return;
    e.preventDefault(); e.stopPropagation();
  }, true);

  // Command palette: arrows move the selection, Enter runs it (Ctrl+Enter opens SFTP).
  document.addEventListener('keydown', e => {
    if (e.target?.dataset?.keydown !== 'palette') return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); movePalette(e.key === 'ArrowDown' ? 1 : -1); }
    else if (e.key === 'Enter') { e.preventDefault(); runPaletteItem(paletteIndex, e.ctrlKey); }
  }, true);

  // Tab stays inside an open window.
  document.addEventListener('keydown', e => {
    if (e.key !== 'Tab' || e.ctrlKey) return;
    const box = document.querySelector('#agent-confirm-container .modal') || document.querySelector('#modal-container .modal');
    if (!box) return;
    const items = [...box.querySelectorAll('button, input, select, textarea, [tabindex="0"]')].filter(el => !el.disabled && el.offsetParent !== null);
    if (!items.length) return;
    const first = items[0], last = items[items.length - 1];
    if (!box.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
    else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }, true);

  // Enter or Space on a focused list item does what a click (or double click) does.
  document.addEventListener('keydown', e => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const t = e.target;
    if (!t?.matches?.('[tabindex="0"][data-action]')) return;
    e.preventDefault();
    if (t.dataset.dblclick === 'select-conn') selectConn(Number(t.dataset.connId));
    else t.click();
  });

  document.addEventListener('keydown', e => {
    if (e.key !== 'Enter') return;
    // Enter in a field of the connection form saves it.
    const save = e.target?.tagName === 'INPUT' ? e.target.closest('.modal')?.querySelector('[data-action="save-conn"]') : null;
    if (save) { e.preventDefault(); save.click(); return; }
    const t = e.target;
    if (!t || !t.dataset) return;
    switch (t.dataset.keydown) {
      case 'input-modal':  confirmInputModal(); break;
      case 'sudo-password': confirmSudo(); break;
      case 'sftp-path':    navigateSftp(t.value); break;
      case 'term-search':  termSearchStep(!e.shiftKey); break;
      case 'vault-unlock': doVaultUnlock(); break;
      case 'vault-reset-confirm': doVaultReset(); break;
      case 'import-decrypt': doImportDecrypt(); break;
    }
  });

  document.addEventListener('input', e => {
    const t = e.target;
    if (!t || !t.dataset) return;
    switch (t.dataset.input) {
      case 'search':      renderSidebar(); break;
      case 'palette':     paletteIndex = 0; renderPaletteList(); break;
      case 'term-search': termSearchStep(true, true); break;
    }
  });

  document.addEventListener('change', e => {
    const t = e.target;
    if (!t || !t.dataset) return;
    switch (t.dataset.change) {
      case 'auth':  toggleAuth(t.value); break;
      case 'group': onGroupChange(t.value); break;
      case 'sub':   onSubChange(t.value); break;
      case 'agent-kind': localStorage.setItem('agentKind', t.value); renderAgentSettings(); break;
      case 'term-setting': saveTermSettingsFromForm(); break;
      case 'agent-access': { const h = document.getElementById('m-agent-hint'); if (h) h.textContent = (AGENT_ACCESS_LABELS[t.value] || '').split(': ')[1] || ''; break; }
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

// Returns true when the key was an app shortcut and has been handled.
//   Ctrl+Tab / Ctrl+Shift+Tab - next / previous tab      Ctrl+Shift+W - close the tab
//   Ctrl+Shift+N - new connection                         Ctrl+Shift+P - command palette
//   Ctrl+Shift+F - find in the terminal output (search connections when no terminal is shown)
//   Ctrl+= / Ctrl+- / Ctrl+0 - terminal font size
// Plain Ctrl+W, Ctrl+N and Ctrl+F are left alone: shells and editors use them.
function handleShortcut(e) {
  if (!e.ctrlKey || e.altKey || e.metaKey) return false;
  const modalOpen = !!document.querySelector('#modal-container .modal-overlay, #agent-confirm-container .agent-overlay');
  if (e.code === 'Tab') {
    if (modalOpen || tabs.length < 2) return tabs.length > 0;
    const i = tabs.findIndex(t => t.id === activeTabId);
    setActiveTab(tabs[(i + (e.shiftKey ? tabs.length - 1 : 1)) % tabs.length].id);
    return true;
  }
  if (e.shiftKey) {
    if (e.code === 'KeyP' && document.querySelector('#modal-container .palette')) { closeModal(); return true; }
    if (modalOpen) return false;
    switch (e.code) {
      case 'KeyW': if (activeTabId == null) return false; disconnectTab(); return true;
      case 'KeyN': openModal(); return true;
      case 'KeyP': openPalette(); return true;
      case 'KeyF': {
        if (activeTerminalEntry()) { openTermSearch(); return true; }
        const q = document.querySelector('.search'); if (q) { q.focus(); q.select(); } return true;
      }
    }
    return false;
  }
  switch (e.code) {
    case 'Equal': case 'NumpadAdd':      setTermFontSize(termFontSize() + 1); return true;
    case 'Minus': case 'NumpadSubtract': setTermFontSize(termFontSize() - 1); return true;
    case 'Digit0': case 'Numpad0':       setTermFontSize(TERM_FONT_DEFAULT); return true;
  }
  return false;
}

// Terminal font size: remembered, applied to every open terminal.
const TERM_FONT_DEFAULT = 13;
function termFontSize() {
  const n = parseInt(localStorage.getItem('termFontSize'), 10);
  return n >= 8 && n <= 32 ? n : TERM_FONT_DEFAULT;
}
function setTermFontSize(n) {
  n = Math.min(32, Math.max(8, n));
  localStorage.setItem('termFontSize', String(n));
  applyTermSettings();
  const field = document.getElementById('ts-size'); if (field) field.value = n;
  showToast(`Terminal font: ${n} px`);
}

// Terminal look: font, colours, scrollback and cursor. Remembered, applied to every
// open terminal at once.
const TERM_FONTS = {
  cascadia:  { label: 'Cascadia Code',  css: "'Cascadia Code','JetBrains Mono','Fira Code','Consolas',monospace" },
  consolas:  { label: 'Consolas',       css: "'Consolas','Courier New',monospace" },
  jetbrains: { label: 'JetBrains Mono', css: "'JetBrains Mono','Cascadia Code','Consolas',monospace" },
  fira:      { label: 'Fira Code',      css: "'Fira Code','Cascadia Code','Consolas',monospace" },
  lucida:    { label: 'Lucida Console', css: "'Lucida Console','Consolas',monospace" },
  courier:   { label: 'Courier New',    css: "'Courier New',monospace" },
};
const TERM_THEMES = {
  dark: { label: 'AOSSH Dark', colors: { background:'#0d1117', foreground:'#c9d1d9', cursor:'#58a6ff', selectionBackground:'rgba(88,166,255,0.3)' } },
  dracula: { label: 'Dracula', colors: { background:'#282a36', foreground:'#f8f8f2', cursor:'#f8f8f2', selectionBackground:'rgba(189,147,249,0.35)',
    black:'#21222c', red:'#ff5555', green:'#50fa7b', yellow:'#f1fa8c', blue:'#bd93f9', magenta:'#ff79c6', cyan:'#8be9fd', white:'#f8f8f2',
    brightBlack:'#6272a4', brightRed:'#ff6e6e', brightGreen:'#69ff94', brightYellow:'#ffffa5', brightBlue:'#d6acff', brightMagenta:'#ff92df', brightCyan:'#a4ffff', brightWhite:'#ffffff' } },
  solarized: { label: 'Solarized Dark', colors: { background:'#002b36', foreground:'#93a1a1', cursor:'#93a1a1', selectionBackground:'rgba(147,161,161,0.3)',
    black:'#073642', red:'#dc322f', green:'#859900', yellow:'#b58900', blue:'#268bd2', magenta:'#d33682', cyan:'#2aa198', white:'#eee8d5',
    brightBlack:'#586e75', brightRed:'#cb4b16', brightGreen:'#859900', brightYellow:'#b58900', brightBlue:'#268bd2', brightMagenta:'#6c71c4', brightCyan:'#2aa198', brightWhite:'#fdf6e3' } },
  light: { label: 'Light', colors: { background:'#ffffff', foreground:'#24292f', cursor:'#0969da', selectionBackground:'rgba(9,105,218,0.25)',
    black:'#24292f', red:'#cf222e', green:'#116329', yellow:'#7d4e00', blue:'#0969da', magenta:'#8250df', cyan:'#1b7c83', white:'#6e7781',
    brightBlack:'#57606a', brightRed:'#a40e26', brightGreen:'#1a7f37', brightYellow:'#633c01', brightBlue:'#218bff', brightMagenta:'#a475f9', brightCyan:'#3192aa', brightWhite:'#8c959f' } },
};
const TERM_SCROLLBACK = [1000, 5000, 10000, 50000];
function termSettings() {
  let s = {};
  try { s = JSON.parse(localStorage.getItem('termSettings') || '{}') || {}; } catch (e) {}
  return {
    font: TERM_FONTS[s.font] ? s.font : 'cascadia',
    theme: TERM_THEMES[s.theme] ? s.theme : 'dark',
    scrollback: TERM_SCROLLBACK.includes(s.scrollback) ? s.scrollback : 5000,
    cursorBlink: s.cursorBlink !== false,
  };
}
function termOptions() {
  const s = termSettings();
  const light = s.theme === 'light';
  return {
    fontSize: termFontSize(), fontFamily: TERM_FONTS[s.font].css, scrollback: s.scrollback, cursorBlink: s.cursorBlink,
    theme: { ...TERM_THEMES[s.theme].colors,
      scrollbarSliderBackground: light ? 'rgba(0,0,0,.2)' : '#30363d',
      scrollbarSliderHoverBackground: light ? 'rgba(0,0,0,.35)' : '#484f58',
      scrollbarSliderActiveBackground: light ? 'rgba(0,0,0,.35)' : '#484f58' },
  };
}
function applyTermSettings() {
  const o = termOptions();
  document.documentElement.style.setProperty('--term-bg', o.theme.background);
  for (const tab of tabs) {
    const entry = terminals[tab.id];
    if (!entry) continue;
    Object.assign(entry.term.options, o);
    fitTerm(tab, entry);
  }
}
function openTermSettings() {
  const tm = document.getElementById('tools-menu'); if (tm) tm.style.display = 'none';
  const s = termSettings();
  const opts = (map, cur) => Object.entries(map).map(([k, v]) => `<option value="${k}" ${k === cur ? 'selected' : ''}>${escHtml(v.label)}</option>`).join('');
  document.getElementById('modal-container').innerHTML = `
    <div class="modal-overlay">
      <div class="modal modal-wide" id="term-settings">
        <h2>Terminal <button type="button" class="icon-btn modal-x" data-action="close-modal" aria-label="Close" title="Close (Esc)">${icon('x')}</button></h2>
        <div class="form-row">
          <div class="form-group"><label for="ts-font">Font</label><select id="ts-font" data-change="term-setting">${opts(TERM_FONTS, s.font)}</select></div>
          <div class="form-group form-narrow"><label for="ts-size">Size, px</label><input id="ts-size" type="number" min="8" max="32" value="${termFontSize()}" data-change="term-setting" /></div>
        </div>
        <div class="form-group"><label for="ts-theme">Colours</label><select id="ts-theme" data-change="term-setting">${opts(TERM_THEMES, s.theme)}</select></div>
        <div class="form-group"><label for="ts-scrollback">Scrollback, lines kept</label><select id="ts-scrollback" data-change="term-setting">
          ${TERM_SCROLLBACK.map(n => `<option value="${n}" ${n === s.scrollback ? 'selected' : ''}>${n.toLocaleString('en-US')}</option>`).join('')}</select></div>
        <label class="modal-check"><input type="checkbox" id="ts-blink" data-change="term-setting" ${s.cursorBlink ? 'checked' : ''} /> Blinking cursor</label>
        <p class="modal-note" style="margin-top:14px">Changes apply at once to every open terminal. A font that is not installed falls back to the next one available. Ctrl+= and Ctrl+- also change the size.</p>
        <div class="modal-actions">
          <button class="btn" data-action="term-settings-reset">Reset to defaults</button>
          <button class="btn primary" data-action="close-modal">Done</button>
        </div>
      </div>
    </div>`;
}
function saveTermSettingsFromForm() {
  const v = id => document.getElementById(id);
  if (!v('ts-font')) return;
  localStorage.setItem('termSettings', JSON.stringify({
    font: v('ts-font').value, theme: v('ts-theme').value,
    scrollback: Number(v('ts-scrollback').value), cursorBlink: v('ts-blink').checked,
  }));
  const size = Math.min(32, Math.max(8, parseInt(v('ts-size').value, 10) || TERM_FONT_DEFAULT));
  v('ts-size').value = size;
  localStorage.setItem('termFontSize', String(size));
  applyTermSettings();
}
function resetTermSettings() {
  localStorage.removeItem('termSettings');
  localStorage.removeItem('termFontSize');
  applyTermSettings();
  openTermSettings();
}

// ── Find in the terminal output ─────────────────────────────────────────────────
const TERM_SEARCH_OPTS = { decorations: {
  matchBackground: '#5c4a12', matchOverviewRuler: '#d29922',
  activeMatchBackground: '#1f6feb', activeMatchColorOverviewRuler: '#58a6ff' } };
function activeTerminalEntry() {
  const tab = tabs.find(t => t.id === activeTabId);
  const entry = tab && tab.type === 'terminal' ? terminals[tab.id] : null;
  return entry && entry.host.isConnected ? entry : null;
}
function openTermSearch() {
  const entry = activeTerminalEntry();
  const pane = document.getElementById('pane');
  if (!entry || !pane) return;
  if (!entry.search) { showToast('⚠️ Search is not available in this terminal'); return; }
  let bar = document.getElementById('term-search');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'term-search';
    bar.className = 'term-search';
    bar.innerHTML = `
      <input id="term-search-input" placeholder="Find in output" aria-label="Find in terminal output" data-input="term-search" data-keydown="term-search" spellcheck="false" />
      <span class="term-search-count" id="term-search-count"></span>
      <button type="button" class="icon-btn" data-action="term-search-prev" title="Previous (Shift+Enter)" aria-label="Previous match">${icon('chevron-up')}</button>
      <button type="button" class="icon-btn" data-action="term-search-next" title="Next (Enter)" aria-label="Next match">${icon('chevron-down')}</button>
      <button type="button" class="icon-btn" data-action="term-search-close" title="Close (Esc)" aria-label="Close search">${icon('x')}</button>`;
    pane.appendChild(bar);
  }
  const input = document.getElementById('term-search-input');
  const sel = entry.term.getSelection();
  if (sel && !sel.includes('\n')) input.value = sel;
  input.focus(); input.select();
  if (input.value) termSearchStep(true, true);
}
// forward: next match (false - previous); incremental: keep the current match while typing.
function termSearchStep(forward, incremental) {
  const entry = activeTerminalEntry();
  const input = document.getElementById('term-search-input');
  if (!entry || !entry.search || !input) return;
  const count = document.getElementById('term-search-count');
  if (!input.value) { entry.search.clearDecorations(); if (count) count.textContent = ''; return; }
  const opts = { ...TERM_SEARCH_OPTS, incremental: !!incremental };
  const found = forward ? entry.search.findNext(input.value, opts) : entry.search.findPrevious(input.value, opts);
  if (!found && count) count.textContent = 'No results';
}
function closeTermSearch() {
  const bar = document.getElementById('term-search');
  if (!bar) return false;
  bar.remove();
  const entry = activeTerminalEntry();
  if (entry && entry.search) entry.search.clearDecorations();
  focusActiveTerminal();
  return true;
}

// ── Command palette ─────────────────────────────────────────────────────────────
// Ctrl+Shift+P: type a few letters of a server name or an action, Enter runs it.
let paletteItems = [];
let paletteIndex = 0;
function paletteSource() {
  const items = [];
  for (const c of connections) {
    items.push({ kind: 'conn', icon: 'server', title: c.name, hint: `${c.username ? c.username + '@' : ''}${c.host}${c.group ? '  ·  ' + c.group + (c.subgroup ? ' / ' + c.subgroup : '') : ''}`,
      words: [c.name, c.host, c.username, c.group, c.subgroup].filter(Boolean).join(' '), connId: c.id });
  }
  for (const t of tabs) {
    if (t.id === activeTabId) continue;
    items.push({ kind: 'tab', icon: t.type === 'sftp' ? 'folder' : 'terminal', title: 'Switch to ' + t.label, hint: 'open tab', words: 'switch tab ' + t.label, run: () => setActiveTab(t.id) });
  }
  const act = (iconName, title, hint, run) => items.push({ kind: 'action', icon: iconName, title, hint, words: title, run });
  act('plus', 'New connection', 'Ctrl+Shift+N', () => openModal());
  if (activeTerminalEntry()) act('search', 'Find in terminal output', 'Ctrl+Shift+F', () => openTermSearch());
  if (activeTabId != null) act('power', 'Disconnect and close this tab', 'Ctrl+Shift+W', () => disconnectTab());
  act('terminal', 'Terminal settings: font, colours, scrollback', '', () => openTermSettings());
  act('bot', 'Agent access (MCP)', '', () => openAgentSettings());
  act('key', 'Master password', '', () => openVaultSettings());
  act('monitor', 'GPU acceleration', '', () => openRenderSettings());
  act('download', 'Export connections', '', () => showExportModal());
  return items;
}
function openPalette() {
  const tm = document.getElementById('tools-menu'); if (tm) tm.style.display = 'none';
  hideContextMenu();
  paletteIndex = 0;
  document.getElementById('modal-container').innerHTML = `
    <div class="modal-overlay palette-overlay">
      <div class="modal palette">
        <h2 class="sr-only">Command palette</h2>
        <div class="palette-field">${icon('search')}<input id="palette-input" placeholder="Server or action..." aria-label="Server or action" data-input="palette" data-keydown="palette" spellcheck="false" autocomplete="off" /></div>
        <div class="palette-list" id="palette-list" role="listbox"></div>
        <div class="palette-hint"><span><kbd>↑</kbd><kbd>↓</kbd> select</span><span><kbd>Enter</kbd> open</span><span><kbd>Ctrl</kbd>+<kbd>Enter</kbd> open SFTP</span><span><kbd>Esc</kbd> close</span></div>
      </div>
    </div>`;
  renderPaletteList();
}
function renderPaletteList() {
  const list = document.getElementById('palette-list');
  const input = document.getElementById('palette-input');
  if (!list || !input) return;
  const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
  paletteItems = paletteSource().filter(it => { const hay = it.words.toLowerCase(); return words.every(w => hay.includes(w)); }).slice(0, 60);
  paletteIndex = Math.min(paletteIndex, Math.max(0, paletteItems.length - 1));
  list.innerHTML = paletteItems.length ? paletteItems.map((it, i) => `
    <div class="palette-item ${i === paletteIndex ? 'active' : ''}" role="option" aria-selected="${i === paletteIndex}" data-action="palette-run" data-index="${i}">
      ${icon(it.icon)}<span class="palette-title">${escHtml(it.title)}</span><span class="palette-sub">${escHtml(it.hint || '')}</span>
    </div>`).join('') : `<div class="palette-empty">Nothing found</div>`;
}
function movePalette(step) {
  if (!paletteItems.length) return;
  paletteIndex = (paletteIndex + step + paletteItems.length) % paletteItems.length;
  renderPaletteList();
  document.querySelector('.palette-item.active')?.scrollIntoView({ block: 'nearest' });
}
function runPaletteItem(index, asSftp) {
  const it = paletteItems[index];
  if (!it) return;
  closeModal();
  if (it.kind !== 'conn') { it.run(); return; }
  if (!asSftp) { selectConn(it.connId); return; }
  const conn = connections.find(c => c.id === it.connId);
  const open = tabs.find(t => t.connId === it.connId && t.type === 'sftp');
  if (open) setActiveTab(open.id); else if (conn) addTab(conn, 'sftp');
}

// Every window gets the dialog role, takes the focus when it opens and hands it
// back to the terminal when it closes. An agent's approval request never takes the
// focus: a key meant for the terminal must not answer it.
function initDialogs() {
  const label = box => {
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    const h = box.querySelector('h2');
    if (h) { h.id = h.id || 'dialog-title-' + Date.now(); box.setAttribute('aria-labelledby', h.id); }
  };
  new MutationObserver(() => {
    const box = document.querySelector('#modal-container .modal');
    if (!box) { if (!document.getElementById('term-search')?.contains(document.activeElement)) focusActiveTerminal(); return; }
    if (box.getAttribute('role')) return;
    label(box);
    setTimeout(() => {
      if (!box.isConnected || box.contains(document.activeElement)) return;
      const target = box.querySelector('input:not([readonly]):not([type="checkbox"]), textarea, select')
        || box.querySelector('.modal-actions .btn.primary, .modal-actions .btn') || box.querySelector('button');
      if (target) target.focus();
    }, 60);
  }).observe(document.getElementById('modal-container'), { childList: true });
  new MutationObserver(() => {
    const box = document.querySelector('#agent-confirm-container .modal');
    if (box && !box.getAttribute('role')) label(box);
  }).observe(document.getElementById('agent-confirm-container'), { childList: true });
}
function focusActiveTerminal() {
  const tab = tabs.find(t => t.id === activeTabId);
  const entry = tab && tab.type === 'terminal' ? terminals[tab.id] : null;
  if (entry && entry.host.isConnected) entry.term.focus();
}

function handleClickAction(action, el, e) {
  switch (action) {
    // Titlebar / tools
    case 'open-agent-settings': openAgentSettings(); break;
    case 'open-palette':       openPalette(); break;
    case 'palette-run':        runPaletteItem(Number(el.dataset.index), e.ctrlKey); break;
    case 'open-term-settings': openTermSettings(); break;
    case 'term-settings-reset':resetTermSettings(); break;
    case 'term-search':        openTermSearch(); break;
    case 'term-search-next':   termSearchStep(true); break;
    case 'term-search-prev':   termSearchStep(false); break;
    case 'term-search-close':  closeTermSearch(); break;
    case 'sftp-sort':          setSftpSort(el.dataset.key); break;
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
    case 'close-tab':          e.stopPropagation(); askCloseTab(Number(el.dataset.tabId)); break;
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
      <div class="titlebar-logo"><div class="dot">${icon('bolt')}</div><span>AOSSH</span></div>
      <div class="tabs" id="tabs-container"></div>
      <div class="drag-zone"></div>
      <div class="titlebar-tools">
        <button class="tools-btn" id="palette-btn" data-action="open-palette" title="Find a server or an action (Ctrl+Shift+P)" aria-label="Command palette">${icon('search')}</button>
        <button class="tools-btn" id="agent-btn" data-action="open-agent-settings" title="Agent access (MCP)" aria-label="Agent access (MCP)">${icon('bot')}</button>
        <button class="tools-btn" id="tools-menu-btn" data-action="toggle-tools-menu" title="Tools" aria-label="Tools">${icon('sliders')}</button>
        <div class="tools-menu" id="tools-menu" style="display:none">
          <div class="ctx-section">Connections</div>
          <div class="ctx-item" data-action="export-connections">Export...</div>
          <div class="ctx-divider"></div>
          <div class="ctx-section">Import</div>
          <div class="ctx-item" data-action="import-merge">AOSSH: merge</div>
          <div class="ctx-item" data-action="import-replace">AOSSH: replace all</div>
          <div class="ctx-divider"></div>
          <div class="ctx-section">Security</div>
          <div class="ctx-item" data-action="open-vault-settings">${icon('key')} Master password...</div>
          <div class="ctx-item" data-action="open-agent-settings">${icon('bot')} Agent access (MCP)...</div>
          <div class="ctx-divider"></div>
          <div class="ctx-section">Display</div>
          <div class="ctx-item" data-action="open-term-settings">${icon('terminal')} Terminal...</div>
          <div class="ctx-item" data-action="open-render-settings">${icon('monitor')} GPU acceleration...</div>
        </div>
      </div>
      <div class="win-controls">
        <button class="win-btn win-minimize" data-action="win-minimize" title="Minimize" aria-label="Minimize"></button>
        <button class="win-btn win-maximize" data-action="win-maximize" title="Maximize" aria-label="Maximize"></button>
        <button class="win-btn win-close" data-action="win-close" title="Close" aria-label="Close"></button>
      </div>
    </div>`;

  document.getElementById('root').innerHTML = `
    <div class="sidebar">
      <div class="sidebar-top">
        <input class="search" placeholder="Search connections..." data-input="search" aria-label="Search connections" title="Search connections" />
        <button class="btn primary" data-action="open-modal-new" title="New connection (Ctrl+Shift+N)">${icon('plus')} New Connection</button>
      </div>
      <div class="conn-list" id="conn-list"></div>
      <div class="sidebar-footer" id="sidebar-footer"></div>
    </div>
    <div class="content">
      <div class="toolbar" id="toolbar"></div>
      <div class="pane" id="pane"></div>
    </div>`;

  renderSidebar();
  renderTabs();
  renderPane();
  syncAgentButton();
}

// ── Agent access (MCP) ──────────────────────────────────────────────────────────
// The main process runs a local MCP server for AI agents (see main.js). Here: the
// settings window, the per-connection access level and the approval pop-up.
const AGENT_ACCESS_LABELS = {
  off:      'Off: hidden from agents',
  readonly: 'Read-only: list folders and read files',
  ask:      'Ask me: commands and file writes need my approval',
  full:     'Full: commands (also as root) and file writes without asking',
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
  btn.title = agentState?.running ? 'Agent access (MCP): on' : 'Agent access (MCP)';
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
        <h2>Agent access (MCP) <button type="button" class="icon-btn modal-x" data-action="close-modal" aria-label="Close" title="Close (Esc)">${icon('x')}</button></h2>
        <p class="modal-note">
          Lets an AI agent on this computer (Claude Code or any other MCP client) run commands and work
          with files on your servers through AOSSH. The agent never sees passwords or keys and only reaches
          the connections you open to it.
        </p>
        <label class="modal-check">
          <input type="checkbox" id="agent-enabled" data-action="toggle-agent" ${st.enabled ? 'checked' : ''} />
          Allow agents to connect
        </label>
        ${st.error ? `<div class="modal-warn">${icon('warn')} ${escHtml(st.error)}</div>` : ''}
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
            Agents can connect only while AOSSH is running, so keep it open (and unlocked, if you use a master password).
            Anyone who has the token can use the opened connections. Replace it if it leaks.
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
        <h2><span>${icon('bot')} Agent request: ${escHtml(req.title)}</span></h2>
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
        <h2>Update Available <button type="button" class="icon-btn modal-x" data-action="close-modal" aria-label="Close" title="Close (Esc)">${icon('x')}</button></h2>
        <p style="color:var(--muted);font-size:13px;margin:0 0 8px">A new version of AOSSH is available.</p>
        <p style="font-size:13px;margin:0 0 20px">
          Current: <span style="color:var(--muted)">v${escHtml(current)}</span>
          &nbsp;→&nbsp;
          Latest: <span style="color:var(--ok);font-weight:600">v${escHtml(latest)}</span>
        </p>
        <div class="modal-actions">
          <button class="btn" data-action="close-modal">Later</button>
          <button class="btn primary" data-action="open-update-page">${icon('download')} Download</button>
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
      <div class="titlebar-logo"><div class="dot">${icon('bolt')}</div><span>AOSSH</span></div>
      <div class="drag-zone" style="flex:1"></div>
      <div class="win-controls">
        <button class="win-btn win-minimize" data-action="win-minimize" title="Minimize" aria-label="Minimize"></button>
        <button class="win-btn win-maximize" data-action="win-maximize" title="Maximize" aria-label="Maximize"></button>
        <button class="win-btn win-close" data-action="win-close" title="Close" aria-label="Close"></button>
      </div>
    </div>`;
}

function showUnlockModal(err) {
  document.getElementById('modal-container').innerHTML = `
    <div class="modal-overlay" data-persistent="1" style="top:40px">
      <div class="modal" style="width:360px">
        <h2><span>${icon('lock')} Unlock AOSSH</span> <button type="button" class="icon-btn modal-x" data-action="win-close" title="Quit AOSSH" aria-label="Quit AOSSH">${icon('x')}</button></h2>
        <p style="color:var(--muted);font-size:13px;margin:0 0 12px">Enter your master password to decrypt saved passwords.</p>
        ${err ? `<p style="color:var(--danger);font-size:12px;margin:0 0 12px">${escHtml(err)}</p>` : ''}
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
        <h2><span>${icon('warn')} Reset master password</span> <button type="button" class="icon-btn modal-x" data-action="vault-reset-cancel" title="Back" aria-label="Back">${icon('x')}</button></h2>
        <p style="color:var(--muted);font-size:13px;margin:0 0 8px">This permanently deletes <b style="color:var(--danger)">${n} saved password${n === 1 ? '' : 's'}</b>. Your connections stay, but you'll have to re-enter each password. This cannot be undone.</p>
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
          <h2>Enable master password <button type="button" class="icon-btn modal-x" data-action="close-modal" aria-label="Close" title="Close (Esc)">${icon('x')}</button></h2>
          <p style="color:var(--muted);font-size:13px;margin:0 0 14px">Encrypts saved passwords with a password only you know. You'll enter it each time AOSSH starts. If you forget it, saved passwords cannot be recovered.</p>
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
          <h2>Master password <button type="button" class="icon-btn modal-x" data-action="close-modal" aria-label="Close" title="Close (Esc)">${icon('x')}</button></h2>
          <p style="color:var(--ok);font-size:13px;margin:0 0 14px">${icon('check')} Enabled: required at startup.</p>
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
const GPU_FALLBACK_MSG = '⚠️ GPU crashed: software rendering enabled (Tools → GPU acceleration)';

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
        <h2>GPU acceleration <button type="button" class="icon-btn modal-x" data-action="close-modal" aria-label="Close" title="Close (Esc)">${icon('x')}</button></h2>
        <p class="modal-note">
          With GPU acceleration on (recommended), the terminal uses the WebGL renderer for crisp,
          artifact-free text, with no overlapping or ghosting in rich TUIs. Turn it off only if AOSSH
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
        <h2>Export connections <button type="button" class="icon-btn modal-x" data-action="close-modal" aria-label="Close" title="Close (Esc)">${icon('x')}</button></h2>
        <p style="color:var(--muted);font-size:13px;margin:0 0 12px">Encrypt the export with a passphrase so it's safe to move between machines. A plaintext file is readable by anyone who opens it.</p>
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
    // merge - skip duplicates by id
    const existingIds = new Set(connections.map(c => c.id));
    const newConns = data
      .filter(c => !existingIds.has(c.id))
      .map(c => ({ ...c, status: 'offline', agentAccess: 'off' }));
    connections = [...connections, ...newConns];
    showToast(`✅ Imported ${newConns.length} connection(s)`);
  }
  window.api.saveConnections(connections);
  renderSidebar();
  if (mode === 'replace') showToast(`✅ Replaced with ${connections.length} connection(s)`);
}

function showImportPassphraseModal(err) {
  document.getElementById('modal-container').innerHTML = `
    <div class="modal-overlay">
      <div class="modal" style="width:360px">
        <h2>Encrypted import <button type="button" class="icon-btn modal-x" data-action="close-modal" aria-label="Close" title="Close (Esc)">${icon('x')}</button></h2>
        <p style="color:var(--muted);font-size:13px;margin:0 0 12px">This file is encrypted. Enter its passphrase.</p>
        ${err ? `<p style="color:var(--danger);font-size:12px;margin:0 0 12px">${escHtml(err)}</p>` : ''}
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


// Toasts stack above each other. An error or warning stays longer; a click removes any.
function showToast(msg) {
  let stack = document.getElementById('toast-stack');
  if (!stack) { stack = document.createElement('div'); stack.id = 'toast-stack'; document.body.appendChild(stack); }
  // A message may start with a mark (✅ ❌ ⚠️ ⬆ ⬇); it is drawn as an icon.
  const m = /^(✅|❌|⚠️?|⬆️?|⬇️?)\s*/u.exec(String(msg));
  const kind = !m ? null : m[1] === '✅' ? 'ok' : m[1] === '❌' ? 'err' : m[1].startsWith('⚠') ? 'warn' : m[1].startsWith('⬆') ? 'up' : 'down';
  const problem = kind === 'err' || kind === 'warn';
  const t = document.createElement('div');
  t.className = 'toast' + (problem ? ' toast-problem' : '') + (kind ? ' toast-' + kind : '');
  if (kind) t.innerHTML = icon({ ok: 'check', err: 'x-circle', warn: 'warn', up: 'upload', down: 'download' }[kind]);
  const text = document.createElement('span');
  text.textContent = m ? String(msg).slice(m[0].length) : msg;
  t.appendChild(text);
  stack.appendChild(t);
  const hide = () => { t.classList.remove('toast-show'); setTimeout(() => t.remove(), 300); };
  t.addEventListener('click', hide);
  setTimeout(() => t.classList.add('toast-show'), 10);
  setTimeout(hide, problem ? 8000 : 3000);
}

// ── Sidebar ───────────────────────────────────────────────────────────────────
function toggleGroup(key) {
  collapsedGroups[key] = !collapsedGroups[key];
  localStorage.setItem('collapsedGroups', JSON.stringify(collapsedGroups));
  renderSidebar();
}

// The list always follows what is typed in the search box, whoever asks for a redraw.
function renderSidebar() {
  const list = document.getElementById('conn-list');
  if (!list) return;
  const q = document.querySelector('.search')?.value || '';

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
    html += `<div class="group-header" tabindex="0" role="button" aria-expanded="${!gCol}" data-action="toggle-group" data-group-key="${escHtml(g)}" data-context="group-ctx" data-group="${escHtml(g)}">
      <span class="group-arrow">${icon(gCol ? 'chevron-right' : 'chevron-down')}</span>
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
        html += `<div class="subgroup-header" tabindex="0" role="button" aria-expanded="${!sCol}" data-action="toggle-group" data-group-key="${escHtml(sk)}" data-context="subgroup-ctx" data-group="${escHtml(g)}" data-subgroup="${escHtml(s)}">
          <span class="subgroup-arrow">${icon(sCol ? 'chevron-right' : 'chevron-down')}</span>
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

const STATUS_WORDS = { online: 'connected', connecting: 'connecting', offline: 'not connected' };
const AGENT_BADGES = { readonly: 'AI read', ask: 'AI ask', full: 'AI full' };
function connItem(c, indented) {
  const status = STATUS_WORDS[c.status] ? c.status : 'offline';
  const access = agentAccessOf(c);
  return `<div class="conn-item ${selectedConnId===c.id?'active':''} ${indented?'indented':''}"
    tabindex="0" role="button" aria-label="${escHtml(c.name)}, ${STATUS_WORDS[status]}"
    data-action="highlight-conn" data-conn-id="${c.id}"
    data-dblclick="select-conn"
    data-context="conn-ctx">
    <div class="conn-name">
      <div class="status-dot ${status}" title="${STATUS_WORDS[status]}"></div>
      <span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${escHtml(c.name)}">${escHtml(c.name)}</span>
      ${access !== 'off' ? `<span class="conn-agent agent-${access}" title="Open to AI agents: ${escHtml(AGENT_ACCESS_LABELS[access])}">${AGENT_BADGES[access]}</span>` : ''}
    </div>
    <div class="conn-host${indented?' indented':''}">${escHtml(c.username)}@${escHtml(c.host)}:${c.port||22}</div>
  </div>`;
}

// ── Context Menu ──────────────────────────────────────────────────────────────
function showCtxMenu(e, group, subgroup) {
  e.preventDefault(); e.stopPropagation();
  const menu = document.getElementById('ctx-menu');
  menu.innerHTML = subgroup !== null ? `
    <div class="ctx-item" data-action="ctx-rename-group" data-group="${escHtml(group)}" data-subgroup="${escHtml(subgroup)}">${icon('edit')} Rename</div>
    <div class="ctx-item ctx-danger" data-action="ctx-delete-group" data-group="${escHtml(group)}" data-subgroup="${escHtml(subgroup)}">${icon('trash')} Delete</div>
  ` : `
    <div class="ctx-item" data-action="ctx-add-subgroup" data-group="${escHtml(group)}">${icon('plus')} Add subgroup</div>
    <div class="ctx-divider"></div>
    <div class="ctx-item" data-action="ctx-rename-group" data-group="${escHtml(group)}">${icon('edit')} Rename</div>
    <div class="ctx-item ctx-danger" data-action="ctx-delete-group" data-group="${escHtml(group)}">${icon('trash')} Delete</div>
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
    <div class="ctx-item ctx-connect" data-action="ctx-connect" data-conn-id="${connId}">${icon('bolt')} Connect</div>
    <div class="ctx-divider"></div>
    <div class="ctx-item" data-action="ctx-edit" data-conn-id="${connId}">${icon('edit')} Edit</div>
    <div class="ctx-item ctx-has-sub" data-hover="move-submenu" data-conn-id="${connId}">
      ${icon('folder')} Move to...
      ${icon('chevron-right', 'ctx-arrow')}
    </div>
    <div class="ctx-divider"></div>
    <div class="ctx-item ctx-danger" data-action="ctx-delete-conn" data-conn-id="${connId}">${icon('trash')} Delete</div>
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
      ${icon('folder')} ${escHtml(g)}${hasSubs ? icon('chevron-right', 'ctx-arrow') : ''}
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
    ${icon('folder')} ${escHtml(group)} <span style="color:var(--faint);font-size:11px">(root)</span>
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
  renderSidebar();
}

function addSubgroup(group) {
  hideContextMenu();
  showInputModal(`Add subgroup to "${group}"`, 'Subgroup name', '', async name => {
    if (!name.trim()) return;
    // Check if subgroup already exists
    const exists = connections.some(c => (c.group||'Default') === group && (c.subgroup||'') === name.trim());
    if (exists) return;
    // Add a placeholder connection that marks the subgroup exists
    // It won't show as a real connection - we filter __placeholder__ in render
    connections.push({
      id: Date.now(),
      __placeholder__: true,
      name: `__subgroup__`,
      group,
      subgroup: name.trim(),
      host: '', port: 22, username: '', status: 'offline',
    });
    await window.api.saveConnections(connections);
    renderSidebar();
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
    renderSidebar();
  });
}

function showConfirmModal(title, message, onConfirm, action = 'Delete') {
  const mc = document.getElementById('modal-container');
  mc.innerHTML = `
    <div class="modal-overlay">
      <div class="modal" style="width:320px">
        <h2>${escHtml(title)} <button type="button" class="icon-btn modal-x" data-action="close-modal" aria-label="Close" title="Close (Esc)">${icon('x')}</button></h2>
        <p style="color:var(--muted);font-size:13px;margin-bottom:20px">${escHtml(message)}</p>
        <div class="modal-actions">
          <button class="btn" data-action="close-modal">Cancel</button>
          <button class="btn danger" data-action="confirm-modal">${escHtml(action)}</button>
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
        <h2>${escHtml(title)} <button type="button" class="icon-btn modal-x" data-action="close-modal" aria-label="Close" title="Close (Esc)">${icon('x')}</button></h2>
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
    renderSidebar();
  });
}

// ── Tabs ──────────────────────────────────────────────────────────────────────
function renderTabs() {
  const el = document.getElementById('tabs-container');
  if (!el) return;
  el.innerHTML = tabs.map(t => `
    <div class="tab ${t.id===activeTabId?'active':''}" data-action="set-active-tab" data-tab-id="${t.id}" title="${escHtml(t.label)}">
      ${icon(t.type==='sftp'?'folder':'terminal')}
      <span style="overflow:hidden;text-overflow:ellipsis">${escHtml(t.label)}</span>
      <span class="tab-close" data-action="close-tab" data-tab-id="${t.id}" title="Close tab (Ctrl+Shift+W)">${icon('x')}</span>
    </div>`).join('');
}

function renderToolbar() {
  const el = document.getElementById('toolbar');
  if (!el) return;
  const tab = tabs.find(t => t.id === activeTabId);
  if (!tab) { el.innerHTML = ''; return; }
  el.innerHTML = `
    <button class="toolbar-btn ${tab.type==='terminal'?'active':''}" data-action="switch-tab-type" data-tab-type="terminal">${icon('terminal')} SSH Terminal</button>
    <button class="toolbar-btn ${tab.type==='sftp'?'active':''}" data-action="switch-tab-type" data-tab-type="sftp">${icon('folder')} SFTP</button>
    <div style="flex:1"></div>
    ${tab.type==='terminal'?`<button class="toolbar-btn" data-action="term-search" title="Find in the terminal output (Ctrl+Shift+F)">${icon('search')} Find</button>`:''}
    ${tab.type==='sftp'?`
      <button class="toolbar-btn" data-action="sftp-upload">${icon('upload')} Upload</button>
      <button class="toolbar-btn" data-action="sftp-mkdir">${icon('folder-plus')} New Folder</button>
      <button class="toolbar-btn" data-action="sftp-refresh">${icon('refresh')} Refresh</button>`:''}
    <button class="toolbar-btn" data-action="disconnect-tab" style="color:var(--danger)" title="Disconnect and close the tab (Ctrl+Shift+W)">${icon('power')} Disconnect</button>`;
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
          <div class="welcome-dot">${icon('bolt')}</div>
          <div class="welcome-title">AOSSH</div>
          <div class="welcome-sub">SSH & SFTP Client</div>
          <div class="welcome-version" id="welcome-version">v...</div>
        </div>
        <div class="welcome-actions">
          <button class="btn primary" data-action="open-modal-new">${icon('plus')} New connection</button>
          <button class="btn" data-action="open-palette">${icon('search')} Quick connect <kbd>Ctrl+Shift+P</kbd></button>
        </div>
        <div class="welcome-manual">
          <div class="manual-section">
            <div class="manual-title">${icon('server')} Connections</div>
            <div class="manual-item"><span class="manual-key">Single click</span> select connection</div>
            <div class="manual-item"><span class="manual-key">Double click</span> connect</div>
            <div class="manual-item"><span class="manual-key">Right click</span> Connect / Edit / Move / Delete</div>
          </div>
          <div class="manual-section">
            <div class="manual-title">${icon('folder')} Groups</div>
            <div class="manual-item"><span class="manual-key">Click on group</span> collapse / expand</div>
            <div class="manual-item"><span class="manual-key">Right click on group</span> add subgroup / rename / delete</div>
          </div>
          <div class="manual-section">
            <div class="manual-title">${icon('terminal')} Sessions</div>
            <div class="manual-item"><span class="manual-key">SSH Terminal</span> interactive shell</div>
            <div class="manual-item"><span class="manual-key">SFTP</span> file manager, upload & download</div>
            <div class="manual-item"><span class="manual-key">Multiple tabs</span> connect to several servers at once</div>
          </div>
          <div class="manual-section">
            <div class="manual-title">${icon('folder')} SFTP</div>
            <div class="manual-item"><span class="manual-key">Drag & drop</span> upload files into the file list</div>
            <div class="manual-item"><span class="manual-key">Right click file/folder</span> download, edit, rename, delete</div>
            <div class="manual-item"><span class="manual-key">${icon('x')} in status bar</span> cancel active upload</div>
          </div>
          <div class="manual-section">
            <div class="manual-title">${icon('command')} Keyboard</div>
            <div class="manual-item"><span class="manual-key">Ctrl+Shift+P</span> find a server or an action</div>
            <div class="manual-item"><span class="manual-key">Ctrl+Shift+F</span> find in the terminal output</div>
            <div class="manual-item"><span class="manual-key">Ctrl+Tab</span> next tab</div>
            <div class="manual-item"><span class="manual-key">Ctrl+Shift+W</span> close the tab</div>
            <div class="manual-item"><span class="manual-key">Ctrl+= / Ctrl+-</span> terminal font size</div>
          </div>
          <div class="manual-section">
            <div class="manual-title">${icon('bot')} AI agents</div>
            <div class="manual-item"><span class="manual-key">${icon('bot')} button</span> let Claude Code and other MCP agents use your servers</div>
            <div class="manual-item"><span class="manual-key">Edit → Agent access</span> off, read-only, ask or full, per connection</div>
            <div class="manual-item"><span class="manual-key">Passwords</span> never shown to the agent</div>
          </div>
          <div class="manual-section">
            <div class="manual-title">${icon('lock')} Security</div>
            <div class="manual-item"><span class="manual-key">Host key</span> verified on connect; warns if a known server's key changes</div>
            <div class="manual-item"><span class="manual-key">Passwords</span> encrypted on disk, never stored in plaintext</div>
            <div class="manual-item"><span class="manual-key">${icon('sliders')} → Master password</span> encrypt with a passphrase, asked at startup</div>
            <div class="manual-item"><span class="manual-key">Export</span> optionally passphrase-encrypted for safe transfer</div>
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
    if (entry && pane.contains(entry.host)) return;   // already on screen - nothing to rebuild
    pane.innerHTML = `<div id="terminal-container"></div><div class="terminal-footer"></div>`;
    if (!entry) initTerminal(tab);
    showTerminal(tab);
  } else {
    pane.innerHTML = `
      <div class="sftp-path">
        ${icon('folder')}
        <input id="sftp-path-input" value="${escHtml(tab.sftpPath||'/')}" data-keydown="sftp-path" />
        <button class="icon-btn" data-action="sftp-refresh" title="Refresh" aria-label="Refresh">${icon('refresh')}</button>
      </div>
      <div class="file-header" id="file-header">${sftpHeaderHtml()}</div>
      <div class="file-list" id="file-list">
        <div style="padding:20px;color:var(--faint);text-align:center">Loading...</div>
      </div>
      <div class="sftp-status">
        <div id="sftp-status-default"><span id="sftp-count">-</span><span>Drop files here to upload</span></div>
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
  conn.status = 'connecting'; renderSidebar();
  window.api.removeListeners(id);
  // Listen before connecting: the server's first output (banner, prompt) can reach
  // this window before the connect call itself reports success.
  window.api.onData(id, d => term.write(d));
  return window.api.connect({ id, host:conn.host, port:conn.port||22, username:conn.username, password:conn.password, privateKey:conn.privateKey||null })
    .then(() => {
      conn.status = 'online'; renderSidebar();
      const entry = terminals[tab.id];
      if (entry) { entry.reconnectCancel = null; entry.manualReconnect = null; }
      // A new shell starts at the default PTY size; give it the real one.
      window.api.resize({ id, cols: term.cols, rows: term.rows });
      window.api.onClosed(id, info => {
        conn.status = 'offline'; renderSidebar();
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
      conn.status = 'offline'; renderSidebar();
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
      conn.status = 'offline'; renderSidebar();
    }
  }
  if (stopped()) return;
  entry.reconnectCancel = null;
  term.writeln(`\x1b[1;31mCould not reconnect after ${RECONNECT_DELAYS.length} attempts.\x1b[0m`);
  offerManualReconnect(tab, term, conn);
}

// Each terminal lives in its own persistent host element (`entry.host`) that is
// created once and moved in and out of #terminal-container as tabs change. xterm
// must not be open()ed twice - in xterm 6 a second open() is a no-op - so the pane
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
  updateTerminalFooter(tab.id);
}

// Renderer: WebGL (GPU-accelerated glyph atlas) - the same crisp, artifact-free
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

// Status bar under the terminal: the server address, the terminal size, and a note on fallback rendering.
function updateTerminalFooter(tabId) {
  if (activeTabId !== tabId) return;
  const entry = terminals[tabId];
  const f = document.querySelector('.terminal-footer');
  if (!entry || !f) return;
  f.dataset.renderer = entry.webgl ? 'webgl' : 'dom';
  const tab = tabs.find(t => t.id === tabId);
  const conn = tab && connections.find(c => c.id === tab.connId);
  const where = conn ? `${conn.username ? conn.username + '@' : ''}${conn.host}:${conn.port || 22}` : '';
  const size = `${entry.term.cols} x ${entry.term.rows}`;
  f.innerHTML = `<span>${escHtml(where)}</span><span>${entry.webgl ? '' : 'software rendering (WebGL unavailable) · '}${size}</span>`;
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
  // allowProposedApi is required for the Unicode11 addon (term.unicode is a
  // "proposed" API) - without it the addon throws and text falls back to
  // Unicode 6 widths, garbling emoji/box-drawing TUIs.
  const term = new Terminal({ allowProposedApi:true, ...termOptions(), scrollOnUserInput:true,
    // xterm 6 draws its own scrollbar; this width is also what the fit addon reserves.
    overviewRuler:{ width:6 } });
  // Correct character widths (emoji, box-drawing, CJK, braille spinners) so the
  // monospace grid stays aligned in rich TUIs. Without this xterm uses old
  // Unicode 6 width tables and text drifts / words merge.
  try { term.loadAddon(new Unicode11Addon.Unicode11Addon()); term.unicode.activeVersion = '11'; } catch (e) { console.warn('Unicode11 addon failed to load:', e); }
  const fitAddon = new FitAddon.FitAddon();
  term.loadAddon(fitAddon);
  // Find in output (Ctrl+Shift+F). The terminal works without it if the addon fails.
  let search = null;
  try {
    search = new SearchAddon.SearchAddon();
    term.loadAddon(search);
    search.onDidChangeResults(r => {
      const el = document.getElementById('term-search-count');
      if (!el || activeTabId !== tab.id) return;
      el.textContent = r.resultCount ? `${r.resultIndex + 1} of ${r.resultCount}` : 'No results';
    });
  } catch (e) { search = null; console.warn('Search addon failed to load:', e); }
  const container = document.getElementById('terminal-container');
  if (!container) return;
  const host = document.createElement('div');
  host.className = 'term-host';
  container.appendChild(host);   // attach before open() so xterm can measure cells
  term.open(host);
  const entry = { term, fitAddon, search, host, webgl: null, reconnectCancel: null, manualReconnect: null, resizeObserver: null };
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
      term.writeln(`\x1b[1;31mConnection failed: ${err}\x1b[0m`); conn.status='offline'; renderSidebar();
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
      conn.status = 'online'; renderSidebar();
    } catch(e) {
      const l = document.getElementById('file-list');
      if (l) l.innerHTML = `<div style="padding:20px;color:var(--danger)">Connection failed: ${escHtml(String(e))}</div>`;
      return;
    }
  }
  try {
    const files = await window.api.sftpList({ id:String(tab.id), remotePath:tab.sftpPath||'/' });
    tab.sftpFiles = files;
    renderSftpList(tab);
  } catch(e) {
    const list = document.getElementById('file-list');
    if (list) list.innerHTML = `<div style="padding:20px;color:var(--danger)">Error: ${escHtml(String(e))}</div>`;
  }
}

// Sorting of the file list: click a column heading; folders always come first.
function sftpSort() {
  let s = {};
  try { s = JSON.parse(localStorage.getItem('sftpSort') || '{}') || {}; } catch (e) {}
  return { key: ['name', 'size', 'mtime'].includes(s.key) ? s.key : 'name', dir: s.dir === -1 ? -1 : 1 };
}
function setSftpSort(key) {
  const s = sftpSort();
  localStorage.setItem('sftpSort', JSON.stringify({ key, dir: s.key === key ? -s.dir : 1 }));
  const head = document.getElementById('file-header');
  if (head) head.innerHTML = sftpHeaderHtml();
  const tab = tabs.find(t => t.id === activeTabId);
  if (tab && tab.sftpFiles) renderSftpList(tab);
}
function sftpHeaderHtml() {
  const s = sftpSort();
  const col = (key, label) => `<button type="button" class="file-sort ${s.key === key ? 'active' : ''}" data-action="sftp-sort" data-key="${key}"
    aria-label="Sort by ${label.toLowerCase()}" title="Sort by ${label.toLowerCase()}">${label}${s.key === key ? icon(s.dir === 1 ? 'chevron-up' : 'chevron-down') : ''}</button>`;
  return `${col('name', 'Name')}${col('size', 'Size')}${col('mtime', 'Modified')}<span>Actions</span>`;
}
function sortSftpFiles(files) {
  const s = sftpSort();
  const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  return [...files].sort((a, b) => {
    if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
    let d = 0;
    if (s.key === 'size' && a.type !== 'dir') d = (a.size || 0) - (b.size || 0);
    else if (s.key === 'mtime') d = (a.mtime || 0) - (b.mtime || 0);
    return (d || byName(a, b)) * s.dir;
  });
}
function renderSftpList(tab) {
  const files = tab.sftpFiles || [];
  const list = document.getElementById('file-list');
  const count = document.getElementById('sftp-count');
  if (!list) return;
  {
    if (count) count.textContent = `${files.length} items`;
    list.innerHTML = [{ name:'..', type:'dir', size:null, modified:'' }, ...sortSftpFiles(files)].map(f => {
      const fp = f.name==='..' ? parentPath(tab.sftpPath||'/') : joinPath(tab.sftpPath||'/', f.name);
      return `<div class="file-row"
        data-path="${escHtml(fp)}" data-name="${escHtml(f.name)}" data-type="${escHtml(f.type)}"
        data-cur-path="${escHtml(tab.sftpPath||'/')}"
        data-dblclick="file-open" data-context="file-ctx">
        <div class="file-name">${f.type==='dir' ? icon('folder', 'icon-dir') : icon('file')}<span>${escHtml(f.name)}</span></div>
        <div class="file-size">${f.size!=null?formatSize(f.size):'-'}</div>
        <div class="file-date">${escHtml(f.modified||'-')}</div>
        <div class="file-actions">
          ${f.type==='file'?`<button class="icon-btn" title="Download" aria-label="Download" data-action="download-file">${icon('download')}</button>`:''}
          ${f.name!=='..'?`<button class="icon-btn del" title="Delete" aria-label="Delete" data-action="delete-file">${icon('trash')}</button>`:''}
        </div>
      </div>`;
    }).join('');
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
        <h2>No permission to read <button type="button" class="icon-btn modal-x" data-action="close-modal" aria-label="Close" title="Close (Esc)">${icon('x')}</button></h2>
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
    try {
      if (type === 'dir') await window.api.sftpDeleteDir({ id:String(tab.id), remotePath:p });
      else await window.api.sftpDelete({ id:String(tab.id), remotePath:p });
    } catch (e) { showToast('❌ Delete failed: ' + ipcErrorText(e)); }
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

  // A folder with the same name cannot be replaced by a file - never upload those.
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
        <h2>Overwrite files? <button type="button" class="icon-btn modal-x" data-action="close-modal" aria-label="Close" title="Close (Esc)">${icon('x')}</button></h2>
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
  if (!paths.length) { showToast(`Skipped ${skipped} existing file(s), nothing uploaded`); return; }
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
        <h2>Permission denied <button type="button" class="icon-btn modal-x" data-action="close-modal" aria-label="Close" title="Close (Esc)">${icon('x')}</button></h2>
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
    ${isFile  ? `<div class="ctx-item" data-action="ctx-download-file">${icon('download')} Download</div>` : ''}
    ${!isFile && !isParent ? `<div class="ctx-item" data-action="ctx-download-dir">${icon('download')} Download folder</div>` : ''}
    ${isFile ? `<div class="ctx-item" data-action="ctx-edit-file">${icon('edit')} Edit</div>` : ''}
    ${!isParent ? `<div class="ctx-item" data-action="ctx-rename-file">${icon('rename')} Rename</div>` : ''}
    ${!isParent ? `<div class="ctx-divider"></div><div class="ctx-item ctx-danger" data-action="ctx-delete-file">${icon('trash')} Delete</div>` : ''}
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
        <h2>Edit: ${escHtml(fp.split('/').pop())} <button type="button" class="icon-btn modal-x" data-action="close-modal" aria-label="Close" title="Close (Esc)">${icon('x')}</button></h2>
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
  selectedConnId = id; renderSidebar();
  const conn = connections.find(c => c.id===id); if (!conn) return;
  const ex = tabs.find(t => t.connId===id && t.type==='terminal');
  if (ex) { setActiveTab(ex.id); return; }
  addTab(conn, 'terminal');
}
function addTab(conn, type) { const id=Date.now(); tabs.push({ id, connId:conn.id, type, label:conn.name+(type==='sftp'?' - SFTP':''), sftpPath:'/' }); setActiveTab(id); }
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
  tab.label=(conn?.name||'?')+(type==='sftp'?' - SFTP':''); renderTabs(); renderPane();
}
function disconnectTab() { if (activeTabId != null) askCloseTab(activeTabId); }
// Closing a tab ends its session, and with it whatever is running there: ask first
// while the session is live.
function askCloseTab(id) {
  const tab = tabs.find(t => t.id === id);
  if (!tab) return;
  const conn = connections.find(c => c.id === tab.connId);
  const live = conn && conn.status === 'online';
  const close = () => closeTab({ stopPropagation: () => {} }, id);
  if (!live) { close(); return; }
  showConfirmModal('Disconnect', `Close the session with "${conn.name}"? Anything still running in it will be stopped.`, close, 'Disconnect');
}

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
        <h2>${editId?'Edit':'New'} Connection <button type="button" class="icon-btn modal-x" data-action="close-modal" aria-label="Close" title="Close (Esc)">${icon('x')}</button></h2>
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
          <label>Password</label><input id="m-pass" type="password" value="${escHtml(c.password||'')}" placeholder="Password" />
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
              <option value="__new__">+ New group...</option>
            </select>
          </div>
          <div class="form-group">
            <label>Subgroup <span style="color:var(--faint);font-weight:400">(optional)</span></label>
            <select id="m-sub-select" data-change="sub">
              <option value="" ${!curSub?'selected':''}>None</option>
              ${allSubs.map(s=>`<option value="${escHtml(s)}" ${s===curSub?'selected':''}>${escHtml(s)}</option>`).join('')}
              <option value="__new__">+ New subgroup...</option>
            </select>
          </div>
        </div>
        <div class="form-group">
          <label>Agent access <span style="color:var(--faint);font-weight:400">(AI agents over MCP, see ${icon('bot')})</span></label>
          <select id="m-agent" data-change="agent-access">
            ${Object.entries(AGENT_ACCESS_LABELS).map(([k, label]) => `<option value="${k}" ${k===agentAccessOf(c)?'selected':''}>${escHtml(label.split(': ')[0])}</option>`).join('')}
          </select>
          <div class="field-hint" id="m-agent-hint">${escHtml(AGENT_ACCESS_LABELS[agentAccessOf(c)].split(': ')[1])}</div>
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
      `<option value="">None</option>` +
      subs.map(s=>`<option value="${escHtml(s)}">${escHtml(s)}</option>`).join('') +
      `<option value="__new__">+ New subgroup...</option>`;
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

// Close whatever is on top: a menu first, then a window. Returns false when nothing
// was open. The lock screen, an agent's approval request and the file editor (which
// may hold unsaved text) are not closed this way.
function closeTopmost() {
  const ctx = document.getElementById('ctx-menu');
  const tools = document.getElementById('tools-menu');
  if ((ctx && ctx.style.display !== 'none') || (tools && tools.style.display !== 'none')) {
    hideContextMenu();
    if (tools) tools.style.display = 'none';
    return true;
  }
  const overlay = document.querySelector('#modal-container .modal-overlay');
  if (!overlay) return closeTermSearch();
  if (overlay.dataset.persistent || overlay.querySelector('.file-editor')) return false;
  closeModal();
  return true;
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
  if (o && o.dataset && o.dataset.persistent) return false;   // lock screen - not dismissable by click-outside
  if (e.button === 0 && o && o.classList && o.classList.contains('modal-overlay') && o.dataset.down) {
    closeModal();
    return true;
  }
  return false;
}

async function saveConn(editId) {
  const name = document.getElementById('m-name').value.trim();
  const host = document.getElementById('m-host').value.trim();
  if (!name||!host) {
    const missing = document.getElementById(name ? 'm-host' : 'm-name');
    document.getElementById('m-name').classList.toggle('invalid', !name);
    document.getElementById('m-host').classList.toggle('invalid', !host);
    missing.focus();
    showToast('⚠️ Name and Host are required');
    return;
  }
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
  closeModal(); renderSidebar();
}

async function deleteConn(id) {
  const conn = connections.find(c => c.id === id);
  showConfirmModal('Delete Connection', `Delete "${conn?.name || 'this connection'}"?`, async () => {
    connections = connections.filter(c => c.id !== id);
    await window.api.saveConnections(connections);
    closeModal();
    renderSidebar();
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
