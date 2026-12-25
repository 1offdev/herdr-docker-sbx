// Platform helpers shared by the mod and the installer. Pure: the platform,
// environment and path functions are parameters, so tests cover every OS
// from any OS. Platform names are Node's: "darwin", "linux", "win32".
// Herdr's window() reports "macos" | "linux" | "windows"; nodePlatform() maps it.

export const PLATFORMS = ["darwin", "linux", "win32"];

export function nodePlatform(name) {
  return { macos: "darwin", windows: "win32", linux: "linux", darwin: "darwin", win32: "win32" }[name] ?? null;
}

export function executableName(base, platform) {
  return platform === "win32" && !/\.exe$/i.test(base) ? base + ".exe" : base;
}

// Where the host tools usually live when a desktop launch has a short PATH.
export function toolFolders(platform, env, home, join) {
  if (platform === "win32") {
    const local = env.LOCALAPPDATA || join(home, "AppData", "Local");
    const programs = join(local, "Programs");
    const system = env.SystemRoot || env.windir || "C:\\Windows";
    return [join(programs, "herdr-app"), join(programs, "herdr-core"), join(local, "DockerSandboxes", "bin"),
      join(system, "System32", "OpenSSH"), join(env.ProgramFiles || "C:\\Program Files", "GitHub CLI")];
  }
  if (platform === "darwin") {
    return [join(home, ".local", "bin"), join(home, ".docker", "bin"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"];
  }
  return [join(home, ".local", "bin"), join(home, ".docker", "bin"), "/usr/local/bin", "/usr/bin"];
}

// The tools the mod runs. "hc" also answers as "herdr-core".
export const TOOLS = ["sbx", "hc", "herdr-app", "ssh"];

export const isWindowsPath = p => /^(?:[A-Za-z]:[\\/]|\\\\)/.test(p);
export const isAbsolutePath = (p, platform) =>
  typeof p === "string" && (platform === "win32" ? isWindowsPath(p) : p.startsWith("/"));

// Windows device names that sbx refuses as sandbox names on Windows.
const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])$/i;
export const windowsReservedName = name => WINDOWS_RESERVED.test(String(name ?? "").split(".")[0]);

/**
 * `sbx ls --json` mounts are "HOST:GUEST" with an optional ":ro". Host paths on
 * Windows contain a drive colon ("C:\\x:/c/x"), so split at the guest path,
 * which is always absolute POSIX inside the Linux sandbox.
 */
export function parseMount(spec) {
  const s = String(spec ?? "");
  const m = /^(.+?):(\/[^:]*)(?::(ro|rw))?$/.exec(s);
  if (!m) return null;
  return { host: m[1], guest: m[2], readOnly: m[3] === "ro" };
}

/** Paths shown to people or passed as folders: no control characters, absolute. */
export function safeFolder(path, platform) {
  if (typeof path !== "string" || !path || /[\x00-\x1f\x7f]/.test(path)) return null;
  return isAbsolutePath(path, platform) ? path : null;
}

// Bounded timeouts (ms) for each kind of call. Herdr caps exec at 600 000.
export const TIMEOUTS = {
  list: 15_000,       // sbx ls, hc machine ls
  info: 30_000,       // version, help, diagnose, ssh -G
  stop: 120_000,
  start: 240_000,     // sbx run --detach (boots a microVM)
  setupSsh: 60_000,
  machineAdd: 150_000, // dial + optional hc copy
  machineRm: 30_000,
  machineUpdate: 150_000,
  download: 150_000,    // curl.exe of a Herdr Core release (Windows)
  verifyState: 120_000, // polling until ls shows the wanted state
  connect: 90_000,      // waiting for a machine to report connected
  watch: 90_000,        // watching for an unintended restart after a stop
};
