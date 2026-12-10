# Changelog

## [1.4.1] - 2026-12-10
### Fixed
- The first lines a server prints right after connecting (banner, prompt) could occasionally be lost; the terminal now starts listening before the connection is made.

## [1.4.0] - 2026-12-10
### Added
- Agent access (MCP): AOSSH can now act as a local MCP server, so Claude Code or any other MCP agent on the same computer can run commands and list, read and write files on your saved servers — without ever seeing their passwords or keys. It is off by default (🤖 in the title bar turns it on and gives ready-made configuration for Claude Code, Cursor, Codex, Gemini CLI and other MCP clients) and each connection has its own access level: off, read-only, ask before every command and file write, or full. Everything an agent does is listed in the same window. The server listens on 127.0.0.1 only and requires a token.
- sudo for SFTP: when the server refuses an upload, or opening or saving a file in the editor, with "permission denied", AOSSH offers to retry as root with `sudo` (using the saved password or one you type; optional "don't ask again in this tab"). An existing file keeps its owner and permissions.
- SFTP download through `sudo`: when the server refuses to let the login user read a file, AOSSH offers to fetch it with `sudo cat` over the same connection, using the connection's saved password (or passwordless sudo when none is saved).
### Changed
- Terminal now uses the GPU-accelerated WebGL renderer (xterm.js 6): crisp text with no ghosting or overlapping glyphs in fast-redrawing TUIs, including at 125% / 150% display scaling. Only the visible tab holds a WebGL context, so any number of tabs can be open.
- GPU acceleration is on by default. It can be turned off in ⚙️ → GPU acceleration, with the `--disable-gpu` command-line flag or the `AOSSH_DISABLE_GPU=1` environment variable, and it is turned off automatically if the GPU process crashes — for virtual machines and Windows Server hosts that show a black window.
- With GPU acceleration off the terminal keeps the WebGL renderer on the software driver instead of falling back to slow DOM rendering.
- Each terminal keeps its own persistent view, so switching tabs no longer rebuilds it.
- Auto-reconnect no longer retries forever: it tries after 10 s, 30 s and 60 s and then stops. Ending the session yourself (`exit`, logout, Ctrl+D) no longer triggers a reconnect at all. In both cases, and after a failed first connect or a cancelled reconnect, pressing Enter in the tab connects again.

### Removed
- The AI browser panel (built-in tabs for ChatGPT, Claude and others). Agent access replaces it: instead of a chat window next to the terminal, the agent works on the servers itself.

### Fixed
- SFTP upload no longer silently overwrites a file with the same name: both the Upload button and drag-and-drop now ask whether to overwrite, skip the existing files or cancel.
- SFTP download now reports the result: where the file was saved, or why the download failed (errors used to be swallowed silently). A failed fast download is retried once sequentially, and the save / open dialogs are attached to the app window so they cannot open behind it.
- The SFTP editor no longer loses your text when a save fails: it reopens with what you typed.
- After an automatic reconnect the remote shell now gets the real terminal size instead of the default 80×24.
- Closing a tab during the reconnect countdown now stops the reconnect.
- Terminal scrollbar is thin and themed again after the xterm.js 6 upgrade, and the terminal no longer loses a column of width to it.

## [1.3.8] - 2026-07-04
### Fixed
- Terminal rendering in rich full-screen TUIs (e.g. Claude Code, htop, mc): switched to the canvas renderer and added Unicode 11 character-width handling, fixing merged words, dropped spaces and misaligned box-drawing/emoji. Added Consolas to the font fallback for full Cyrillic coverage.
- Drag-and-drop upload into the SFTP panel: dropped files were silently ignored since the Electron 42 upgrade (`File.path` was removed in Electron 32+); file paths are now resolved via `webUtils.getPathForFile`.

## [1.3.7] - 2026-07-04
### Added
- Passphrase-encrypted connection export: the export can now be protected with a passphrase (scrypt + AES-256-GCM), making the file safe to move between machines. Import automatically detects an encrypted file and asks for its passphrase. Plaintext export remains available with a warning.

## [1.3.6] - 2026-07-04
### Security
- SSH host key verification (trust-on-first-use): the server's key is pinned on first connect, and connections are refused if a known host later presents a different key (man-in-the-middle protection)
- Saved passwords are now encrypted at rest via Windows DPAPI — no longer stored in plaintext
- Optional master password: encrypts saved passwords with a scrypt-derived key (AES-256-GCM), required at startup and stored nowhere
- Fixed a script-injection flaw where a crafted file name on a server could run code inside the app
- Hardened recursive SFTP folder download against path traversal
- Updated Electron 28 → 42 (current, security-supported line) and tightened the Content Security Policy

