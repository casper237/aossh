# AOSSH

A SSH & SFTP client built with Electron. Tested on Windows.

## Features

- **SSH Terminal** — interactive shell (xterm.js) with auto-reconnect on connection drop
- **SFTP File Manager** — browse, upload, download, edit, rename and delete files; drag & drop upload
- **Connection Manager** — organize servers with groups and subgroups; import from MobaXterm
- **Agent access (MCP)** — let Claude Code or another MCP agent run commands and work with files on the servers you choose, without ever seeing their passwords
- **Context Menu** — connect, edit, move, delete via right-click
- **Clipboard Support** — Ctrl+V and right-click paste in terminal
- **Multi-tab** — connect to multiple servers at once
- **Export / Import** — back up and restore connections, optionally passphrase-encrypted

## Security

- **Host key verification** — the server's key is pinned on first connect; connections are refused if a known host later presents a different key (man-in-the-middle protection)
- **Encrypted credential storage** — saved passwords are encrypted at rest via Windows DPAPI, never stored in plaintext
- **Optional master password** — encrypt saved passwords with a passphrase (scrypt + AES-256-GCM), required at startup and stored nowhere. Enable it in **⚙️ → Security → Master password**
- **Encrypted export** — connection exports can be protected with a passphrase for safe transfer between machines

## Agent access (MCP)

AOSSH can act as a local [MCP](https://modelcontextprotocol.io) server, so an AI agent on the same computer can use your saved servers.

1. Click **🤖** in the title bar and tick **Allow agents to connect**.
2. Under **Connect an agent** pick yours — Claude Code, Cursor, Codex, Gemini CLI or another MCP client — and press **Copy**: you get a ready command or the entry for the agent's configuration file, with a note on where it goes.
3. Open a connection to agents: right-click → **Edit** → **Agent access**.

| Access | The agent can |
|---|---|
| Off (default) | not see the connection at all |
| Read-only | list folders and read text files |
| Ask me | the same, plus commands and file writes that you approve one by one in AOSSH |
| Full | run commands and write files without asking |

Tools offered to the agent: `list_connections`, `run_command`, `sftp_list`, `sftp_read`, `sftp_write`.

The server listens on `127.0.0.1` only and requires a bearer token. Passwords and keys stay inside AOSSH; the agent refers to a connection by name. Commands run without a terminal and without input, as the connection's login user. Everything an agent does is listed under **🤖 → Recent agent activity**. AOSSH has to be running (and unlocked, if a master password is set).

## Installation

Download the latest installer from [Releases](https://github.com/casper237/aossh/releases).

> **Windows SmartScreen warning:** When running the installer you may see "Windows protected your PC". This happens because the app is not yet code-signed. Click **More info** → **Run anyway** to proceed.

## Getting Started

### Requirements

- [Node.js](https://nodejs.org/) v18+
- npm

### Install & Run

```bash
npm install
npm start
```

### Build

```bash
npm run build
```

Installer will be created in the `dist/` folder.

## Usage

| Action | Result |
|--------|--------|
| Single click on server | Select |
| Double click on server | Connect |
| Right click on server | Context menu (Connect / Edit / Move / Delete) |
| Right click on group | Add subgroup / Rename / Delete |
| Ctrl+V in terminal | Paste from clipboard |
| Right click in terminal | Paste from clipboard |

## License

MIT
