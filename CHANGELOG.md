# Changelog

## 0.4.0 (2026-12-07)
First public release. Tested with Herdr Desktop 0.1.20, Herdr Core 0.1.23 and Docker Sandboxes (`sbx`) 0.55 on Linux and Windows 11 x64.

**Sandboxes**
- List every sandbox with its Docker state, its Herdr machine and the sessions on it; search, filter and sort.
- Create, duplicate (through a snapshot template) and delete sandboxes, with checks of every folder that would be mounted. The workspace folder follows the name until you edit it.
- Add a sandbox to Herdr through Docker's SSH endpoint. On Windows hosts the mod installs Herdr Core in the sandbox itself (SHA-256 checked).
- Stop and start without Herdr waking a stopped sandbox; restarts from outside are reported, never fought.
- Open the agent, resume a conversation, open a shell, or use Docker's own `sbx run`, in native Herdr tabs.
- Herdr Core in the sandbox gets Docker's proxy and certificate environment before every launch.
- A read-only sign-in check, and a notice with `sbx secret set` buttons when a new sandbox starts without agent credentials.
- Optional: close the panel once a session has opened (on by default).

**Docker Sandboxes stores**
- **Network:** activity grouped by destination (clear, undo, restore), rules with search (wildcard coverage, IP in CIDR, port, filters), approvals, an "Always ignore" list that only hides requests in the panel, and `sbx policy check`.
- **Ports:** list, publish (127.0.0.1 by default; other addresses need a confirmation), conflict check, copy URL, open, remove.
- **Agents:** installed version, the kit it came from and the newest kit on Docker Hub; `codex update` / `claude update` inside a sandbox after a confirmation.
- **Secrets, MCP servers, shared skills:** list and manage through `sbx`, with secret values typed only into sbx's own prompt.

**Herdr integration**
- Command palette entry, optional keyboard shortcut, and an optional Docker Sandboxes button next to the tabs (or floating) in a layout you own.
- Settings & diagnostics with a redacted report.

**Installer**
- `node install.mjs` (or `npx`): install, upgrade with backups, `--uninstall`. Uninstall never touches sandboxes, machines, credentials or anything sbx stores.
