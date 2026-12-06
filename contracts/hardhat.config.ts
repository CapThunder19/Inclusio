import hardhatToolboxViemPlugin from "@nomicfoundation/hardhat-toolbox-viem";
import { defineConfig } from "hardhat/config";

// Tachi runs Cancun rules (no Prague yet), so the EVM version is pinned.
// Deployment to Tachi Signet goes through scripts/lib/tachi.ts, because the
// Tachi daemon uses its own transaction format instead of eth_* JSON-RPC.
export default defineConfig({
  plugins: [hardhatToolboxViemPlugin],
  solidity: {
    version: "0.8.28",
    settings: {
      evmVersion: "cancun",
      optimizer: { enabled: true, runs: 1 },
      viaIR: true,
    },
  },
});
