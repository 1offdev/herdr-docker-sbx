// GitHub access and git settings: plans, reading without secrets, and the in-sandbox script itself.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as G from "../mods/docker-sbx/lib/git.js";
import { parseSecrets, removeSecretArgv } from "../mods/docker-sbx/lib/secrets.js";

const HOST = "github.example.com", BOX = "hds-test-a";
const TOKEN = `ghp_${"a1B2".repeat(9)}`;                                   // made up
const STANDIN = "sbx-gh-Ab12Cd34Ef56Gh78", MARKER = "sbx-cs-0123456789abcdef-ghes1";
const BASIC = Buffer.from(`x-access-token:${MARKER}`).toString("base64");  // a stand-in made by hand
const custom = (o = {}) => ({ scope: BOX, targets: [HOST], headers: ["Authorization"], placeholder: STANDIN, secret: "***", ...o });
const secretsOf = (customs = [], services = []) => parseSecrets(JSON.stringify({ secrets: services, custom_secrets: customs })).secrets;
const ghCustom = o => custom({ kind: "command", source: `/usr/bin/gh auth token --hostname ${HOST}`, refresh: "55m", ...o });
const probe = (config, head = "") => `hds_git=1\ngit=git version 2.47.3\ngh=gh version 2.108.0\n${head}config-begin\n${config.map(([s, o, k, v]) => `${s}\nfile:${o}\n${k}${v === null ? "" : `\x1e${v.replaceAll("\n", "\x1e")}`}\n`).join("")}\nconfig-end\nend=ok\n`;
const HOME = "/home/agent/.gitconfig";

test("host names: pasted addresses are accepted, ports and odd input are refused", () => {
  for (const [i, o] of [["GitHub.Example.com", HOST], ["https://github.example.com/org/repo.git", HOST], ["git@github.example.com:org/repo.git", HOST], ["ssh://git@github.example.com/org/repo", HOST], ["www.github.com", "github.com"], ["api.github.com", "github.com"]]) assert.equal(G.checkGithubHost(i).host, o, i);
  assert.match(G.checkGithubHost("https://github.example.com:8443/x").error, /port/);
  assert.match(G.checkGithubHost("octo.ghe.com").error, /ghe\.com/);
  for (const bad of ["", "localhost", "--global", "a b.com", "github.example.com;id", "$(id).com", "-x.com", "x..com"]) assert.ok(G.checkGithubHost(bad).error, bad);
});

test("gh accounts: JSON and the older text form, names only", () => {
  const json = JSON.stringify({ hosts: { [HOST]: [{ host: HOST, login: "octo-corp", active: true, state: "success", tokenSource: "keyring", token: TOKEN }], "github.com": [{ login: "octo", active: true, state: "success" }, { login: "octo-two", active: false, state: "error" }] } });
  const a = G.parseGhAccounts(json);
  assert.deepEqual(a.map(x => [x.host, x.user, x.active, x.ok]), [["github.com", "octo", true, true], ["github.com", "octo-two", false, false], [HOST, "octo-corp", true, true]]);
  assert.doesNotMatch(JSON.stringify(a), /ghp_/);
  const text = `github.com\n  ✓ Logged in to github.com account octo (keyring)\n  - Active account: true\n  - Token: gho_****\n\n  ✓ Logged in to github.com account octo-two (keyring)\n  - Active account: false\n${HOST}\n  ✓ Logged in to ${HOST} as octo-corp (/home/x/hosts.yml)\n`;
  assert.deepEqual(G.parseGhAccounts("", text).map(x => [x.host, x.user, x.active]), [["github.com", "octo", true], ["github.com", "octo-two", false], [HOST, "octo-corp", true]]);
  assert.deepEqual(G.parseGhAccounts("You are not logged into any GitHub hosts."), []);
});

test("the token command: gh's full path only where it needs no quoting, on every OS", () => {
  const c = o => G.ghTokenCommand({ host: HOST, ...o });
  assert.equal(c({ gh: "/opt/homebrew/bin/gh", platform: "darwin" }), `/opt/homebrew/bin/gh auth token --hostname ${HOST}`);
  assert.equal(c({ gh: "/usr/bin/gh", platform: "linux", user: "octo-corp" }), `/usr/bin/gh auth token --hostname ${HOST} --user octo-corp`);
  assert.equal(c({ gh: "/Users/a b/bin/gh", platform: "darwin" }), `gh auth token --hostname ${HOST}`);
  assert.equal(c({ gh: "C:\\Program Files\\GitHub CLI\\gh.exe", platform: "win32" }), `gh auth token --hostname ${HOST}`);
  assert.equal(c({ gh: "/bin/x;id", platform: "linux" }), `gh auth token --hostname ${HOST}`);
  assert.throws(() => c({ host: "x;id" }));
  assert.throws(() => c({ user: "a b" }));
});

