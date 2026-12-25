# Security

## Model
- **Your computer is trusted; sandboxes are not.** Herdr Desktop, this mod, `hc` and `sbx` run as you. Agents run inside Docker's microVMs, and their output, files and terminal titles are treated as data. Docker's microVM is the isolation boundary; Herdr is not an additional one.
- **Herdr mods are trusted code.** Like every Herdr mod, this one can run commands on your computer. Read the code before installing it.
- Registering a sandbox as a Herdr machine opens a two-way connection between your Herdr Core and the sandbox's. Your computer controls the sandbox, not the other way round. The panel warns when a sandbox terminal was started from a terminal on your computer with `hc run --on`.

## What the mod guarantees
- **Commands are argument lists** built from validated inputs (sandbox names, ports, addresses, paths). No shell strings are built from your data or a sandbox's output.
- **Secrets never pass through the mod.** Values are typed into sbx's own prompt in a terminal. Names, hosts and placeholders are the only secret data shown. Diagnostics redact tokens, keys, `Authorization` headers, private keys and home paths, and never include environment values. The mod never reads credential files.
- **Destructive or exposing steps ask first:** deleting a sandbox, stopping, forgetting a machine, `sbx setup ssh`, installing Herdr Core in a sandbox, adding a network allow rule, publishing a port on anything but 127.0.0.1, mounting a protected folder, updating an agent, and editing a layout.
- **"View site" runs outside the sandbox.** It opens the requested host in your own browser, with your network and your sign-ins, only when you click. The host name was chosen by whatever runs in the sandbox, so read it first. Only `http` or `https`, the host and the port are used, never a path.
- **GitHub access keeps the token out of the sandbox.** The sandbox holds a stand-in that is useless elsewhere; Docker's proxy swaps in the token only in requests to that server. The mod never sees the token: sbx runs `gh auth token` itself, asks you in a terminal, or reads your vault. Whatever the token may do, programs in the sandbox can do through the proxy, so use one with only the access they need.
- **Git settings are redacted before they are kept.** Passwords in addresses, authorization headers, shell credential helpers and token-like values are replaced as soon as they are read. A token variable in the sandbox that isn't one of Docker's stand-ins is reported by name only. The panel refuses to write a value that looks like a token into git settings.
- **Agents get messages only when you click.** The approval popup can ask a sandbox's agent about a request, or tell it that you allowed one. The text is a fixed sentence plus the host and port, and only a plain host name or address is ever included. It is sent only while the agent reports that it is running, so it can't end up in a shell or answer a question the agent is asking you.
- **No privilege escalation.** No sudo or administrator rights. The installer writes only under the Herdr app home.
- **No new access by default.** The mod never adds network rules, wildcards, mounts, SSH agent forwarding or socket forwarding on its own. "Always ignore" only hides requests in the panel; Docker's rules and queue are unchanged.
- **Network use:** `sbx` and `hc` reach the network. The mod itself only fetches Docker Hub's public tag list when you press "Check for updates" in Agents, and Herdr Core releases on Windows when you install Core in a sandbox.
- **Uninstall** never deletes sandboxes, machines, workspaces, credentials, agent histories or anything sbx stores.

## Reporting a vulnerability
Please use GitHub's private vulnerability reporting on this repository ("Security" → "Report a vulnerability") rather than a public issue.
