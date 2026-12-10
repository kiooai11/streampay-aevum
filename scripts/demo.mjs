// 60-second narrated demo of the full flow on a local EVM.
// Run: npm run demo   (no wallet, no funds, no network needed)
import Ganache from "ganache";
import { ethers } from "ethers";
import { readFileSync } from "node:fs";

const art = (n) => JSON.parse(readFileSync(new URL(`../artifacts/${n}.json`, import.meta.url)));
const T = (n) => BigInt(Math.round(n * 1e6));
const fmt = (v) => (Number(v) / 1e6).toLocaleString("en-US", { maximumFractionDigits: 2 });

const provider = new ethers.BrowserProvider(Ganache.provider({ logging: { quiet: true } }));
const [guardian, employer, alice, agent] = await Promise.all([0, 1, 2, 3].map((i) => provider.getSigner(i)));
const token = await new ethers.ContractFactory(art("MockUSD8").abi, art("MockUSD8").bytecode, guardian).deploy();
const vault = await new ethers.ContractFactory(art("StreamPayVault").abi, art("StreamPayVault").bytecode, guardian)
  .deploy(await token.getAddress(), await guardian.getAddress());
await token.mint(await employer.getAddress(), T(10000));
await token.connect(employer).approve(await vault.getAddress(), T(10000));
const now = (await provider.getBlock("latest")).timestamp;
const warp = async (s) => { await provider.send("evm_increaseTime", [s]); await provider.send("evm_mine", []); };

console.log("StreamPay — confirmation-of-payee streaming payroll (local demo)\n");
await vault.connect(alice).registerPayee("alice.dev");
console.log(`1. Alice registers her payee name "alice.dev" -> ${await alice.getAddress()}`);

try {
  await vault.connect(employer).createStream(
    await employer.getAddress(), "alice.dev", await agent.getAddress(), T(3000), now, now, now + 30 * 86400, true);
} catch {
  console.log("2. Employer tries to pay alice.dev to the WRONG address -> reverts on-chain. No silent mis-payment.");
}

await vault.connect(employer).createStream(
  await employer.getAddress(), "alice.dev", await alice.getAddress(), T(3000), now, now + 7 * 86400, now + 30 * 86400, true);
console.log("3. Employer funds a 3,000 tUSD8 / 30-day stream (7-day cliff). Salary is escrowed up front.");

await warp(15 * 86400);
console.log(`4. Day 15: claimable = ${fmt(await vault.claimableAmount(1))} tUSD8. Alice claims mid-month, no payday wait.`);
await vault.connect(alice).claim(1);
console.log(`   Alice balance: ${fmt(await token.balanceOf(await alice.getAddress()))} tUSD8`);

await vault.connect(employer).setAgentBudget(await agent.getAddress(), T(1000), now + 45 * 86400);
console.log("5. Employer delegates a hard-capped 1,000 tUSD8 budget to an AI agent wallet.");
try {
  const t = (await provider.getBlock("latest")).timestamp;
  await vault.connect(agent).createStream(
    await employer.getAddress(), "alice.dev", await alice.getAddress(), T(1500), t, t, t + 86400, true);
} catch {
  console.log("   Agent tries to commit 1,500 -> reverts. The cap is enforced by the contract, not by trust.");
}
console.log("\nDemo complete. Deploy the same contract to Aevum Testnet with: PRIVATE_KEY=<test key> npm run deploy");
process.exit(0);
