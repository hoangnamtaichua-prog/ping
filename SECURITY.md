# Security Policy

## Scope
The following components are in scope for security reports:
- `contracts/split-escrow` — Soroban escrow smart contract
- `contracts/envelope-drop` — Soroban multi-claim envelope smart contract
- `apps/bot` — Telegram `initData` HMAC authentication, API validation, and Friendbot faucet proxy
- `apps/miniapp` — Client-side wallet key storage and transaction signing flows

## Reporting a Vulnerability
Please **do not** open a public GitHub issue for security vulnerabilities.

Instead, report vulnerabilities privately via GitHub Security Advisories (**Security → Advisories → Report a vulnerability**) with:
1. Affected component and file/line reference
2. Reproduction steps or proof of concept
3. Expected vs. actual behavior and potential impact

We aim to acknowledge reports within 48 hours and provide a remediation timeline shortly after triage.
