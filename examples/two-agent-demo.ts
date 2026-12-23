/**
 * Deterministic two-agent SIC demo using Vercel AI SDK (`ai`) tool definitions
 * backed by `sic-escrow-mcp`. Runs against a local Anvil chain (chainId 31337)
 * with no LLM API key required.
 *
 * Keys used below are Foundry's public, well-known Anvil default accounts (#3 and #4).
 * They are never secret, hold zero real value, and are NEVER printed.
 */
import assert from "node:assert/strict";
import { createSicTools, hashPayload } from "../src/index.js";

const RPC_URL = process.env.SIC_RPC_URL ?? "http://127.0.0.1:18545";
const ESCROW_ADDRESS = process.env.SIC_ESCROW_ADDRESS;
const USDC_ADDRESS = process.env.SIC_USDC_ADDRESS;

// Foundry Anvil public default accounts (#1 Treasury, #3 Poster, #4 Worker)
const TREASURY_ADDRESS = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const POSTER_ADDRESS = "0x90F79bf6EB2c4f870365E785982E1f101E93b906";
const WORKER_ADDRESS = "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65";

const POSTER_KEY =
  process.env.DEMO_POSTER_KEY ??
  "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6"; // Anvil #3
const WORKER_KEY =
  process.env.DEMO_WORKER_KEY ??
  "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a"; // Anvil #4

if (!ESCROW_ADDRESS || !USDC_ADDRESS) {
  console.error("Set SIC_ESCROW_ADDRESS and SIC_USDC_ADDRESS (or run `npm run demo:anvil`).");
  process.exit(1);
}

const dummyCtx = { toolCallId: "demo", messages: [] };

