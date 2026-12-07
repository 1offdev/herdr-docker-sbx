# sbx 0.55.0 JSON captures (Linux arm64, 2026-12-05)

- `policy-ls-with-test-rules.json`: `sbx policy ls --json` with six temporary global hds-test rules added (all removed; the policy was verified identical afterwards).
- `mcp-ls.json`: `sbx mcp ls --json` with a temporary hds-test server; the Docker account name in `signed_in_as` is replaced by `<docker-account>`.
- `mcp-inspect-local.json`: `sbx mcp inspect --json` of that test server (removed).
- `policy-log-empty.json`: `sbx policy log --json --limit 5` (sbx 0.55.0; no sandbox has run, so both lists are empty; no `updated_at` field).
- `approval-ls-empty.json`: `sbx policy approval ls --json` (no pending approvals: an empty array).
- `policy-check-allowed.json`: `sbx policy check network --json hds-test-allow.invalid` with a temporary global test rule (removed afterwards). The port defaulted to 443 in `target`.

## Captured live on 2026-12-05 (sbx 0.55.0, Linux arm64, /dev/kvm, disposable sandbox hds-test-a)

- `policy-ls-sandbox-rule.json`: `sbx policy ls --json` after `sbx create … --deny-network **.hds-blocked.invalid`. A sandbox rule has `scope` and `applies_to` `"sandbox:<name>"` and `sandbox_id` `"<name>"`.
- `policy-log-live.json`: `sbx policy log --json --limit 20` after curl to github.com (allowed), example.com (no rule) and x.hds-blocked.invalid (sandbox deny). `sandbox_id` holds the name; `rule` is a sentence naming `local:<id>`, or "no applicable policies …" for the fallback; no `updated_at`.
- `approval-ls-live.json`: `sbx policy approval ls --json`. The example.com block above raised a pending approval: `[{id: "network:<base64url>", sandbox_name, title, detail, created_at, options: [{id, label}]}]`.
- `policy-ls-approval-rule.json`: `sbx policy ls --created-via approval --json` after responding `allow`: a sandbox-scoped allow with `provenance.created_via: "approval"`. Removed afterwards.
- `secret-ls-custom-live.json`: `sbx secret ls --json` with two dummy custom secrets (values typed at sbx's masked prompt in a pty). The JSON's `secret` field shows part of the value; it is replaced by `<masked-partial-value-redacted>` here even though the values were dummies.
- `secret-rm-output-live.txt`: stdout of `sbx --no-input secret rm --placeholder … --sandbox hds-test-a -f` (dummy value): it prints a table with the partly masked value.
- `inspect-mcp-loaded.json`: `sbx inspect hds-test-a --json` with the test server hds-test-echo (a 20-line stdio MCP server, run by node; workspace path neutralized) loaded via `sbx mcp load`; unloaded and removed afterwards.
- `policy-check-denied-implicit.json` / `policy-check-denied-rule.json`: `sbx policy check network --sandbox hds-test-a --json` for a host no rule allows (`deny_kind: "implicit"`, no `rule`) and for one the sandbox's block rule matches (`rule: "local:<id>"`).
- `skills-ls-live.json`: `sbx skills ls --json` with the test skill hds-test-other added from a git daemon on 127.0.0.1 (test repository in the scratch folder).
- `skills-sources-live.json`: sbx's own `agent-skills-metadata/sources.json` at the same moment (undocumented file next to the store; read-only).
- `skills-import-dry-run.txt`: `sbx skills import --dry-run --verbose`. Local skill names are replaced by `user-skill-N`; the format is unchanged.
