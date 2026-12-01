#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const repoRoot = execFileSync("git", ["rev-parse", "--show-toplevel"], {
  encoding: "utf8",
}).trim();

if (process.argv.includes("--install")) {
  const hooksDir = join(repoRoot, ".git", "hooks");
  mkdirSync(hooksDir, { recursive: true });
  const hookPath = join(hooksDir, "pre-commit");
  const hookBody = `#!/usr/bin/env bash
set -euo pipefail
node "${join(repoRoot, "scripts", "check-staged-secrets.mjs")}"
`;
  writeFileSync(hookPath, hookBody, "utf8");
  chmodSync(hookPath, 0o755);
  console.log(`Installed pre-commit hook at ${hookPath}`);
  process.exit(0);
}

const stagedRaw = execFileSync(
  "git",
  ["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"],
  { cwd: repoRoot, encoding: "utf8" },
);

const stagedFiles = stagedRaw.split("\0").filter(Boolean);
if (stagedFiles.length === 0) {
  process.exit(0);
}

const ALLOWED_ENV_NAMES = new Set([".env.example", ".env.identity.example"]);
const BLOCKED_PATH_PATTERNS = [
  {
    label: "env file (use .env.example for non-secret templates)",
    test: (file) => {
      const name = basename(file);
      return (name === ".env" || name.startsWith(".env.")) && !ALLOWED_ENV_NAMES.has(name);
    },
  },
  {
    label: "private key or certificate file",
    test: (file) => /\.(pem|key|p12|pfx|jks)$/i.test(file) || /^id_rsa/i.test(basename(file)),
  },
  {
    label: "local-envs directory",
    test: (file) => file.startsWith("local-envs/") || file.includes("/local-envs/"),
  },
  {
    label: "service account credentials file",
    test: (file) => /service[-_]?account.*\.json$/i.test(basename(file)),
  },
];

const SECRET_PATTERNS = [
  { name: "Private key block", regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/ },
  { name: "OpenAI / Anthropic / OpenRouter key", regex: /\bsk-(?:proj-|ant-|or-v1-|svcacct-)[A-Za-z0-9_-]{20,}/ },
  { name: "Live payment secret key", regex: /\bsk_live_[A-Za-z0-9]{16,}/ },
  { name: "Google OAuth client secret", regex: /\bGOCSPX-[A-Za-z0-9_-]{20,}/ },
  { name: "Google API key", regex: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: "GitHub token", regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36}\b|\bgithub_pat_[A-Za-z0-9_]{22,}\b/ },
  { name: "AWS access key", regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { name: "Resend API key", regex: /\bre_[A-Za-z0-9_]{24,}\b/ },
  { name: "Linear API key", regex: /\blin_api_[A-Za-z0-9]{20,}\b/ },
  { name: "Slack token", regex: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/ },
  { name: "Dotenv vault key", regex: /dotenv:\/\/:key_[a-f0-9]{32,}@/ },
];

const PLACEHOLDER_RE = /(?:example|placeholder|changeme|change-me|dummy|fake|fixture|replace[-_]with|your[-_])/i;

const errors = [];

for (const file of stagedFiles) {
  for (const rule of BLOCKED_PATH_PATTERNS) {
    if (rule.test(file)) {
      errors.push(`${file}: blocked ${rule.label}`);
    }
  }

  let content = "";
  try {
    const buf = execFileSync("git", ["show", `:${file}`], { cwd: repoRoot });
    if (buf.subarray(0, 4096).includes(0)) continue;
    content = buf.toString("utf8");
  } catch {
    continue;
  }

  if (file === ".gitleaks.toml" || file === "scripts/check-staged-secrets.mjs") {
    continue;
  }

  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const pattern of SECRET_PATTERNS) {
      const match = pattern.regex.exec(line);
      if (match && !PLACEHOLDER_RE.test(match[0]) && !PLACEHOLDER_RE.test(line)) {
        // Allow explicit test files using synthetic patterns already allowlisted in .gitleaks.toml
        if (/(^|\/)(test|tests)\//.test(file) && /\.(test|spec)\.[cm]?[jt]sx?$/.test(file)) {
          continue;
        }
        errors.push(`${file}:${i + 1}: potential ${pattern.name} detected`);
      }
    }
  }
}

if (errors.length > 0) {
  console.error("Blocked commit due to secret-hygiene check:");
  for (const err of errors) {
    console.error(`  - ${err}`);
  }
  console.error("If this is a synthetic test fixture, update the fixture or .gitleaks.toml.");
  process.exit(1);
}
