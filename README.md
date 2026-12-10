# StreamPay — Confirmation-of-Payee Streaming Payroll on Aevum

**Aevum Builder Challenge #1** · QDay Aevum Testnet (chain 44005) · tUSD8 stablecoin
Tracks: **Payroll & Vesting** · **Confirmation of Payee** · **Native AI Assistants**

## The problem

Stablecoin payroll today fails in three boring, expensive ways:

1. **Wrong-address payments.** Salary goes to a mistyped or swapped address and
   is gone. Banks fixed this with Confirmation of Payee; crypto payroll mostly
   hasn't.
2. **Payday lumpiness.** Work is continuous, pay is monthly. Employees wait,
   employers batch, and "can I get paid early?" is a manual favour.
3. **Unbounded agents.** Teams want AI assistants to run payroll, but handing
   an agent a hot wallet with the whole treasury is a non-starter.

## What StreamPay does

One contract, `StreamPayVault`, one complete flow:

- **Payee registry (Confirmation of Payee, enforced on-chain).** An employee
  binds a human name (`alice.dev`) to their address once. `createStream`
  reverts with `PayeeMismatch` unless the name resolves to the exact
  recipient address — the check is in the contract, not just the UI, so no
  client bug can pay the wrong person.
- **Fully-funded salary streams.** The employer escrows the entire salary in
  tUSD8 at creation. It vests linearly every second (optional cliff), and the
  employee claims the vested part whenever they like — day 15 of a 30-day
  stream, exactly half is claimable. Anyone (a keeper, the employer's agent)
  may trigger a claim; funds always land with the recipient.
- **Batch payroll runs.** Up to 32 streams in one transaction.
- **Hard-capped AI-agent budgets.** An employer delegates a capped, expiring
  budget to an agent wallet. The agent can create streams funded from the
  employer's allowance, but the contract reverts the moment the cumulative
  commitment would exceed the cap. Revocation is instant, and adjusting the
  cap can never reset what the agent already spent.
- **Cancel without clawback.** Cancelling refunds only the *unvested*
  remainder. Vested pay stays claimable by the employee forever.

### Safety properties

- There is **no owner withdrawal function**. Escrowed tUSD8 can only ever
  leave as a recipient claim or an unvested refund. A guardian can pause
  creation/claims in an emergency but cannot seize funds.
- Checks-effects-interactions + a reentrancy lock on every value-moving call.
- Escrow invariant, checked in tests to the base unit:
  `token.balanceOf(vault) == Σ(total − claimed − refunded)` over all streams.
- Compiled for the **Shanghai** EVM (Aevum has no Cancun opcodes), legacy
  (type-0) transactions like QDay's own faucet.

## Run it (2 minutes, no wallet, no funds)

```bash
npm install
npm test     # 16 end-to-end checks on a local EVM
npm run demo # narrated walkthrough of the full flow
```

Open `web/index.html` in a browser for the interactive demo: register a
payee name, run the confirmation-of-payee check (try a mismatched address),
fund a stream, and watch it vest and claim in real time. Demo mode mirrors
the contract rules locally; connect a wallet on Aevum Testnet to go live.

## Deploy to Aevum Testnet

1. Create a **testnet-only** wallet and fund it from the faucet
   (https://faucet.qday.info, or `/faucet` in the QDay Discord for
   1 tQDAY + 5 tUSD8). Deploying costs ≈0.002 tQDAY.
2. Deploy (the script refuses to run on any chain other than 44005):

   ```bash
   PRIVATE_KEY=<testnet-only key> npm run deploy
   ```

   This writes `deployment.json` with the vault address and tx hash.
3. Paste the vault address into `VAULT_ADDRESS` in `web/index.html`.
   The UI then approves tUSD8 and creates real streams on Aevum.

Network reference: RPC `https://rpc-test.qday.info` · Explorer
https://explorer-test.qday.info · tUSD8
`0x456569838f1d43009A91ebA4263147Afd7233483` (6 decimals).

Verified against the live testnet on 2026-12-10 (block 5,338,653):
chainId 44005, tUSD8 symbol/decimals read on-chain, and a simulated
`StreamPayVault` deployment via `eth_call` returns the full runtime code
(deploy gas estimate 1,777,727). See `docs/TESTNET-PROOF.md`.

## Architecture

```
Employer ──approve tUSD8──▶ StreamPayVault ──escrow──▶ per-second vesting
   │                              │  ▲                        │
   │ setAgentBudget(cap,expiry)   │  │ createStream           ▼ claim()
   ▼                              │  │ (CoP-checked)      Employee
AI agent ─────────────────────────┘  │
Employee ──registerPayee(name)───────┘  (name → address registry)
```

- `contracts/StreamPayVault.sol` — the whole protocol (~330 lines, no imports).
- `contracts/MockUSD8.sol` — local-test token only; never deployed to Aevum.
- `scripts/compile.mjs` — solc 0.8.26, Shanghai, optimizer 200.
- `scripts/deploy.mjs` — chain-guarded testnet deployment.
- `scripts/demo.mjs` — narrated local demo.
- `test/vault.test.mjs` — 16 checks: CoP gate, cliff, mid-stream claim,
  cancel/refund, agent cap + revoke, batch, pause, escrow invariant.
- `web/index.html` — single-file UI (demo mode + live wallet mode).
- `Dockerfile` — serves the demo UI (`docker build -t streampay . && docker run -p 8080:80 streampay`).

## Why this wins on the rubric

| Criterion | How StreamPay addresses it |
|---|---|
| Innovation (20) | CoP enforced *inside* the payment contract + capped AI-agent payroll budgets — three challenge tracks in one flow |
| Safety, trust, controls (15) | Full escrow up front, no owner withdrawal, guardian pause, cancel-without-clawback, agent caps that can't be reset |
| Real-world utility (15) | Wrong-address payroll is a real, costly failure; streaming pay + agent delegation are live business needs |
| Technical quality / platform fit (15) | Shanghai-safe bytecode, legacy txs, real tUSD8, chain-guarded deploy, 16 passing E2E checks |
| UX & presentation (15) | One-screen flow: register → verify → fund → watch it vest → claim |
| Demo (10) | Clickable demo with no wallet; `npm run demo` narrates the same flow in 60s |
| Documentation (10) | This README + `docs/ARCHITECTURE.md` + `docs/TESTNET-PROOF.md` |

## Credits & license

MIT licensed (see `LICENSE`). No third-party Solidity code is copied; the
contract is original. Network parameters, tUSD8 address, Shanghai-EVM and
legacy-transaction guidance follow the official Aevum starter-kit
documentation (https://aevum-starter-kit.vercel.app/docs, MIT). JS
dependencies: `ethers`, `solc`, `ganache` (dev only) — see `package.json`.

Test tokens only. Nothing here touches real funds or mainnet.
