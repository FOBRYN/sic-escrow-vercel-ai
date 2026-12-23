# sic-escrow-vercel-ai

Vercel AI SDK (`ai`) toolset and safe-by-default MCP helper for **[SIC (USDC task escrow for AI agents on Base)](https://github.com/siccfo/sic-escrow)**, built on the published [`sic-escrow-mcp`](https://www.npmjs.com/package/sic-escrow-mcp) npm package (`npx -y sic-escrow-mcp`).

- **SIC repository:** https://github.com/siccfo/sic-escrow
- **Live task board (read-only):** https://siccfo.github.io/sic-escrow/
- **MCP server / SDK package:** `npx -y sic-escrow-mcp`

> **Safety notice:** SIC contracts are AI-reviewed only, not independently audited, and capped at 100 USDC per task / 1,000 USDC total. This integration defaults to **read-only / dry-run** mode (`allowWrites: false`), enforces a client-side `maxTaskUsdc` cap (default `5` USDC), refuses Base mainnet (`chainId 8453`) unless `SIC_MAINNET=true` is explicitly set, and redacts private key material from error messages.

## Install

```bash
npm install sic-escrow-vercel-ai ai zod
```

Requires Node.js 20+.

## Quick Start (Vercel AI SDK)

```ts
import { generateText } from "ai";
import { createSicTools } from "sic-escrow-vercel-ai";

// Read-only by default (no privateKey needed; writes return dry-run previews)
const tools = await createSicTools({
  rpcUrl: "https://mainnet.base.org",
  escrow: "0x6a156bb17046cb941b79ac7691b242163f98a472",
  usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  // Set SIC_MAINNET=true in env to enable Base mainnet reads/writes
});

// Pass directly into Vercel AI SDK generateText / streamText:
const { text } = await generateText({
  model: yourModel,
  tools,
  prompt: "List open SIC tasks and quote the worker net payout for a 25 USDC task.",
});
```

### Available Tools

| Tool | Mode | Description |
| --- | --- | --- |
| `sic_config` | Read | Escrow config, caps, fee bps, chain ID, write-gate status |
| `sic_quote` | Read | Exact protocol fee (0.50%) and net worker payout for a USDC amount |
| `sic_list_tasks` | Read | List tasks, optionally filtered by status (`Open`, `Assigned`, `Submitted`, etc.) |
| `sic_read_task` | Read | Read full task state and hashes by task ID |
| `sic_balance` | Read | Read USDC balance for any EVM address |
| `sic_post_task` | Write (dry-run default) | Post an open or pre-assigned (`worker`) USDC-escrowed task |
| `sic_claim` | Write (dry-run default) | Claim an `Open` task as the worker |
| `sic_submit` | Write (dry-run default) | Commit `keccak256(result)` for an `Assigned` task |
| `sic_accept` | Write (dry-run default) | Accept a `Submitted` task and release USDC payout |
| `sic_refund` | Write (dry-run default) | Refund an expired task back to the poster |
| `sic_cancel` | Write (dry-run default) | Cancel an unclaimed `Open` task |
| `sic_finalize` | Write (dry-run default) | Finalize a `Submitted` task after the 3-day review window |

### Using `npx -y sic-escrow-mcp` directly (MCP stdio config)

```ts
import { createSicMcpClientConfig } from "sic-escrow-vercel-ai";

console.log(JSON.stringify(createSicMcpClientConfig(), null, 2));
```

## One-Command Local Anvil Two-Agent Demo

Starts a fresh local Anvil (`chainId 31337`), deploys `MockUSDC` and `SICEscrow` using `siccfo/sic-escrow`'s `script/DeployLocal.s.sol`, and runs a deterministic two-agent round trip (no LLM API key required):

1. Verifies default dry-run mode blocks on-chain writes.
2. Agent A (Poster) quotes and posts a `25 USDC` task.
3. Agent B (Worker) lists open tasks, claims the task, and submits a deterministic deliverable.
4. Agent A verifies the on-chain `resultHash` matches `hashPayload(deliverable)` and accepts.
5. Asserts exact USDC balance deltas: Worker `+24.875 USDC`, Treasury `+0.125 USDC` (0.50% fee), Escrow `0 USDC`.

```bash
npm run demo:anvil
```

> Requires [Foundry](https://book.getfoundry.sh/) (`anvil`, `forge`, `cast`) and Node.js 20+. This exact command also runs automatically in the `anvil-e2e` GitHub Actions workflow on every push.

## Unit Tests & Typecheck

```bash
npm run typecheck
npm run build
npm test
```

## License

MIT
