# StreamPay architecture

## Components

| Piece | File | Role |
|---|---|---|
| Vault contract | `contracts/StreamPayVault.sol` | Payee registry, escrowed streams, agent budgets, pause |
| Test token | `contracts/MockUSD8.sol` | Local tests only (6 decimals, mirrors tUSD8) |
| Compiler | `scripts/compile.mjs` | solc 0.8.26, `evmVersion: shanghai`, artifacts to `artifacts/` |
| Deployer | `scripts/deploy.mjs` | Chain-44005-guarded deployment, writes `deployment.json` |
| Demo CLI | `scripts/demo.mjs` | Narrated full flow on a local EVM |
| Tests | `test/vault.test.mjs` | 16 end-to-end checks (ganache + ethers) |
| Web UI | `web/index.html` | Single-file demo + live wallet mode |

## Core workflows

### 1. Register + verify (Confirmation of Payee)
`registerPayee("alice.dev")` binds `keccak256(name) → msg.sender`. One name
per address, names are unique, release is explicit. `verifyPayee(name, addr)`
is the read a UI runs before signing; `createStream` repeats the check
on-chain and reverts `PayeeMismatch`, so the guarantee does not depend on
the client.

### 2. Fund a stream
Employer approves tUSD8, then `createStream(employer, name, recipient,
total, start, cliff, end, cancelable)` pulls the **full** amount into
escrow. Vesting is linear from `start`, gated by `cliff`, complete at `end`:

```
vested(t) = 0                                  t < cliff
          = total                              t ≥ end
          = total · (t − start)/(end − start)  otherwise
```

`claim(id)` pays `vested − claimed` to the recipient; any caller may
trigger it. `createStreamsBatch` runs a whole payroll (≤32) atomically —
one bad payee reverts the run before any money moves.

### 3. Delegate to an AI agent
`setAgentBudget(agent, cap, expiresAt)` records a cumulative ceiling.
When `msg.sender != employer`, `_createStream` checks expiry and
`spent + amount ≤ cap` before pulling funds from the employer's allowance.
`spent` is never reset by cap changes; `revokeAgentBudget` zeroes headroom
immediately. The agent needs its own tQDAY for gas but never custodies
salary funds.

### 4. Cancel
Employer-only, cancelable streams only. Vesting freezes at the cancel
block (`vestedAtCancel`); `total − vested` refunds to the employer; the
vested remainder stays claimable by the employee with no deadline.

## Trust model

- **Employer** trusts the contract to hold escrow; cannot claw back vested
  pay, cannot redirect a stream after creation.
- **Employee** trusts that salary is already escrowed (verifiable:
  `escrowBalance()`), and that their name cannot be re-pointed by anyone.
- **Agent** is trusted only up to its cap and expiry; worst case is bounded
  and visible on-chain.
- **Guardian** can pause creation/claims (incident response) and rotate
  itself. It has **no** path to escrowed funds — there is no withdraw,
  sweep, or upgrade function anywhere in the contract.

## Aevum-specific choices

- Shanghai EVM bytecode (Aevum rejects Cancun opcodes at execution).
- Legacy type-0 transactions in deploy script and UI, matching QDay tooling.
- tUSD8 is 6-decimal; all amounts in the UI convert explicitly.
- No WebSocket assumptions; the UI polls/reads over HTTPS RPC.
- Explorer contract verification is not live yet, so the README/submission
  carry addresses + commit links instead (per starter-kit guidance).

## Known limits / roadmap

- Name registry is first-come-first-served (squatting possible); production
  would add verified-business attestation (e.g. ERC-8004 when QDay opens it).
- Streams are single-token (tUSD8) by design; multi-token payroll would be
  one vault per token.
- No partial top-ups: a raise is a new stream (keeps accounting trivially
  auditable).
- Gasless claims via EIP-3009 relayer are a natural next step (tUSD8
  supports it); today the claimer pays ~1 gwei tQDAY gas.
