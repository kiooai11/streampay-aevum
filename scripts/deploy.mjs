// Deploy StreamPayVault to QDay Aevum Testnet (chain 44005).
//
//   PRIVATE_KEY=<testnet-only key> npm run deploy
//
// The key must belong to a throwaway testnet wallet funded from the faucet
// (1 tQDAY is plenty). This script refuses to run on any other chain, so a
// mainnet key pasted by mistake cannot spend real funds here.
import { ethers } from "ethers";
import { readFileSync, writeFileSync } from "node:fs";

const RPC = process.env.AEVUM_RPC || "https://rpc-test.qday.info";
const TUSD8 = "0x456569838f1d43009A91ebA4263147Afd7233483"; // official, 6 decimals
const CHAIN_ID = 44005n;

if (!process.env.PRIVATE_KEY) {
  console.error("Set PRIVATE_KEY to a TESTNET-ONLY wallet key (fund it via https://faucet.qday.info).");
  process.exit(1);
}

const provider = new ethers.JsonRpcProvider(RPC);
const network = await provider.getNetwork();
if (network.chainId !== CHAIN_ID) {
  console.error(`Refusing: RPC chainId is ${network.chainId}, expected ${CHAIN_ID} (Aevum Testnet).`);
  process.exit(1);
}

const wallet = new ethers.Wallet(process.env.PRIVATE_KEY, provider);
const balance = await provider.getBalance(wallet.address);
console.log(`deployer ${wallet.address}  balance ${ethers.formatEther(balance)} tQDAY`);
if (balance === 0n) {
  console.error("Deployer has 0 tQDAY. Claim from the faucet first: https://faucet.qday.info");
  process.exit(1);
}

const art = JSON.parse(readFileSync(new URL("../artifacts/StreamPayVault.json", import.meta.url)));
const factory = new ethers.ContractFactory(art.abi, art.bytecode, wallet);
// Aevum tooling sends legacy (type-0) transactions, like QDay's own faucet.
const vault = await factory.deploy(TUSD8, wallet.address, { type: 0 });
const tx = vault.deploymentTransaction();
console.log(`deploy tx ${tx.hash}`);
await vault.waitForDeployment();
const address = await vault.getAddress();
console.log(`StreamPayVault deployed: ${address}`);
console.log(`explorer: https://explorer-test.qday.info/address/${address}`);

writeFileSync(
  new URL("../deployment.json", import.meta.url),
  JSON.stringify(
    {
      network: "QDay Aevum Testnet",
      chainId: 44005,
      rpc: RPC,
      explorer: "https://explorer-test.qday.info",
      tUSD8: TUSD8,
      streamPayVault: address,
      deployTx: tx.hash,
      deployer: wallet.address,
      deployedAt: new Date().toISOString(),
    },
    null,
    2
  )
);
console.log("wrote deployment.json — paste the vault address into web/index.html (VAULT_ADDRESS) and README.");