test("github.com access uses Docker's github service", () => {
  const p = G.planAccess({ host: "github.com", sandbox: BOX, source: "gh", gh: "/usr/bin/gh", platform: "linux" }, { allowed: true });
  assert.deepEqual(p.secret, ["--no-input", "secret", "set", "github", "--sandbox", BOX, "--command", "/usr/bin/gh auth token --hostname github.com"]);
  assert.equal(p.network, null);
  const typed = G.planAccess({ host: "github.com", sandbox: BOX, scope: "global", source: "prompt" }, { allowed: true });
  assert.deepEqual(typed.secret, ["secret", "set", "github"]); // sbx asks for the value itself
  const again = G.planAccess({ host: "github.com", sandbox: BOX, source: "gh", platform: "linux" }, { secrets: secretsOf([], [{ scope: BOX, type: "service", name: "github" }]), allowed: true });
  assert.ok(again.replaces && again.secret.includes("--force"));
});

test("an enterprise server: one custom secret with a stand-in, and a network rule only when blocked", () => {
  const o = { host: HOST, sandbox: BOX, source: "gh", gh: "/usr/bin/gh", platform: "linux" };
  const p = G.planAccess(o, { allowed: false });
  assert.deepEqual(p.secret, ["--no-input", "secret", "set-custom", "--sandbox", BOX, "--host", HOST, "--header", "Authorization", "--placeholder", "sbx-gh-{rand}", "--refresh", "55m", "--command", `/usr/bin/gh auth token --hostname ${HOST}`]);
  assert.ok(p.network.includes(`${HOST}:443`) && p.network.includes(BOX) && p.network.includes("allow"));
  assert.match(p.summary.join("\n"), /blocked now/);
  assert.equal(G.planAccess(o, { allowed: true }).network, null);
  assert.equal(G.planAccess(o, { allowed: null }).network, null);
  // A second setup updates this panel's own secret; one made by hand for the same host is left alone.
  const both = secretsOf([custom({ placeholder: BASIC }), ghCustom()]);
  assert.equal(G.planAccess(o, { secrets: both }).secret[10], STANDIN);
  const hand = G.planAccess(o, { secrets: secretsOf([custom({ placeholder: BASIC })]) });
  assert.equal(hand.secret[10], "sbx-gh-{rand}");
  assert.equal(hand.replaces, false);
  assert.ok(!G.planAccess({ ...o, scope: "global" }, {}).secret.includes("--sandbox"));
});

test("access plans refuse bad input and never carry a token", () => {
  const e = o => G.planAccess({ host: HOST, sandbox: BOX, source: "gh", ...o }, {}).errors.length;
  assert.ok(e({ host: "x" }) && e({ sandbox: "--all" }) && e({ source: "value" }) && e({ user: "a;b" }) && e({ source: "ref", ref: "cat /etc/passwd" }));
  assert.equal(e({ source: "ref", ref: "op://Work/GitHub/token" }), 0);
  const p = G.planAccess({ host: HOST, sandbox: BOX, source: "prompt", token: TOKEN, value: TOKEN }, {});
  assert.doesNotMatch(JSON.stringify(p), /ghp_/);
});

