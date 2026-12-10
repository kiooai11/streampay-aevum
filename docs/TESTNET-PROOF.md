# Aevum Testnet verification log

Read-only checks against the live QDay Aevum Testnet, 2026-12-10.
No funds were spent; deployment itself needs a faucet-funded test wallet
(see SUBMIT-STEPS.md).

| Check | Result |
|---|---|
| RPC | `https://rpc-test.qday.info` reachable |
| `eth_chainId` | `0xabe5` = 44005 ✓ |
| Block height at check | 5,338,653 |
| tUSD8 `0x456569838f1d43009A91ebA4263147Afd7233483` | `symbol() = "tUSD8"`, `decimals() = 6` ✓ |
| tUSD8 total supply | 3,227,400,000,000 base units |
| Simulated `StreamPayVault` deploy (`eth_call` with creation bytecode + constructor args) | Returns full runtime code (15,308 hex chars) — constructor executes cleanly against live state |
| Deploy gas estimate (`eth_estimateGas`) | 1,777,727 gas ≈ 0.0018 tQDAY at ~1 gwei |
| Bytecode | solc 0.8.26, `evmVersion: shanghai`, optimizer 200; 7,653 bytes deployed |

Local verification (same bytecode): `npm test` — 16/16 end-to-end checks
pass (CoP gate, cliff, mid-stream claim, cancel/refund, agent cap/revoke,
batch payroll, guardian pause, escrow invariant). `npm run demo` narrates
the full flow.

## Deployment (2026-12-10)

| Item | Value |
|---|---|
| StreamPayVault | `0xC5c140706c35313E83aDe4077C477bbbf1951E65` |
| Deploy tx | `0x526d7687b3d608b4f230d5261f55190a6a8f4ee9caaae56a4cc2b9bfc0e04514` |
| Deployer | `0xabA515e7c3494842d60F970ee0962b191D40dc19` |
| Explorer | https://explorer-test.qday.info/address/0xC5c140706c35313E83aDe4077C477bbbf1951E65 |
| Verified | `eth_getCode` returns live runtime bytecode on chain 44005 |
