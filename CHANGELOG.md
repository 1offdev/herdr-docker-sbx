# Changelog

## 0.5.0 (2026-12-25)
**New: GitHub access for a sandbox, on github.com or your own GitHub Enterprise Server.** Open a sandbox's details and choose **Git and GitHub…**, or pick a server under **Git and GitHub** when creating or duplicating a sandbox.
- It offers the servers this computer's GitHub CLI (`gh`) is signed in to. sbx asks `gh` for the token when it needs it, so there is no copy to renew. You can also type a token into sbx's own prompt in a terminal, or use a 1Password or AWS reference.
- The sandbox never holds the token. It sends a stand-in, and Docker's proxy puts the token into requests to that server only.
- For an Enterprise Server the panel also adds the network rule for that host (after you confirm) and signs in both `git` and `gh` inside the sandbox.
- Repositories cloned with SSH addresses (`git@server:…`) can use HTTPS inside the sandbox. The project's own files aren't changed.
- **Test** signs in from inside the sandbox and says what works. **Remove…** takes the access out again.

**New: git settings of a sandbox.**
- A sandbox's details show its GitHub servers, the name and email on commits, and its git settings. Tokens and passwords are never shown, including ones inside addresses or headers.
- Set the name and email for commits (or copy this computer's), and add, change or remove git settings inside the sandbox. Your own git settings and the project's don't change.
- Opening the details never starts a stopped sandbox.

**Fixed:**
- Secrets: a custom secret whose placeholder contains `+`, `/` or `=` can be removed from the panel.
- Secrets: a custom secret that comes from a command says so, instead of showing the command's text.

## 0.4.5 (2026-12-25)
**New: answer network approvals right in the notification.** With **Notification** on (Network › Approvals), a new request opens a small window at the bottom right with the same choices as the Approvals tab:
- **Allow…** asks once more in the window, then allows that host and port for that sandbox only.
- **Dismiss** keeps it blocked. Docker asks again the next time the sandbox tries.
- **Always ignore…** stops asking, for this sandbox, every sandbox or the whole domain. It stays blocked, and you can undo it in Network › Approvals › Ignore list.

- **View site** opens the destination in your browser on this computer, so you can look at it before deciding. The sandbox stays blocked.

**New: talk to the agent about a request.**
- **Ask what it's for** sends the agent in that sandbox a message asking what the request is for and whether it needs it. The answer appears in the agent's terminal; **Show agent** takes you there.
- **Tell … it was allowed**, when you choose Allow, tells the agent to try again. The window remembers whether you want this.
- With several agents in the sandbox you choose which one. An agent that is waiting for your answer to a question of its own is never written to.

The window never takes the keyboard, steps through several requests, and stays until you answer or close it. Closing it leaves the request in Network › Approvals, which works as before.

**Changed:** the ignore list and the alert switches are saved change by change, so the panel and the window can't undo each other's changes.

## 0.4.4 (2026-12-16)
**New: disk sizes for new sandboxes and copies** (macOS and Linux). New sandbox and Duplicate have an optional **Disks** row:
- **Disk:** the sandbox's own files, 20g by default (`DOCKER_SANDBOXES_ROOT_SIZE`).
- **Docker disk:** images, containers and volumes of Docker inside the sandbox (`/var/lib/docker`), 10g by default or your `sandbox.disk.dockerVolume` setting (`DOCKER_SANDBOXES_DOCKER_SIZE`).
- Empty fields keep sbx's defaults. Sizes are set only when a sandbox is created; sbx can't resize an existing one.
- On Windows the row shows the PowerShell equivalent for now.

**Duplicate says more about what isn't copied.**
- Disk sizes: sbx doesn't report them, so set them in the form.
- Docker inside the sandbox (images, containers, volumes): not copied, even with the filesystem snapshot. The copy starts with an empty Docker disk.

## 0.4.3 (2026-12-12)
**Fixed: New sandbox and Duplicate stuck on "Checking…".** Since 0.4.0, **Review and create** never got past checking the folders, so no sandbox could be created from the panel. Two parts of the panel used the same internal name, so the folder check failed. An unexpected error now ends with a message instead of a spinner that never stops.

**New: a missing workspace folder is created for you.** If a folder you entered doesn't exist yet, the review lists it, and **Create** makes it (empty) on this computer before creating the sandbox. Protected locations are still refused. **Create folder…** next to the field still works if you want the folder first.

**Network approval alerts are easier to find.** The **Sound** and **Notification** switches are now also at the top of Network › Approvals. They're the same settings as in Settings & diagnostics › Network approval alerts.

**README:** Quick install has its own Windows PowerShell commands (`npx.cmd`) under each install and uninstall command, each with its own copy button.

## 0.4.2 (2026-12-10)
**Fixed: Add to Herdr for sandboxes with capital letters or long names.** Docker allows sandbox names up to 63 characters with capitals (for example `claude-My-App-Demo`). Herdr only accepts machine names of up to 32 lowercase characters, so adding such a sandbox failed with an invalid-name error.
- The Herdr machine now gets a name Herdr accepts. Capitals are lowercased (`claude-my-app-demo`). A name that is still too long, or already used by another machine, is shortened and gets a short tag.
- The machine still connects to the sandbox by its exact name (`claude-My-App-Demo.sbx`), which is also how the panel matches it.

## 0.4.1 (2026-12-09)
**Fixed: the button's count.** The Docker Sandboxes button could show 9+ when one approval, or none, was waiting, and corrected itself when you opened Network.
- Cause: Herdr keeps a mod's storage separately for each place the mod is shown. The buttons couldn't read the panel's **Always ignore** list, so they counted ignored requests too. Those stay in Docker's queue until dismissed.
- The ignore list now lives in a file every copy reads (`data/docker-sbx/network.json` in Herdr's folder). Your existing list moves there the first time you open the panel after upgrading.
- The badge shows the exact number instead of stopping at 9+.

**New: network approval alerts** (Settings › Network approval alerts, both off by default).
- **Play a sound:** Herdr's "needs you" sound when a new approval waits. Silent while Herdr's sounds are off.
- **Show a notification:** names the destination and sandbox; click it to open the panel on Network › Approvals.
- Only new requests alert, once each, however many windows are open. Ignored requests never alert. While alerts are on, the button checks every 15 s, even when it's hidden or the window isn't shown.
- **Try it** plays the sound and shows an example notification.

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
