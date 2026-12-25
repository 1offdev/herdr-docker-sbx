# Docker Sandboxes

![The Docker Sandboxes panel in Herdr Desktop 0.1.20, with the button left of the tabs (example sandboxes)](preview.png)

A Herdr Desktop panel, opened from the command palette (or an optional button next to the tabs), for the host's Docker Sandboxes. It lists them with their state, their Herdr machine and the sessions on it. It adds them to Herdr through Docker's SSH endpoint, coordinates stop and start so that Herdr doesn't wake a stopped sandbox, and opens agents and shells in native Herdr tabs.

## What you see
- One row per sandbox, showing:
  - its name and agent;
  - its workspace;
  - a Docker badge (Running, Stopped, Starting, Not responding…);
  - a Herdr badge (Connected, Unreachable, Needs login, Not in Herdr, Paused, Name conflict);
  - its sessions (agents working or needing you, terminals);
  - warnings with the fix.
- Search, the filters All / Running / Stopped / In Herdr / Needs attention, and sorting by name, state or recent use.
- Diagnostics: versions, capabilities, `sbx diagnose`, and a redacted report to copy.

- Sections: Sandboxes, Network (activity, rules with search, approvals with an ignore list, check), Ports, Agents, Secrets, MCP, Skills, Settings & diagnostics.

## How it behaves
- It refreshes every 5 s while the window is visible. Discovery only runs `sbx ls` and `hc machine ls`, which never start a sandbox.
- **Stop** asks first. It forgets the machine (`hc machine rm`), runs `sbx stop`, verifies the stop and watches for 90 s. A restart from outside is reported once and never fought.
- **Start** runs `sbx run --detach --name` (only for an existing sandbox) and adds the same machine back.
- **Add to Herdr:** `hc machine add --name <n> <n>.sbx`. It asks before `sbx setup ssh`, before `--install` and before starting a stopped sandbox.
- Agents start from Herdr's own `knownAgents` commands, with no dangerous flags and no silent fallback to a shell.
- Before every launch and after every connection: `sbx exec <n> bash -c <ENV_SCRIPT> hds-env refresh` (`lib/sandboxenv.js`). It compares Herdr Core's environment with Docker's by name and runs `hc server restart --fresh` there only when proxy, certificate or agent variables differ.
- **Open with sbx run** opens a space on this computer running `sbx run --name <n>` (Docker's launcher; running sandboxes only).
- **Check sign-in state** (in a running row's details) runs a fixed read-only script with `sbx exec <n> bash -c`. It compares the result with the previous check, kept in `localStorage`, and offers a confirmed Restart (recovery) when something changed.
- Network, secrets, MCP and skills are sbx's own stores, shown and changed only through `sbx policy|secret|mcp|skills`. Every change that adds access, replaces or removes something asks first. Secret values are typed only into sbx's own prompt in a terminal.
- Skill previews run `git` into the mod's own bare cache (`data/docker-sbx/skill-preview.git`: fetch only, `ext`/`file` transports off).
- The button is a copy of the mod with `props: {part: "toolbar"}`. It is added only on request, and only to a layout the person owns or a duplicate. The layout's tab block is wrapped in a row with a 40 px block beside it (left on Windows/Linux, right on macOS). `props: {part: "button"}` in a floating block remains an option.
- **Ports:** `sbx port ls <each sandbox> --json` (never starts one). Publishing goes to running sandboxes only, bound to 127.0.0.1 unless another address is confirmed. Open uses `cx.open_url`.
- **Agents:** `sbx inspect` kit digests matched to Docker Hub's tags (`curl`, on request). The installed version comes from `sbx exec <n> <binary> --version` in running sandboxes. Updates use only `codex update` or `claude update` inside the sandbox, after a confirmation.
- **The approval popup** (alerts on) is a copy of the mod in `openOverlay({kind: "window"})` with `props: {part: "approval"}`, placed after a transparent full-size copy measured the window. It answers through `sbx policy approval respond` and writes to agents with `hc send --if <state>`, only on a click.
- **Always ignore** is a panel preference (`data/docker-sbx/network.json`); Docker's approval queue and rules are unchanged.
- **Close after opening** (setting, on by default): the panel closes after a successful launch, and stays open on errors, warnings or questions.
- A row warns when a terminal on its machine has a parent on this computer or on another machine (`terminals()` `parent`).

## Built from
- `mods/docker-sbx/main.js` (view) and `ui.js`.
- `views/` (sandboxes, create, network, ports, agents, secrets, mcp, skills, settings, diagnostics, git, button, popup), mixed into the panel.
- `lib/` (pure, tested): sbx, hc, ssh, caps, model, lifecycle, external, agents, authprobe, sandboxenv, shortcut, toolbar, diagnose, redact, platform, create, paths, bulk, settings, policy, secrets, mcp, skills, wsform, credentials, netfilter, ports, agentversion, attention, popup, git.
- `herdr`: `exec`, `hc`, `readTextFile`, `writeTextFile` (layouts, on request), `shared`/`setShared`, `layouts`, `keys`, `knownAgents`, `spaces`, `agents`, `terminals`, `run` (`space.new`, `tab.new`, `agent.focus`, `pane.focus`), `openOverlay`, `cx.open_url`, `cx.write_to_clipboard`, `nextCommand`, `notify`, `localStorage`.
- Programs: `sbx`, `hc`, `ssh`, `git` (optional: skill previews and update checks, this computer's commit identity), `gh` (optional: which GitHub servers you are signed in to; sbx runs it for the token), `curl` (optional: agent kit versions).

## Watch out
- The desktop launch PATH may not contain `sbx` or `hc`. The installer records their paths in `data/docker-sbx/tools.json`.
- Herdr Core has no machine disable, so a stopped sandbox is shown as **Paused**, not as a Herdr machine. Its spaces return when it is started from the panel.
- Esc closes the panel, including while you type in the search box.
- Herdr restores a sandbox's terminals by itself when the machine reconnects after a restart. Those start before the panel's environment refresh and keep the old environment; sessions opened from the panel get Docker's.
- The agent kit, not the panel, decides what a new sandbox runs. A vendor self-update changes only that sandbox.

## Done when
- `herdr-app check` passes.
- The list matches `sbx ls`, and every machine shown matches `hc machine ls`.
- A stopped sandbox stays stopped with Herdr running.
