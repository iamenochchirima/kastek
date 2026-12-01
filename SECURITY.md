# Security Policy

## Reporting a Vulnerability

Please **do not** report security vulnerabilities, exposed credentials, or authorization bugs through public GitHub issues or pull requests.

Report security findings privately using GitHub's **Private Vulnerability Reporting** (**Security -> Advisories -> Report a vulnerability** on this repository) or by contacting the repository maintainer directly.

Please include:
- A description of the affected product, service, or endpoint
- Steps to reproduce or proof of impact
- Any suggested remediation if known

## Contributor Secret Hygiene

- Never commit `.env`, `.env.local`, `.env.*.local`, `*.pem`, `*.key`, `*.p12`, or vault files.
- Only commit non-secret `.env.example` templates using blank values or obvious placeholders (`replace-with-random-secret`).
- Never copy production environment variables or credentials into local development, tests, docs, or AI prompts.
- Use `pnpm hooks:install` to enable the local pre-commit secret check (`scripts/check-staged-secrets.mjs`).
- Pull requests are automatically scanned by [`.github/workflows/secret-scan.yml`](.github/workflows/secret-scan.yml) and GitHub Push Protection.