async function main() {
  console.log("=== SIC x Vercel AI SDK Two-Agent Local Anvil Demo ===");
  console.log(`RPC: ${RPC_URL}`);
  console.log(`Escrow: ${ESCROW_ADDRESS}`);
  console.log(`USDC:   ${USDC_ADDRESS}\n`);

  // 1. Verify safe-by-default read-only mode refuses on-chain writes
  const safePosterTools = await createSicTools({
    rpcUrl: RPC_URL,
    escrow: ESCROW_ADDRESS,
    usdc: USDC_ADDRESS,
    privateKey: POSTER_KEY,
    // allowWrites intentionally omitted -> defaults to false
    maxTaskUsdc: "25",
  });

  const cfg = await safePosterTools.sic_config.execute!({}, dummyCtx);
  console.log("[1] Escrow config:", JSON.stringify(cfg));
  assert.equal(cfg.chainId, 31337, "Demo must run on local Anvil (31337)");
  assert.equal(cfg.writesEnabled, false, "Writes must be disabled by default");

  const deadlineUnix = Math.floor(Date.now() / 1000) + 3600;
  const spec = "Summarize Q4 latency metrics from fixture #42 and return deterministic checksum.";

  const dryPost = await safePosterTools.sic_post_task.execute!(
    { amountUsdc: "25", deadlineUnix, spec },
    dummyCtx
  );
  console.log("[2] Default dry-run post:", JSON.stringify(dryPost));
  assert.equal(dryPost.dryRun, true, "Write tool must return dryRun=true by default");

  // 2. Initialize write-enabled Poster & Worker Vercel AI SDK toolsets
  const posterTools = await createSicTools({
    rpcUrl: RPC_URL,
    escrow: ESCROW_ADDRESS,
    usdc: USDC_ADDRESS,
    privateKey: POSTER_KEY,
    allowWrites: true,
    maxTaskUsdc: "25",
  });

  const workerTools = await createSicTools({
    rpcUrl: RPC_URL,
    escrow: ESCROW_ADDRESS,
    usdc: USDC_ADDRESS,
    privateKey: WORKER_KEY,
    allowWrites: true,
    maxTaskUsdc: "25",
  });

  const balBeforePoster = await posterTools.sic_balance.execute!({ account: POSTER_ADDRESS }, dummyCtx);
  const balBeforeWorker = await posterTools.sic_balance.execute!({ account: WORKER_ADDRESS }, dummyCtx);
  const balBeforeTreasury = await posterTools.sic_balance.execute!({ account: TREASURY_ADDRESS }, dummyCtx);
  console.log(
    `[3] Balances before: poster=${balBeforePoster.balanceUsdc} USDC, worker=${balBeforeWorker.balanceUsdc} USDC, treasury=${balBeforeTreasury.balanceUsdc} USDC`
  );

  // 3. Agent A (Poster) quotes & posts 25 USDC task
  const quote = await posterTools.sic_quote.execute!({ amountUsdc: "25" }, dummyCtx);
  console.log("[4] Quote (25 USDC):", JSON.stringify(quote));
  assert.equal(quote.workerNetUsdc, "24.875");
  assert.equal(quote.feeUsdc, "0.125");

  const posted = await posterTools.sic_post_task.execute!(
    { amountUsdc: "25", deadlineUnix, spec },
    dummyCtx
  );
  assert.equal(posted.dryRun, false);
  console.log("[5] Agent A posted task:", JSON.stringify(posted));

  // 4. Agent B (Worker) discovers open task, reads spec hash, claims & submits result
  const openTasks = await workerTools.sic_list_tasks.execute!({ status: "Open" }, dummyCtx);
  console.log(`[6] Agent B listed ${openTasks.count} open task(s)`);
  assert.ok(openTasks.tasks.some((t) => t.id === posted.taskId));

  const claimed = await workerTools.sic_claim.execute!({ taskId: posted.taskId }, dummyCtx);
  assert.equal(claimed.dryRun, false);
  console.log("[7] Agent B claimed task:", JSON.stringify(claimed));

  const deliverable = "Fixture #42 p50=12ms p95=28ms p99=41ms sha256=8f14e45fceea167a5a36dedd4bea2543";
  const submitted = await workerTools.sic_submit.execute!(
    { taskId: posted.taskId, result: deliverable },
    dummyCtx
  );
  assert.equal(submitted.dryRun, false);
  console.log("[8] Agent B submitted result:", JSON.stringify(submitted));

  // 5. Agent A (Poster) verifies resultHash on-chain and accepts -> payout released
  const taskAfterSubmit = await posterTools.sic_read_task.execute!({ taskId: posted.taskId }, dummyCtx);
  assert.equal(taskAfterSubmit.statusName, "Submitted");
  assert.equal(taskAfterSubmit.resultHash, hashPayload(deliverable));
  console.log(`[9] Agent A verified on-chain resultHash=${taskAfterSubmit.resultHash}`);

  const accepted = await posterTools.sic_accept.execute!({ taskId: posted.taskId }, dummyCtx);
  assert.equal(accepted.dryRun, false);
  console.log("[10] Agent A accepted task:", JSON.stringify(accepted));

  // 6. Verify exact balance deltas
  const balAfterPoster = await posterTools.sic_balance.execute!({ account: POSTER_ADDRESS }, dummyCtx);
  const balAfterWorker = await posterTools.sic_balance.execute!({ account: WORKER_ADDRESS }, dummyCtx);
  const balAfterTreasury = await posterTools.sic_balance.execute!({ account: TREASURY_ADDRESS }, dummyCtx);
  const balAfterEscrow = await posterTools.sic_balance.execute!({ account: ESCROW_ADDRESS }, dummyCtx);

  const workerDelta = BigInt(balAfterWorker.balanceUnits) - BigInt(balBeforeWorker.balanceUnits);
  const treasuryDelta = BigInt(balAfterTreasury.balanceUnits) - BigInt(balBeforeTreasury.balanceUnits);
  const posterDelta = BigInt(balAfterPoster.balanceUnits) - BigInt(balBeforePoster.balanceUnits);

  console.log(
    `[11] Balances after:  poster=${balAfterPoster.balanceUsdc} USDC (${posterDelta} units), worker=${balAfterWorker.balanceUsdc} USDC (+${workerDelta} units), treasury=${balAfterTreasury.balanceUsdc} USDC (+${treasuryDelta} units), escrow=${balAfterEscrow.balanceUsdc} USDC`
  );

  assert.equal(posterDelta, -25_000_000n, "Poster must spend exactly 25 USDC");
  assert.equal(workerDelta, 24_875_000n, "Worker must receive exactly 24.875 USDC (after 0.50% fee)");
  assert.equal(treasuryDelta, 125_000n, "Treasury must receive exactly 0.125 USDC (0.50% fee)");
  assert.equal(BigInt(balAfterEscrow.balanceUnits), 0n, "Escrow balance must return to 0");

  console.log("\nSUCCESS: Full two-agent SIC escrow round-trip verified on local Anvil.");
}

main().catch((err) => {
  console.error("Demo failed:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
