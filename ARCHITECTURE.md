# Architecture

**Principle: extend Herdr, don't recreate it.** Terminals, agents, layouts, clipboard, drag and drop, machines and agent status all come from Herdr Desktop and Herdr Core. This mod adds only Docker Sandbox management and the glue to Herdr machines.

## Shape
A **native Herdr Desktop mod** (gpui-kit JavaScript in `mods/docker-sbx/`) plus a **Node installer** (`install.mjs`), following `herdr-local-browser`. No background service, no native helper and no npm runtime dependencies: Herdr's `exec`/`hc` call the `sbx` and `hc` CLIs directly.

```
install.mjs                     install / upgrade / uninstall / --version (Node ≥ 22): receipt, backups,
                                data/docker-sbx/{tools.json, build.json}
mods/docker-sbx/
  mod.json                      title, place "none", dialog overlay 920 px, command-palette entry
  main.js                       the panel shell: header, section tabs, polling, confirmation dialog
  ui.js                         buttons, badges, chips, dots, spinner, cards, fields in Herdr's style
  sandbox.svg                   the button's glyph (tinted with the theme)
  views/*.js                    sections mixed into the panel: sandboxes, create, network, secrets,
                                mcp, skills, settings, diagnostics, ports, agents, git; button (props
                                {part: "button"} floating, {part: "toolbar"} in the tab bar); popup
                                (approval popup, {part: "approval"})
  lib/version.js                VERSION
  lib/create.js, paths.js, bulk.js, settings.js   create/duplicate/delete plans, mount checks, bulk ops (pure)
  lib/policy.js                 sbx policy: rules, log grouping, approvals, check               (pure)
  lib/secrets.js                sbx secret: list, argv (values never in argv), output cleaning  (pure)
  lib/git.js                    GitHub access plans, the in-sandbox git script, redacted settings (pure)
  lib/mcp.js                    sbx mcp: list, inspect (redacted), add/load/unload/rm argv      (pure)
  lib/skills.js                 sbx skills + git preview/ls-remote argv, sources.json           (pure)
  lib/toolbar.js                the button in personal layouts: tab-bar row or floating          (pure)
  lib/attention.js              network.json (ignore list, alerts) every copy reads; new-approval alerts (pure)
  lib/popup.js                  the approval popup: placement, which agent to write to, messages (pure)
  lib/wsform.js                 New sandbox path checks (tickets, auto paths)                 (pure)
  lib/credentials.js            missing agent credentials: sbx's warning, auth_mode, advice     (pure)
  lib/netfilter.js              ignore list, rule search, activity history                    (pure)
  lib/ports.js                  sbx port: parse, publish (loopback default), conflicts  (pure)
  lib/agentversion.js           kit digest ↔ Docker Hub tags, versions, vendor updaters (pure)
  lib/coreinstall.js            Windows hosts install Herdr Core in a sandbox themselves (pure)
  lib/sandboxenv.js             Docker environment for the sandbox's Herdr Core (pure)
  lib/authprobe.js              read-only sign-in probe script, parser, comparison    (pure)
  lib/shortcut.js               optional keys.json shortcut: add if free, remove by value     (pure)
  lib/platform.js               executable names, tool folders, paths, mounts, TIMEOUTS       (pure)
  lib/sbx.js                    sbx argv builders, parsers, error classification              (pure)
  lib/hc.js                     hc machine argv, parsers, sandbox ↔ machine matching         (pure)
  lib/ssh.js                    `ssh -G <n>.sbx` parsing: endpoint configured? forwarding?    (pure)
  lib/caps.js                   capabilities from `--help` text and versions                  (pure)
  lib/model.js                  rows (Docker state | registration | connection | sessions),
                                warnings, filters, sort, per-row actions                      (pure)
  lib/lifecycle.js              register / stop / start / restart / unregister / repair /
                                updateCore / forgetStale over injected deps                   (pure)
  lib/external.js               outside-change detection and cautious wording                (pure)
  lib/agents.js                 agent launch argv from Herdr's knownAgents, resume, reuse     (pure)
  lib/diagnose.js               diagnostic catalog (27 codes) and the redacted report         (pure)
  lib/redact.js                 secret and home-path masking, display cleaning                (pure)
test/                           node --test: unit + mocked integration (fake sbx/hc/ssh world)
```

## Layers
1. **CLI adapters** (`lib/sbx.js`, `lib/hc.js`, `lib/ssh.js`). Each operation is an argv array built from validated inputs. The parsers accept old and new output shapes and keep `raw`.
2. **Platform** (`lib/platform.js`). Executable names, tool folders, path rules and timeouts. Every branch is unit-tested for all three OSes.
3. **Capabilities** (`lib/caps.js`). Commands and flags come from the installed `--help` (e.g. `run --detach`, `--no-progress`, `machine add --install`, a future `machine disable`). Each feature degrades on its own, with a reason the panel shows.
4. **Model** (`lib/model.js`). Docker's lifecycle and Herdr's registration are kept apart. Herdr's connection and the sessions on the machine are kept apart. A running sandbox may not be registered, and a registered one may be stopped.
5. **Operations** (`lib/lifecycle.js`). Each user action is one async function over injected dependencies: `sbx`, `hc`, `ssh`, `sleep`, `now`, `progress`, `confirm`, `store`, `note`. Tests run the real code against a simulated world, including Core's redial waking a stopped sandbox. The functions return `{ok, level, text, diagnostic?, followUp?}`.
6. **UI** (`main.js` + `views/`). One gpui-kit view, opened from the palette (or the floating button) as a dialog overlay. Sections are mixins on the same class; their `InputState`s are created in `init` (Desktop refuses them in render). Every async action starts with `cx.spawn`, because a handler's `cx` is stale after an `await`.
   - It polls `sbx ls` and `hc machine ls` every 5 s while the window is visible, and reads `spaces()`, `agents()` and `terminals()` live.
   - Operations run in `cx.spawn` tasks. Starts are serialized.
   - Confirmations open a second copy of the same mod as a Herdr dialog (`openOverlay` with `props.confirm`). The answer comes back through `run("docker-sbx.answer-<id>-yes|no")` and the panel's `nextCommand()` loop.
   - Records of machines the panel removed for a stop live in the mod's `localStorage` (`managed`), so Start restores them exactly.
7. **Installer.** It copies the mod with a hash receipt and keeps backups. It records tool paths for short desktop PATHs and writes build metadata. It never touches sandboxes or machines. The only layout change it makes is on uninstall: it removes the mod's own button block, keeping a backup.
## Why not…
- **A standalone app:** it would duplicate Herdr (terminals, sessions, activity, browser).
- **A background daemon:** Core already keeps machines and terminals alive; a mod timer polls only while shown.
- **npm dependencies:** gpui-kit mods can't use Node APIs anyway; the installer needs only Node built-ins.

## Upstream dependencies and requests
- **Core 0.1.23 has no machine disable or suspend.** The mod forgets the machine on stop and re-adds it on start. This keeps the machine id and its Desktop spaces. A `hc machine disable/enable` in Core would make this simpler.
- **Cross-OS `hc machine add --install`:** on a **Windows** host it can't run. Core's first probe hangs in Windows OpenSSH when the sandbox has no Herdr Core. So the mod installs the official Linux build itself there (`lib/coreinstall.js`: host download from releases.herdr.dev, SHA-256 checked in the sandbox), then registers over standard SSH. Verified on Windows 11. macOS and Linux hosts use `--install`.
- **Desktop starts an agent in a login shell only when the argv equals its `run`.** For resume, the mod wraps the argv itself (`lib/agents.js loginShell`).
