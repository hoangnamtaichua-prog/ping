# Contributing to Ping

Thanks for contributing to **Ping** — money that flies like messages on Stellar.

## Monorepo Layout

| Path | Stack | Description |
|---|---|---|
| `contracts/split-escrow` | Rust / Soroban | Trustless equal-share escrow with goal release & deadline refund |
| `contracts/envelope-drop` | Rust / Soroban | Multi-claim Red Envelope with dust conservation & expiry reclaim |
| `apps/bot` | TypeScript / grammY / Express | Telegram bot, inline queries, `initData` HMAC auth & API |
| `apps/miniapp` | React / Vite / TypeScript | Telegram Mini App wallet, Drop, Envelope & Split flows |
| `scripts/deploy-testnet.sh` | Bash | Reproducible Soroban Testnet deployment script |

## Verification Commands

### Soroban Contracts
```bash
(cd contracts/split-escrow && cargo test && cargo clippy --all-targets -- -D warnings)
(cd contracts/envelope-drop && cargo test && cargo clippy --all-targets -- -D warnings)
```

### Bot & Backend API
```bash
cd apps/bot
npm ci
npm test
```

### Telegram Mini App
```bash
cd apps/miniapp
npm ci
npm run build
```

## Pull Request Guidelines
- Keep PRs focused on a single issue (`Closes #<number>`).
- Add or update tests for every behavior change.
- Never commit secrets or `.env` files.
- Ensure CI (`CI` workflow) is green before requesting review.
