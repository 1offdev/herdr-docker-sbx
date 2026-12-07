// Installing Herdr Core in a sandbox from a Windows host.
// Pure: no "herdr" import. The mod runs these argv arrays through exec().
//
// Evidence (Windows 11, OpenSSH for Windows 9.5):
// - On Windows, Herdr Core 0.1.23 first-time `hc machine add` of a sandbox without Herdr Core
//   fails with "unreachable: no answer within 20 s", with or without --install.
// - ssh -vvv of Core's own probe: the sandbox answers "herdr-core is not installed here" on stderr,
//   then Windows OpenSSH 9.5 hangs writing those 33 bytes to the stderr handle Core gave it
//   ("written 2641404887073 to efd 8"). Core never sees hc_missing, so it never installs.
// - With Herdr Core already in the sandbox nothing is written to stderr, and the standard SSH
//   `hc machine add` connects in under a second. `hc machine update` also works.
//
// So on a Windows host the mod puts the official Linux build there first, the same way Herdr's
// own installer does (manifest from releases.herdr.dev, SHA-256 check, ~/.local/bin/herdr-core,
// an `hc` link only when none exists), then runs the unchanged standard SSH registration.
// The sandbox needs no network access: the host downloads, `sbx cp` copies, and the checksum is
// verified inside the sandbox before anything is installed. macOS and Linux keep `--install`.

import { compareVersions } from "./hc.js";
import { validSandboxName } from "./sbx.js";

export const RELEASES = "https://releases.herdr.dev";
const SEMVER = /^\d+\.\d+\.\d+$/;
const SHA256 = /^[0-9a-f]{64}$/;

/** Only Windows hosts need the mod's own install; elsewhere `hc machine add --install` works. */
export const needsHostInstall = platform => platform === "win32";

/** "hc 0.1.23" / "0.1.23" → "0.1.23", or null. */
export function plainVersion(v) {
  const m = /^(?:hc\s+)?v?(\d+\.\d+\.\d+)\b/.exec(String(v ?? "").trim());
  return m ? m[1] : null;
}

/** `uname -m` → the release target, or null for anything Herdr doesn't publish. */
export function linuxTarget(machine) {
  const m = String(machine ?? "").trim();
  if (m === "x86_64" || m === "amd64") return "linux-x86_64";
  if (m === "aarch64" || m === "arm64") return "linux-aarch64";
  return null;
}

// Prints `arch=<uname -m>` and `core=<version|none>` (the same lookup Herdr Core's probe uses).
export const PROBE_SCRIPT = `p=$(command -v herdr-core 2>/dev/null) || p="$HOME/.local/bin/herdr-core"
printf 'arch=%s\\n' "$(uname -m)"
if [ -x "$p" ]; then printf 'core=%s\\n' "$("$p" --version 2>/dev/null | head -n 1)"; else echo core=none; fi`;

export const probeArgv = name => {
  if (!validSandboxName(name)) throw new Error("Not a valid sandbox name.");
  return ["exec", name, "sh", "-c", PROBE_SCRIPT];
};

/** Probe output → { arch, target, version } (version null when there is no core). */
export function parseProbe(text) {
  const kv = {};
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const i = line.indexOf("=");
    if (i > 0) kv[line.slice(0, i)] = line.slice(i + 1).trim();
  }
  const arch = kv.arch ?? null;
  return { arch, target: linuxTarget(arch), version: kv.core && kv.core !== "none" ? plainVersion(kv.core) ?? "unknown" : null };
}

/** What to do with the sandbox's core before `hc machine add`: "none" | "install" | "update". */
export function coreAction(probe, localVersion) {
  if (!probe?.version) return "install";
  const local = plainVersion(localVersion);
  if (probe.version === "unknown" || (local && compareVersions(probe.version, local) === -1)) return "update";
  return "none";
}

export function manifestUrl(version) {
  const v = plainVersion(version);
  if (!v) throw new Error("Unknown Herdr Core version.");
  return `${RELEASES}/core/${v}/manifest.json`;
}

/**
 * The manifest's entry for one target, accepted only if it is exactly what Herdr publishes:
 * the same version, an https URL under releases.herdr.dev/core/<version>/, a 64-hex SHA-256.
 */
