// Compile contracts with solc, pinned to the Shanghai EVM (Aevum has no
// Cancun opcodes — see the Aevum starter-kit docs). Writes artifacts/*.json.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import solc from "solc";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const sources = {};
for (const f of ["StreamPayVault.sol", "MockUSD8.sol"]) {
  sources[f] = { content: readFileSync(join(root, "contracts", f), "utf8") };
}

const input = {
  language: "Solidity",
  sources,
  settings: {
    evmVersion: "shanghai",
    optimizer: { enabled: true, runs: 200 },
    outputSelection: { "*": { "*": ["abi", "evm.bytecode.object", "evm.deployedBytecode.object"] } },
  },
};

const out = JSON.parse(solc.compile(JSON.stringify(input)));
const errors = (out.errors || []).filter((e) => e.severity === "error");
for (const e of out.errors || []) console.log(e.formattedMessage.trim());
if (errors.length) process.exit(1);

mkdirSync(join(root, "artifacts"), { recursive: true });
for (const [file, contracts] of Object.entries(out.contracts)) {
  for (const [name, c] of Object.entries(contracts)) {
    if (!c.evm.bytecode.object) continue; // interfaces have no bytecode
    const artifact = {
      contractName: name,
      source: file,
      abi: c.abi,
      bytecode: "0x" + c.evm.bytecode.object,
      deployedBytecode: "0x" + c.evm.deployedBytecode.object,
    };
    writeFileSync(join(root, "artifacts", `${name}.json`), JSON.stringify(artifact, null, 2));
    const size = (c.evm.deployedBytecode.object.length / 2).toFixed(0);
    console.log(`compiled ${name}: ${size} bytes deployed (Shanghai)`);
    // Cancun-only opcodes that must never appear as instructions. This is a
    // coarse byte scan (false positives possible in push data), used only
    // as a smoke alarm on top of evmVersion:"shanghai".
    const hex = c.evm.deployedBytecode.object;
    for (const [op, label] of [["5c", "TLOAD"], ["5d", "TSTORE"], ["5e", "MCOPY"]]) {
      if (hex.includes(op)) console.log(`  note: byte 0x${op} (${label}) present in bytecode (may be push data)`);
    }
  }
}
console.log("compile OK");
