# Local Database Engine Provisioning & Three-Tier Evidence Policy

All credentials in `.env.test.example` and `scripts/dev/wsl-engines.sh` are **throwaway local test defaults only**.

## Three-Tier Evidence Rules

| Tier | Engine | Scope & Honesty Boundary |
|---|---|---|
| Tier 1 | SQLite (`node:sqlite` 3.54.0) | Verifies state machine, canonical digests, stale/phantom logic, conditional undo, and local receipts natively on Windows. **Never** cited for row-level `FOR UPDATE` or deadlock semantics. |
| Tier 2 | WSL2 Ubuntu PostgreSQL 16 + MySQL | Real row-locking, `lock_timeout`, `changedRows`, and adapter contract verification locally. Always stamped with runtime-detected versions from `scripts/dev/check-engines.ts`. |
| Tier 3 | CI Services (`postgres:16-alpine`, `mysql:8.4`) | Handbook-pinned container versions run on every PR. |

## Setup in WSL2 Ubuntu

```bash
bash scripts/dev/wsl-engines.sh
```

Then probe connectivity from Windows (or inside WSL if Windows localhost forwarding is unavailable on your build):

```powershell
$env:HANDRAIL_TEST_ENGINES="sqlite,postgres,mysql"
npx tsx scripts/dev/check-engines.ts
```

If WSL2 localhost forwarding is blocked, run the adapter contract suite directly inside WSL (`/mnt/c/Users/.../Handrail`), recording the cross-VM I/O latency difference honestly in `docs/STATUS.md/`.