export function pickRelease(text, version, target) {
  const v = plainVersion(version);
  let m;
  try { m = JSON.parse(String(text ?? "")); } catch { return { error: "The release list from releases.herdr.dev isn't valid JSON." }; }
  if (!v || m?.version !== v) return { error: `releases.herdr.dev has no Herdr Core ${v ?? "of this version"}.` };
  const t = m.targets?.[target];
  const want = `${RELEASES}/core/${v}/herdr-core-${target}.tar.gz`;
  if (!t || t.url !== want) return { error: `releases.herdr.dev has no Herdr Core ${v} for ${target}.` };
  if (typeof t.sha256 !== "string" || !SHA256.test(t.sha256)) return { error: "The release list has no valid checksum." };
  return { url: t.url, sha256: t.sha256, file: `herdr-core-${v}-${target}.tar.gz` };
}

/** curl.exe (built into Windows 10 and later), https only, bounded, failing on HTTP errors. */
export const downloadArgv = (url, file) => {
  if (!url.startsWith(`${RELEASES}/core/`)) throw new Error("Only Herdr's release server is used.");
  return ["-fsSL", "--proto", "=https", "--retry", "2", "--connect-timeout", "10", "--max-time", "120", "--create-dirs", "-o", file, url];
};

/** A per-attempt path in the sandbox's /tmp (sbx cp from Windows makes it root-owned). */
export const sandboxTemp = nonce => {
  if (!/^[a-z0-9]{6,32}$/.test(String(nonce))) throw new Error("Bad nonce.");
  return `/tmp/hds-core-${nonce}.tar.gz`;
};

export const copyArgv = (hostFile, name, dest) => {
  if (!validSandboxName(name)) throw new Error("Not a valid sandbox name.");
  return ["cp", hostFile, `${name}:${dest}`];
};

// Runs as the sandbox's own user. $1 = expected SHA-256, $2 = the copied archive.
// Verifies before extracting, stages, checks the binary runs, then swaps it in like Herdr's installer.
export const INSTALL_SCRIPT = `set -eu
sum=$1; src=$2
[ "$(sha256sum "$src" | cut -d' ' -f1)" = "$sum" ] || { echo "checksum mismatch" >&2; exit 3; }
d=$(mktemp -d); trap 'rm -rf "$d"' EXIT
tar -xzf "$src" -C "$d" herdr-core
bin="$HOME/.local/bin"; mkdir -p "$bin"
cp "$d/herdr-core" "$bin/herdr-core.new"; chmod 755 "$bin/herdr-core.new"
"$bin/herdr-core.new" --version >/dev/null 2>&1 || { rm -f "$bin/herdr-core.new"; echo "the downloaded Herdr Core does not run here" >&2; exit 4; }
mv -f "$bin/herdr-core.new" "$bin/herdr-core"
command -v hc >/dev/null 2>&1 || [ -e "$bin/hc" ] || ln -s herdr-core "$bin/hc"
"$bin/herdr-core" --version | head -n 1`;

export const installArgv = (name, sha256, dest) => {
  if (!validSandboxName(name)) throw new Error("Not a valid sandbox name.");
  if (!SHA256.test(sha256)) throw new Error("Bad checksum.");
  if (!/^\/tmp\/hds-core-[a-z0-9]{6,32}\.tar\.gz$/.test(dest)) throw new Error("Bad path.");
  return ["exec", name, "sh", "-c", INSTALL_SCRIPT, "hds-core", sha256, dest];
};

/** Removes only the copied archive (root-owned after sbx cp from Windows). */
export const cleanupArgv = (name, dest) => {
  if (!validSandboxName(name)) throw new Error("Not a valid sandbox name.");
  if (!/^\/tmp\/hds-core-[a-z0-9]{6,32}\.tar\.gz$/.test(dest)) throw new Error("Bad path.");
  return ["exec", "-u", "root", name, "rm", "-f", "--", dest];
};

/** Host cache path for a download, under the mod's data folder, with Windows separators. */
export function hostCachePath(appHome, file, platform) {
  const base = String(appHome ?? "").replace(/[\\/]+$/, "");
  const p = `${base}/data/docker-sbx/core/${file}`;
  return platform === "win32" ? p.replace(/\//g, "\\") : p;
}