test("a stand-in made by hand (base64 of user:marker) is recognized as git only, and can be removed", () => {
  assert.deepEqual(G.basicStandin(BASIC), { user: "x-access-token", marker: MARKER });
  assert.equal(G.basicStandin(STANDIN), null);
  const secrets = secretsOf([custom({ placeholder: BASIC })]);
  assert.ok(G.knownStandins(secrets).has(BASIC) && G.knownStandins(secrets).has(MARKER));
  assert.deepEqual(G.githubHosts({ secrets, sandbox: BOX }), ["github.com", HOST]);
  assert.deepEqual(G.githubHosts({ secrets, sandbox: "hds-test-b" }), ["github.com"]);
  const git = G.parseGit(probe([["global", HOME, `http.https://${HOST}/.extraheader`, `Authorization: Basic ${BASIC}`]]), G.knownStandins(secrets));
  const a = G.hostAccess({ host: HOST, sandbox: BOX, secrets, git, allowed: true });
  assert.equal(a.level, "success");
  assert.match(a.title, /git is set up; gh isn't/);
  assert.match(a.lines.join(" "), /works for git, not for gh/);
  assert.equal(a.canFinish, false);
  assert.ok(removeSecretArgv(secrets[0]).includes(BASIC));
});

test("git settings are redacted: tokens in addresses, headers, helpers and token keys", () => {
  const st = G.knownStandins(secretsOf([ghCustom()]));
  const rows = [
    ["remote.origin.url", `https://octo:${TOKEN}@${HOST}/o/r.git`], ["remote.up.url", `https://${TOKEN}@github.com/o/r.git`], [`url.https://x-access-token:hunter2hunter2@${HOST}/.insteadof`, `https://${HOST}/`],
    [`http.https://${HOST}/.extraheader`, `Authorization: Basic ${Buffer.from(`x:${TOKEN}`).toString("base64")}`], ["http.extraheader", "X-Api-Key: hunter2hunter2"], ["credential.helper", "!f() { echo password=hunter2hunter2; }; f"],
    ["github.token", "hunter2hunter2"], ["sendemail.smtppass", "hunter2hunter2"], ["foo.apikey", "hunter2hunter2"], ["alias.x", `!curl -H "Authorization: token ${TOKEN}"`],
  ];
  const g = G.parseGit(probe(rows.map(([k, v]) => ["global", HOME, k, v])), st), all = JSON.stringify(g);
  assert.equal(g.entries.length, rows.length);
  assert.doesNotMatch(all, /ghp_a1|hunter2/);
  assert.ok(!all.includes(Buffer.from(`x:${TOKEN}`).toString("base64").slice(0, 20)));
  const plain = G.parseGit(probe([["global", HOME, "pull.rebase", "true"], ["local", ".git/config", "remote.origin.url", `git@${HOST}:o/r.git`], ["global", HOME, "alias.lg", "log --graph\n--oneline"], ["global", HOME, "core.bare", null], ["global", HOME, "credential.helper", "!/usr/bin/gh auth git-credential"]]));
  assert.deepEqual(plain.entries.map(e => e.value), ["true", `git@${HOST}:o/r.git`, "log --graph\n--oneline", null, "!/usr/bin/gh auth git-credential"]);
  assert.deepEqual(G.projectRemotes(plain), [{ remote: "origin", host: HOST, ssh: true }]);
});

test("a token variable that isn't a stand-in is a warning without its value", () => {
  const g = G.parseGit(probe([], `token.GH_TOKEN=docker\ntoken.GH_ENTERPRISE_TOKEN=standin ${STANDIN}\ntoken.GITHUB_TOKEN=set\n`));
  const l = G.tokenLines(g);
  assert.deepEqual(l.map(x => x.level), ["info", "info", "warning"]);
  assert.match(l[2].text, /GITHUB_TOKEN holds something/);
});

test("host state: what is missing decides whether setup can be finished", () => {
  const secrets = secretsOf([ghCustom()]), st = G.knownStandins(secrets);
  const at = (git, allowed = true, s = secrets) => G.hostAccess({ host: HOST, sandbox: BOX, secrets: s, git, allowed });
  const none = at(G.parseGit(probe([]), st), false);
  assert.deepEqual([none.needs, none.canFinish, none.level], [["network", "git", "gh"], true, "warning"]);
  const helper = [["global", HOME, `credential.https://${HOST}.helper`, ""], ["global", HOME, `credential.https://${HOST}.helper`, `!f() { echo password=${STANDIN}; }; f`]];
  const done = at(G.parseGit(probe(helper, `gh.host.${HOST}=yes\ngh.user.${HOST}=octo-corp\ngh.token.${HOST}=standin ${STANDIN}\n`), st));
  assert.deepEqual([done.needs, done.level, done.title], [[], "success", "git and gh are set up."]);
  assert.match(done.lines[0], /this computer's GitHub CLI, for this sandbox only/);
  assert.equal(at(null).title, "Token stored.");                      // stopped: nothing is claimed about the inside
  assert.equal(at(null).level, "info");
  assert.equal(at(null).canFinish, false);
  assert.match(at(G.parseGit(probe([]), st), true, []).title, /No token/);
  // The stand-in of a secret that was removed is not a working sign-in.
  assert.ok(at(G.parseGit(probe([["global", HOME, `http.https://${HOST}/.extraheader`, "Authorization: Basic Zm9vOmJhcmJhcmJhcg=="]]), st)).needs.includes("git"));
  assert.equal(G.hostAccess({ host: HOST, sandbox: BOX, secrets, allowed: true, refused: true }).level, "error");
  assert.match(G.hostAccess({ host: HOST, sandbox: BOX, secrets, allowed: false, refused: true }).title, /network is blocked/);
  const com = o => G.hostAccess({ host: "github.com", sandbox: BOX, ...o });
  assert.match(com({}).title, /public repositories only/);
  assert.equal(com({ secrets: secretsOf([], [{ scope: "(global)", type: "service", name: "github" }]), allowed: true }).level, "success");
});

test("identity: the project's own settings win over the sandbox's, as in git", () => {
  const id = G.identityOf(G.parseGit(probe([["global", HOME, "user.name", "Octo Dev"], ["global", HOME, "user.email", "octo@example.com"], ["local", ".git/config", "user.name", "Repo Local"]])));
  assert.deepEqual([id.name.value, id.name.project, id.email.value, id.email.project], ["Repo Local", true, "octo@example.com", false]);
  assert.equal(G.checkIdentity("Octo Dev", "octo@example.com"), null);
  for (const [n, e] of [["", "a@b"], ["x", ""], ["a<b", "a@b"], ["x", "nope"], ["x\ny", "a@b"]]) assert.ok(G.checkIdentity(n, e), `${n}|${e}`);
});

test("changing a setting: argv only, no tokens, no Docker-managed or repeated keys", () => {
  assert.deepEqual(G.setSettingArgv(BOX, " pull.rebase ", " true "), ["--no-input", "exec", BOX, "git", "config", "--global", "--replace-all", "--", "pull.rebase", "true"]);
  assert.deepEqual(G.unsetSettingArgv(BOX, "pull.rebase").slice(-3), ["--unset-all", "--", "pull.rebase"]);
  assert.equal(G.checkSetting("alias.lg", "-weird $(id); value"), null);
  for (const [k, v] of [["pull", "x"], ["--global", "x"], ["a b", "x"], ["safe.directory", "*"], ["include.path", "/x"], ["pull.rebase", ""], ["pull.rebase", "a\nb"]]) assert.ok(G.checkSetting(k, v), `${k}=${v}`);
  for (const [k, v] of [["github.token", TOKEN], ["alias.x", TOKEN], ["remote.origin.url", `https://x:${TOKEN}@${HOST}/r`], ["credential.helper", "!echo password=hunter2"], [`url.https://x:hunter2hunter2@${HOST}/.insteadof`, "x"]]) assert.match(G.checkSetting(k, v), /password or token/, k);
  const twice = G.parseGit(probe([["global", HOME, "remote.pushdefault", "a"], ["global", HOME, "remote.pushdefault", "b"]]));
  assert.match(G.checkSetting("remote.pushDefault", "c", twice), /several values/);
  assert.throws(() => G.setSettingArgv("--all", "pull.rebase", "true"));
  assert.throws(() => G.gitArgv("x y", "probe", "/"));
});

test("results in plain words: refused token, blocked host, SSH remote", () => {
  const d = t => G.describeSetup(HOST, null, G.parseGitResult(`${t}\nend=ok\n`), BOX);
  assert.deepEqual(d("test.api=200\ntest.login=octo-corp\ntest.basic=200\ntest.gh=ok\ntest.git=ok origin"), { ok: true, level: "success", lines: [`${BOX} is signed in to ${HOST} as octo-corp.`, "git can read the project's remote \"origin\".", "gh works."], warnings: [] });
  assert.match(d("test.api=401\ntest.gh=failed").lines[0], /refused the token/);
  assert.match(d("test.api=403\ntest.blocked=yes").lines[0], /network rules block/);
  assert.match(d("test.api=000\ntest.error=curl: (60) SSL certificate problem").lines[0], /certificate/);
  assert.equal(d("test.api=200\ntest.basic=200\ntest.gh=ok\ntest.git=ssh origin").level, "warning");
  const s = G.describeSetup(HOST, G.parseGitResult(`setup.git=ok\nsetup.gh=failed: error validating token ${TOKEN}\nend=ok`), null, BOX);
  assert.equal(s.level, "warning");
  assert.doesNotMatch(s.lines.join(" "), /ghp_/);
});

// ---- the script itself, in a throwaway home folder ------------------------------------------------

const canRun = process.platform !== "win32" && spawnSync("bash", ["-c", "git config --list --show-scope --show-origin >/dev/null"]).status === 0;
test("the in-sandbox script: setup is repeatable, reading shows no secret, remove takes it out", { skip: canRun ? false : "needs bash and git 2.26" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "hds-git-"));
  try {
    const home = join(dir, "home"), bin = join(dir, "bin"), proj = join(dir, "proj");
    for (const d of [home, bin, proj]) mkdirSync(d);
    // Stand-ins for gh and ssh-add: gh keeps what it is given, like the real one with --insecure-storage.
    writeFileSync(join(bin, "gh"), `#!/bin/bash\ncase "$1 $2" in\n"--version ") echo "gh version 2.108.0 (test)";;\n"auth login") mkdir -p "$HOME/.config/gh"; printf '%s:\\n    user: octo-corp\\n    oauth_token: %s\\n' "$4" "$(cat)" > "$HOME/.config/gh/hosts.yml";;\n"auth logout") echo '{}' > "$HOME/.config/gh/hosts.yml";;\nesac\n`);
    writeFileSync(join(bin, "ssh-add"), "#!/bin/bash\nexit 1\n");
    writeFileSync(join(bin, "timeout"), "#!/bin/bash\nshift\nexec \"$@\"\n");
    for (const f of ["gh", "ssh-add", "timeout"]) chmodSync(join(bin, f), 0o755);
    const env = { PATH: `${bin}:${process.env.PATH}`, HOME: home, GIT_CONFIG_NOSYSTEM: "1", GH_TOKEN: "gho_sbxproxymanaged000000000000000000000", GITHUB_TOKEN: TOKEN };
    const sh = (mode, ...args) => execFileSync("bash", ["-c", G.GIT_SCRIPT, "hds-git", mode, proj, ...args], { env, encoding: "utf8" });
    const git = (...a) => execFileSync("git", a, { env, cwd: proj, encoding: "utf8" });
    git("init", "-q"); git("remote", "add", "origin", `git@${HOST}:o/r.git`); git("remote", "add", "leaky", `https://octo:${TOKEN}@${HOST}/o/r.git`);
    git("config", "--local", "alias.lg", "log --graph\n--oneline");
    const secrets = secretsOf([ghCustom()]), st = G.knownStandins(secrets), read = () => G.parseGit(sh("probe", ...st.keys()), st);

    for (let i = 0; i < 2; i++) assert.deepEqual(G.parseGitResult(sh("setup", HOST, STANDIN, "auto")), { hds_git: "1", "setup.git": "ok", "setup.gh": "ok", "setup.ssh": "ok", end: "ok", complete: true });
    const g = read();
    assert.ok(g.complete);
    assert.equal(g.entries.find(e => e.key === "alias.lg").value, "log --graph\n--oneline");
    assert.equal(g.entries.filter(e => e.key === `credential.https://${HOST}.helper`).length, 2, "not doubled by the second run");
    assert.deepEqual(g.tokens, { GH_TOKEN: { kind: "docker" }, GITHUB_TOKEN: { kind: "set" } });
    assert.deepEqual(g.ghHosts[HOST], { user: "octo-corp", token: { kind: "standin", placeholder: STANDIN } });
    assert.doesNotMatch(JSON.stringify(g), /ghp_/);
    assert.equal(G.hostAccess({ host: HOST, sandbox: BOX, secrets, git: g, allowed: true }).title, "git and gh are set up.");
    // git really gets the stand-in from the helper, and the SSH address is rewritten.
    assert.match(execFileSync("git", ["credential", "fill"], { env, cwd: proj, input: `protocol=https\nhost=${HOST}\n\n`, encoding: "utf8" }), new RegExp(`password=${STANDIN}`));
    assert.equal(git("ls-remote", "--get-url", "origin").trim(), `https://${HOST}/o/r.git`);

    assert.ok(G.parseGitResult(sh("remove", HOST)).complete);
    assert.equal(read().entries.filter(e => e.scope === "global").length, 0);
    assert.match(readFileSync(join(proj, ".git", "config"), "utf8"), /git@github\.example\.com/, "the project's own file is never changed");
    // Odd arguments are refused before anything is written.
    for (const a of [["$(id).com", STANDIN], [HOST, "a'; id #"], ["-x", STANDIN]]) assert.equal(G.parseGitResult(sh("setup", ...a, "0")).error, "arguments");
    assert.equal(read().entries.filter(e => e.scope === "global").length, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
