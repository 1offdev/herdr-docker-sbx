# Docker Sandboxes for Herdr

Manage Docker Sandboxes from Herdr Desktop:
- see every sandbox, its state, its Herdr machine and the sessions on it;
- create, duplicate and delete sandboxes, with checked workspaces;
- add it to Herdr through Docker's SSH endpoint;
- stop and start it without Herdr waking it up again;
- open its agent or a shell in a native Herdr space;
- manage what Docker Sandboxes keeps for every sandbox: network rules, activity and approvals, secrets, MCP servers and shared skills;
- publish ports and open them, and see and update agent versions.

![The Docker Sandboxes panel in Herdr Desktop 0.1.20, with the button left of the tabs (example sandboxes)](preview.png)

## Quick install
You need Node.js 22 or later, Herdr Desktop and Docker Sandboxes (see [Requirements](#requirements)). In a terminal, as your normal user (not as administrator or root):

Install or upgrade (macOS, Linux):

```sh
npx --yes github:1offdev/herdr-docker-sbx
```

Install or upgrade (Windows PowerShell):

```powershell
npx.cmd --yes github:1offdev/herdr-docker-sbx
```

Uninstall (macOS, Linux):

```sh
npx --yes github:1offdev/herdr-docker-sbx --uninstall
```

Uninstall (Windows PowerShell):

```powershell
npx.cmd --yes github:1offdev/herdr-docker-sbx --uninstall
```

Then quit and reopen Herdr Desktop, open its command palette (Ctrl+Shift+P, Cmd+Shift+P on macOS) and type **Docker Sandboxes**.

Uninstalling never touches your sandboxes, Herdr machines, credentials or anything Docker Sandboxes stores. Herdr Desktop has no built-in mod installer, so this installer is the way in. This is a Herdr **Desktop** mod, not a TUI plugin.

> **Status:** the latest version is on the [Releases](https://github.com/1offdev/herdr-docker-sbx/releases) page. 0.4.0 was tested with Herdr Desktop 0.1.20, Herdr Core 0.1.23 and `sbx` 0.55: every feature in the Desktop window on Linux, and the installer and `sbx` integration on Windows 11 x64. macOS hasn't been tested with this release yet. Reports are welcome in the issues.

## Requirements
- Herdr Desktop 0.1.20 or later and Herdr Core (`hc`) 0.1.23 or later, on the computer where Docker Sandboxes runs.
- Docker Sandboxes (`sbx`) 0.54 or later, signed in (`sbx login`). 0.55.0 is recommended (security fix).
- Node.js 22 or later (only for the installer).

## Install from a local copy
Instead of npx, you can clone this repository (or download it as a ZIP and unpack it). Then run the installer **as your normal user** (not as administrator or root) in a terminal where `hc` and `herdr-app` work.

**macOS** (Terminal):
```sh
cd ~/Downloads/herdr-docker-sbx
node install.mjs
```

**Linux** (any terminal):
```sh
cd ~/herdr-docker-sbx
node install.mjs
```

**Windows** (PowerShell, not elevated):
```powershell
cd $HOME\Downloads\herdr-docker-sbx
node install.mjs
```

The installer prints, for example, `docker-sbx 0.4.0 installed in …\herdr-app\mods\docker-sbx (build 1a2b3c4d5e6f7a8b, commit …)`. Herdr loads the mod at once.

To open it: **command palette (Ctrl+Shift+P, Cmd+Shift+P on macOS) → type "Docker Sandboxes"**. The footer and **Diagnostics** show the installed version and build.

**Optional shortcut:** `node install.mjs --add-shortcut` adds Ctrl+Shift+D (Cmd+Shift+D if your palette uses Cmd) to Herdr's `keys.json`. It is added only if the key is free, and your file is backed up first. Herdr then treats `keys.json` as edited by you, so new default shortcuts in later Herdr releases must be added by hand. `--remove-shortcut` (or uninstall) removes it.

What the installer does:
- runs `herdr-app check` on the mod;
- copies it to `<app home>/mods/docker-sbx` with a file receipt;
- records where `sbx`, `hc`, `ssh`, `git` and `herdr-app` are (`data/docker-sbx/tools.json`), because the Desktop's launch PATH can be shorter than your terminal's;
- writes `data/docker-sbx/build.json`.

The app home is `~/.config/herdr-app`, or `%USERPROFILE%\.config\herdr-app` on Windows, or `$HERDR_APP_HOME`.

**Upgrade:** run the npx command again, or `node install.mjs` from a newer copy, the same way on every OS. The previous version is kept under `<app home>/data/docker-sbx-backups/`. Files you edited are never overwritten: the installer stops and asks you to move them aside.

**Uninstall:** `npx --yes github:1offdev/herdr-docker-sbx --uninstall`, or from a local copy:
```sh
node install.mjs --uninstall
```
This moves the mod to a backup and removes the mod's own floating button from any layout that has it (keeping a copy of each file). It never deletes or changes sandboxes, Herdr machines, workspaces, credentials, agent histories, other mods, or anything sbx stores (secrets, network rules, MCP registrations, shared skills, templates).

## Using it
The panel has eight sections: **Sandboxes**, **Network**, **Ports**, **Agents**, **Secrets**, **MCP**, **Skills** and **Settings & diagnostics**.

**Settings → "Close management panel after opening a session"** (on by default): Open agent, Resume, New agent session, Open shell and Open with sbx run close the panel once the session has opened. The panel stays open when something failed or needs your answer.

**Sandboxes**
- **New sandbox… / Duplicate… / Delete…** use `sbx create` (with checks of every folder it would mount; a folder that doesn't exist yet is created, empty, after you confirm; optional disk and Docker disk sizes on macOS and Linux), a snapshot template for duplicates (the source is stopped first, after you confirm), and `sbx rm` after a preview of what goes.
- **Add to Herdr** registers the sandbox as a Herdr machine, named after it (lowercased, and shortened past 32 characters, as Herdr requires), through Docker's `*.sbx` SSH endpoint. The first time, it asks before running `sbx setup ssh` and before installing Herdr Core inside the sandbox.
- **Stop:**
  1. After you confirm, it removes the machine from Herdr first, because Herdr Core redials known machines every 30 s and that would start the sandbox again.
  2. It stops the sandbox, checks that it stopped, and watches for 90 s.
  3. If something else starts the sandbox, the panel tells you once and does not stop it again.
- **Start** starts the sandbox and adds the same machine back. Your Herdr spaces and tabs for it return; programs come back as fresh shells.
- **Open agent / Resume / New agent session / Open shell** open native Herdr tabs on the sandbox's machine, in its workspace folder. They use Herdr's own agent commands; Codex runs with `--no-daemon`. Open agent focuses an agent that is already open.
- **Docker's environment in Herdr:** before opening an agent, a shell or a resumed conversation, and after connecting, the panel makes sure Herdr in the sandbox uses the same proxy and certificate settings Docker gives its own agents. It compares by name inside the sandbox, never reads values out, and restarts the sandbox's Herdr Core with `--fresh` only when they differ; running programs keep running. Agents that were already open keep their old settings: close them and open a new session.
- **Open with sbx run** opens the agent with Docker's own launcher (`sbx run --name <sandbox>`) in a terminal on this computer. Use it if an agent can't sign in through Herdr: the agent then authenticates exactly as it does outside Herdr. Herdr shows it as a terminal, without agent status.
- **Check sign-in state** (expand a running sandbox) reads, without changing anything and without showing values, what decides the agent's sign-in inside the sandbox, and compares it with the previous check. If the check finds changes, a confirmed **Restart (recovery)** is offered. It has restored sign-in before, but it isn't a fix. The same check is available for terminals as `scripts/sbx-auth-probe.sh`.
- A warning appears when a terminal in a sandbox was started from a terminal on this computer with `hc run --on`, because Herdr lets it type into that terminal. Use `--no-parent` to keep that link off.
- **Repair** fixes old `--via "sbx exec …"` registrations (which wake stopped sandboxes), outdated Herdr Core in the sandbox, logins and unreachable machines.
- **Check sign-in state** gives one verdict: environment *healthy*, *mismatched* (the repair is offered), *stale* (agents started before the repair: start new ones) or *unknown*, plus separate sign-in signals. It never says sign-in works: only a prompt that succeeds shows that. The full findings can be expanded and copied.

**Network** (`sbx policy`)
- **Activity:** Docker's policy log grouped by destination, per sandbox, allowed or blocked, refreshed while shown. It covers only what Docker's proxies saw.
- **Activity — Clear display, Undo clear, Restore history:** clearing only hides lines in the panel; Docker's log isn't changed. Undo brings back exactly what was hidden. Restore re-reads whatever Docker's log still holds. New activity keeps appearing after a clear.
- **Rules:** global and per-sandbox allow and deny rules. Adding a rule is confirmed and never adds wildcards for you.
- **Search rules:** finds rules by host text, wildcard coverage (`codeload.github.com` finds `**.github.com`) or an IP inside a CIDR, plus a port. Filter by decision, scope, protocol, source and sandbox. It searches stored rule text; **Check with Docker…** gives the real decision.
- **Approvals:** destinations waiting for your answer, with only the options Docker offers. The count shows on the tab and on the button.
- **Always ignore…** on an approval hides matching requests from Pending, the counts and the button badge. Choose this sandbox or every sandbox, or the whole domain; each choice previews what it would hide. It's a panel preference only: nothing is allowed, blocked or dismissed in Docker, and the requests stay in Docker's queue until Docker drops them or you dismiss them. **Show ignored** lists the hidden ones. **Ignore list** lets you edit, remove (with Undo) or add entries. Activity still shows ignored traffic, marked as ignored.
- **Check a destination:** `sbx policy check`, explaining which rule decides.

**Ports** (`sbx port`): every sandbox's published ports, including the ones a stopped sandbox keeps.
- **Publish:** a running sandbox's port. Leave the host port empty for an automatic one; mappings bind to 127.0.0.1 (this computer only) unless you enter another address, which needs a separate confirmation. Conflicting host ports are caught first.
- **Remove** removes one mapping. **Copy URL** and **Open** (http or https, in your browser through Herdr) work on any TCP mapping.
- Mappings made with `sbx run --publish` or other tools are listed and left alone. Two sandboxes can use the same internal port on different host ports.
- The separate herdr-local-browser mod isn't needed.

**Agents:** for each agent sandbox, the installed agent version (read from running sandboxes), the Docker kit version it was created from, and the newest kit Docker publishes (Docker Hub).
- **Update codex… / Update claude…** run the agent's own updater inside that sandbox (`codex update`, `claude update`) after a confirmation, then read the version again.
- Other agents, and newer kits, need a new sandbox; **How to update** explains this. The panel never removes a sandbox to update an agent, and conversation histories inside it aren't touched.

**Git and GitHub** (in a sandbox's details): which GitHub servers the sandbox can sign in to, the name and email on its commits, and its git settings. Tokens and passwords are never shown.
- **Set up access:** github.com or a GitHub Enterprise Server, for an existing sandbox here or for a new one in the New sandbox form. The token comes from this computer's GitHub CLI (`gh`), from sbx's prompt in a terminal, or from a 1Password or AWS reference.
  - github.com uses Docker's built-in `github` secret.
  - An Enterprise Server uses a custom secret for that host, a network rule for the host on port 443, a git credential helper and a `gh` sign-in inside the sandbox. Both `git` and `gh` hold only a stand-in; Docker's proxy replaces it with the token in requests to that host.
  - The server needs a certificate this computer trusts, and the standard HTTPS port. `*.ghe.com` isn't supported yet.
- **Test** signs in from inside the sandbox with the API, `gh` and `git` (on the project's remote).
- **Name on commits** and **git settings** use `git config --global` inside the sandbox. The project's `.git/config` is shown but never changed.
- A secret you made by hand for the same server keeps working next to this one.
- Opening the details of a stopped sandbox doesn't start it. A change or a test does.

**Secrets** (`sbx secret`): names, hosts and placeholders only. A value is typed in a terminal where sbx asks for it without echo; it never passes through Herdr or the panel.

**MCP** (`sbx mcp`): register a remote or local server, load or unload it per sandbox, sign in (OAuth) in a terminal, remove (unloading it from running sandboxes first).

**Skills** (`sbx skills`): the shared store with each skill's source and commit, an update check (git ls-remote), add from a repository after a preview with git (nothing installed until you choose), update, remove, and import from agent folders on this computer (preview first).

**Settings & diagnostics:** default workspace, workspace protection, the Docker Sandboxes button, the network activity interval, versions, capabilities, `sbx diagnose` and **Copy report** (redacted).

**Docker Sandboxes button.** Herdr Desktop has no toolbar slot for mods. Settings → Docker Sandboxes button → **Add to <layout>'s tab bar…** puts the button right next to the tabs (left on Windows and Linux, right on macOS, away from the window controls).
- It works in a layout you own, after a confirmation with a backup, or in a duplicate of Herdr's layout.
- **Floating instead…** keeps the older floating button.
- The button opens the panel and shows the exact number of waiting approvals, minus ignored ones.

- **Remove** restores the layout. "Show Docker Sandboxes shortcut" hides it everywhere without editing layouts.
- The command palette entry and the optional keyboard shortcut stay.

**Network approval alerts.** Settings → Network approval alerts (also at the top of Network → Approvals) can play Herdr's "needs you" sound and/or show a notification when a sandbox asks for a destination that needs your approval. Both are off by default. Ignored requests never alert. Alerts come from the button's checks (every 15 s while alerts are on) or from the open panel, so add the button to your layout if you want alerts while the panel is closed.

The notification is a small window at the bottom right where you can answer right away:
- **Allow…**, **Dismiss** and **Always ignore…** do the same as in Network → Approvals. Allow and Always ignore ask once more.
- **View site** opens the destination's front page in your browser, on this computer and outside the sandbox. It answers nothing. It isn't offered for UDP or ports a browser can't open.
- **Ask what it's for** sends the agent in that sandbox a message asking about the request. Its answer appears in its terminal; **Show agent** goes there.
- **Tell … it was allowed** (in the Allow step, remembered) tells the agent to try again.
- Messages go only to agents Herdr shows a status for, never into a shell or an agent that is waiting for your answer. Agents opened with **Open with sbx run** can't be messaged.
- It never takes the keyboard. Closing it leaves the request waiting in Network → Approvals.

**New sandboxes without credentials.** If Docker holds no credential for the agent (for example no OpenAI secret for Codex), sbx creates the sandbox and the agent starts **signed out**. The panel shows sbx's warning with buttons for `sbx secret set openai --oauth` and `sbx secret set openai`, which open sbx's own prompt in a terminal. You can also sign in inside the agent. It is unrelated to Docker's environment in Herdr (above). A credential added later doesn't sign in an agent that is already running: open a new session, and if it still asks, sign in in the agent.

## What this mod does on your computer
- It runs `sbx`, `hc`, `ssh -G`, `git` (skill previews and update checks) and `curl` (Docker Hub's public tag list, only when you press "Check for updates" in Agents) with argument lists, never shell strings built from your data. Herdr mods are trusted code that can run commands.
- It reads their output, its own files, sbx's record of skill sources (read-only) and, when you ask for the button, your layout files.
- Destructive or exposing steps always ask first.
- It never reads credential files or environment values. Apart from that Docker Hub check, it doesn't reach the network itself; `sbx` and `hc` do.

## Development
- `npm test`: unit and mocked integration tests.
- `herdr-app check mods/docker-sbx`: validate the mod.
- Docs: [ARCHITECTURE.md](ARCHITECTURE.md), [SECURITY.md](SECURITY.md), [RECIPE.md](RECIPE.md), [CHANGELOG.md](CHANGELOG.md).

License: 0BSD.