### Changed
- Selecting a connection no longer rebuilds the list (fixes double-click-to-connect on newer Chromium)

## [1.3.5] - 2026-07-04
### Added
- Auto-reconnect on connection drop: 10s countdown with retry until success, Ctrl+C to cancel
- Keyboard-interactive authentication support (servers that prompt for password interactively)

### Fixed
- Modal dialogs no longer close accidentally when text selection or mouse release ends on the overlay
- Terminal now refits and resizes the remote PTY when the window or panel size changes

## [1.3.4] - 2026-03-19
### Fixed
- Ctrl+V no longer doubles input in terminal (window-level paste capture)
- Right-click paste now works reliably across multiple tabs
- Ctrl+C / Ctrl+V work on any keyboard layout (e.g. Russian, Ukrainian)
- Mouse selection in terminal auto-copies to clipboard

## [1.3.3] - 2026-03-07
### Added
- AI browser panel with built-in tabs (ChatGPT, Claude, Gemini, Grok, DeepSeek)
- Cancel upload button (✕) in SFTP status bar
- Remember expanded/collapsed state of groups and subgroups between sessions

### Fixed
- SFTP upload failure (SSH_FX_FAILURE): smart concurrency fallback — tries max speed (64 concurrent) first, retries at lower concurrency on server error
- SFTP folder delete from context menu now works (recursive rm)

## [1.3.2] - 2026-03-07
### Fixed
- Ctrl+V double paste on virtual machines, restored paste for non-Latin keyboard layouts
- Terminal bottom padding: last line no longer hidden behind border
- Slow startup: bundle xterm.js locally, defer update check
- Black screen on virtual machines and Windows Server (GPU fallback)

## [1.3.0] - 2026-03-06
### Added
- Drag & drop file upload into SFTP panel
- Right-click context menu on files/folders (download, edit, rename, delete)
- Edit text files inline with built-in editor
- Download folder recursively
- Multiple file upload via dialog

### Fixed
- Reuse SFTP channel per session (fixes "Channel open failure")
- Auto-retry SFTP operations on stale channel (fixes periodic errors)
- New folder dialog uses custom modal instead of browser prompt

## [1.2.1] - 2026-03-06
### Added
- App version shown on welcome screen

### Fixed
- Emoji rendering in context menus (pencil, trash icons)
- Removed MobaXterm import (passwords not exported by MobaXterm)

## [1.2.0] - 2026-03-06
### Added
- Update check on startup: if a newer version is available on GitHub, a modal prompts to download it

## [1.1.0] - 2026-03-05
### Added
- Import connections from MobaXterm (.mxtsessions)
- Tools menu ⚙ in titlebar (Export / Import)
- Invisible drag zone in titlebar when tabs are open

### Fixed
- Tools menu text wrapping
- Tools menu icon alignment

## [1.0.3] - 2026-03-04
### Fixed
- Titlebar drag zone now starts right after the last tab

## [1.0.2] - 2026-03-04
### Added
- Export / Import connections (Tools menu ⚙)
- Toast notifications for export/import actions

### Fixed
- Invisible drag zone in titlebar when tabs are open

## [1.0.1] - 2026-03-04
### Added
- 2-level group hierarchy (groups + subgroups)
- Right-click context menu on connections (Connect / Edit / Move / Delete)
- Right-click context menu on groups (Add subgroup / Rename / Delete)
- Move connection to another group/subgroup via submenu
- Clipboard paste in terminal — Ctrl+V and right-click
- Welcome screen with usage manual
- Custom confirm/input modals (no system dialogs)
- App icon (blue background + orange lightning bolt)
- Windows Server / virtual machine compatibility (disable-gpu)

### Changed
- Double-click to connect (single click only selects)
- Edit connection only via right-click menu
- All statuses reset to offline on app startup
- Removed theme switcher button

### Fixed
- Group dropdown in connection modal
- Input fields not working in modals
- Terminal bottom padding (last line no longer clipped)

## [1.0.0] - 2026-03-03
### Added
- SSH terminal with xterm.js
- SFTP file manager (browse, upload, download, delete)
- Connection manager with groups
- Collapsible groups in sidebar
- Password and SSH key authentication
- Multiple tabs support
- Custom titlebar (minimize, maximize, close)
- Search connections
- Connection status indicator (online/offline)
- Dark theme
