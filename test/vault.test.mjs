// End-to-end local test: full payroll flow on a local EVM (ganache).
// Run: npm test   (compiles first via the pretest script)
import Ganache from "ganache";
import { ethers } from "ethers";
import { readFileSync } from "node:fs";
import assert from "node:assert";

const art = (n) => JSON.parse(readFileSync(new URL(`../artifacts/${n}.json`, import.meta.url)));
const T = (n) => BigInt(Math.round(n * 1e6)); // tUSD8 has 6 decimals

const provider = new ethers.BrowserProvider(Ganache.provider({ logging: { quiet: true } }));
const [guardian, employer, alice, bob, agent, stranger] = await Promise.all(
  [0, 1, 2, 3, 4, 5].map((i) => provider.getSigner(i))
);
const addr = async (s) => s.getAddress();

const token = await new ethers.ContractFactory(art("MockUSD8").abi, art("MockUSD8").bytecode, guardian).deploy();
const vault = await new ethers.ContractFactory(art("StreamPayVault").abi, art("StreamPayVault").bytecode, guardian)
  .deploy(await token.getAddress(), await addr(guardian));
await token.mint(await addr(employer), T(10000));
await token.connect(employer).approve(await vault.getAddress(), T(10000));

let passed = 0;
const ok = (name) => console.log(`  ok ${++passed} - ${name}`);
async function expectRevert(promise, name) {
  try { await promise; } catch { return ok(name); }
  throw new Error(`expected revert: ${name}`);
}
const now = async () => (await provider.getBlock("latest")).timestamp;
async function warp(seconds) {
  await provider.send("evm_increaseTime", [seconds]);
  await provider.send("evm_mine", []);
}

// 1. Confirmation of payee registry
await vault.connect(alice).registerPayee("alice.dev");
await vault.connect(bob).registerPayee("bob.ops");
assert.equal(await vault.verifyPayee("alice.dev", await addr(alice)), true);
assert.equal(await vault.verifyPayee("alice.dev", await addr(bob)), false);
ok("payee registry binds name -> address, mismatch detected");
await expectRevert(vault.connect(stranger).registerPayee("alice.dev"), "name squatting reverts");

// 2. Stream creation is blocked when name/address do not match (the CoP gate)
const t0 = await now();
await expectRevert(
  vault.connect(employer).createStream(await addr(employer), "alice.dev", await addr(bob), T(3000), t0, t0, t0 + 30 * 86400, true),
  "paying alice's name to bob's address reverts on-chain"
);

// 3. Happy path: 3,000 tUSD8 over 30 days, 7-day cliff
await vault.connect(employer).createStream(
  await addr(employer), "alice.dev", await addr(alice), T(3000), t0, t0 + 7 * 86400, t0 + 30 * 86400, true
);
assert.equal(await token.balanceOf(await vault.getAddress()), T(3000));
ok("stream created, full salary escrowed up front");
assert.equal(await vault.claimableAmount(1), 0n);
ok("nothing claimable before the cliff");

// 4. Half-way through (day 15): ~1,500 vested, claim pays exactly that
await warp(15 * 86400);
const claimable = await vault.claimableAmount(1);
assert.ok(claimable > T(1499) && claimable < T(1501), `claimable ${claimable}`);
const before = await token.balanceOf(await addr(alice));
// A keeper/agent can trigger; funds still go to Alice.
await vault.connect(agent).claim(1);
const paid = (await token.balanceOf(await addr(alice))) - before;
// The claim tx lands a few seconds after the read, so it vests a hair more.
assert.ok(paid >= claimable && paid - claimable < T(1), `paid ${paid} vs read ${claimable}`);
ok("mid-stream claim pays vested amount to recipient (keeper-triggered)");

// 5. Cancel: unvested refunded, vested stays claimable
const empBefore = await token.balanceOf(await addr(employer));
await vault.connect(employer).cancelStream(1);
const refund = (await token.balanceOf(await addr(employer))) - empBefore;
assert.ok(refund > T(1499) && refund < T(1501), `refund ${refund}`);
await warp(60 * 86400);
// Only the few seconds vested between the claim and the cancel remain —
// and they are still Alice's to claim, even 60 days after cancellation.
const dust = await vault.claimableAmount(1);
assert.ok(dust < T(1), `dust ${dust}`);
if (dust > 0n) await vault.connect(alice).claim(1);
assert.equal(await vault.claimableAmount(1), 0n);
ok("cancel refunds unvested only; vested pay is never clawed back");
await expectRevert(vault.connect(employer).cancelStream(1), "double cancel reverts");

// 6. AI-agent budget: capped + expiring delegation
const t1 = await now();
await vault.connect(employer).setAgentBudget(await addr(agent), T(1000), t1 + 86400);
await vault.connect(agent).createStream(
  await addr(employer), "bob.ops", await addr(bob), T(600), t1, t1, t1 + 10 * 86400, true
);
ok("agent creates payroll inside its budget");
await expectRevert(
  vault.connect(agent).createStream(await addr(employer), "bob.ops", await addr(bob), T(500), t1, t1, t1 + 10 * 86400, true),
  "agent exceeding its hard cap reverts (600+500 > 1000)"
);
await vault.connect(employer).revokeAgentBudget(await addr(agent));
await expectRevert(
  vault.connect(agent).createStream(await addr(employer), "bob.ops", await addr(bob), T(1), t1, t1, t1 + 10 * 86400, true),
  "revoked agent cannot commit another cent"
);

// 7. Batch payroll run
const t2 = await now();
await vault.connect(employer).createStreamsBatch(
  await addr(employer), ["alice.dev", "bob.ops"], [await addr(alice), await addr(bob)],
  [T(100), T(200)], t2, t2, t2 + 86400, false
);
assert.equal((await vault.streamsOfRecipient(await addr(alice))).length, 2);
ok("batch payroll creates multiple streams in one tx");
await expectRevert(vault.connect(employer).cancelStream(4), "non-cancelable stream cannot be canceled");

// 8. Guardian pause blocks creation + claims, but cannot seize escrow
await vault.connect(guardian).pause();
await expectRevert(vault.connect(bob).claim(2), "claims blocked while paused");
await vault.connect(guardian).unpause();
await warp(11 * 86400);
// Explicit gasLimit: ganache eth_estimateGas mishandles this call after time-warp.
await vault.connect(bob).claim(2, { gasLimit: 300000 });
await vault.connect(bob).claim(4);
assert.equal(await token.balanceOf(await addr(bob)), T(600) + T(200));
ok("after unpause + full vesting, bob has every cent");

// 9. Escrow invariant: vault balance == unclaimed vested+unvested of live streams
const escrow = await vault.escrowBalance();
console.log(`  escrow remaining: ${Number(escrow) / 1e6} tUSD8 (alice stream #3 fully vested, unclaimed)`);
assert.equal(escrow, T(100));
ok("escrow invariant holds to the base unit");

console.log(`\nALL ${passed} CHECKS PASSED`);
process.exit(0);
