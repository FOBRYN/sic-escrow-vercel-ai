import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { SicClient, TaskView } from "sic-escrow-mcp";

type Address = TaskView["poster"];
type Hash = TaskView["specHash"];
import {
  BASE_MAINNET_CHAIN_ID,
  assertMainnetGate,
  assertSpendCap,
  createSicMcpClientConfig,
  createSicTools,
  formatUsdcUnits,
  hashPayload,
  parseUsdcToBaseUnits,
  redactHexKeys,
  redactSecrets,
} from "../src/index.js";

const POSTER = "0x90F79bf6EB2c4f870365E785982E1f101E93b906" as Address;
const WORKER = "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65" as Address;
const TREASURY = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8" as Address;
const ESCROW = "0x5FbDB2315678afecb367f032d93F642f64180aa3" as Address;
const USDC = "0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512" as Address;
const ZERO_ADDR = "0x0000000000000000000000000000000000000000" as Address;
const ZERO_HASH = ("0x" + "00".repeat(32)) as Hash;

const dummyCtx = { toolCallId: "test", messages: [] };

function makeMockClient(chainId = 31337): SicClient & { writeCalls: string[] } {
  const tasks = new Map<bigint, TaskView>();
  const balances = new Map<string, bigint>([
    [POSTER.toLowerCase(), 100_000_000n],
    [WORKER.toLowerCase(), 0n],
    [TREASURY.toLowerCase(), 0n],
    [ESCROW.toLowerCase(), 0n],
  ]);
  let nextId = 1n;
  const writeCalls: string[] = [];

  const calcFee = (amount: bigint) => {
    const fee = (amount * 50n) / 10_000n;
    return { fee, workerNet: amount - fee };
  };

  return {
    writeCalls,
    chainId,
    escrow: ESCROW,
    usdc: USDC,
    account: POSTER,
    async readConfig() {
      return {
        chainId,
        usdc: USDC,
        escrow: ESCROW,
        feeRecipient: TREASURY,
        arbiter: TREASURY,
        feeBps: 50,
        maxFeeBps: 500,
        reviewWindow: 259200n,
        newTasksPaused: false,
        nextTaskId: nextId,
        totalEscrowed: balances.get(ESCROW.toLowerCase()) ?? 0n,
        version: "0.3.0",
        maxTaskAmount: 100_000_000n,
        maxTotalEscrowed: 1_000_000_000n,
        mainnetEnabled: chainId === BASE_MAINNET_CHAIN_ID,
      };
    },
    async readTask(id) {
      const t = tasks.get(id);
      if (!t) throw new Error(`Task ${id} not found`);
      return t;
    },
    async listTasks() {
      return [...tasks.values()];
    },
    async balanceOf(addr) {
      return balances.get(addr.toLowerCase()) ?? 0n;
    },
    async allowanceOf() {
      return 1_000_000_000n;
    },
    async decimals() {
      return 6;
    },
    async symbol() {
      return "USDC";
    },
    async format(amount) {
      return formatUsdcUnits(amount);
    },
    async quoteFee(amount) {
      return calcFee(amount);
    },
    async previewRelease(id) {
      const t = tasks.get(id)!;
      const { fee, workerNet } = calcFee(t.amount);
      return { workerNet, fee, posterRefund: 0n };
    },
    async previewResolve(id, workerShareBps) {
      const t = tasks.get(id)!;
      const workerGross = (t.amount * BigInt(workerShareBps)) / 10_000n;
      const { fee, workerNet } = calcFee(workerGross);
      return { workerNet, fee, posterRefund: t.amount - workerGross, workerGross };
    },
    async postTask(amount, deadline, spec) {
      writeCalls.push("postTask");
      const id = nextId++;
      tasks.set(id, {
        id,
        poster: POSTER,
        worker: ZERO_ADDR,
        amount,
        deadline,
        postedAt: 1700000000n,
        submittedAt: 0n,
        feeBpsSnapshot: 50,
        status: 1,
        statusName: "Open",
        specHash: hashPayload(spec),
        resultHash: ZERO_HASH,
        disputeReasonHash: ZERO_HASH,
      });
      balances.set(POSTER.toLowerCase(), (balances.get(POSTER.toLowerCase()) ?? 0n) - amount);
      balances.set(ESCROW.toLowerCase(), (balances.get(ESCROW.toLowerCase()) ?? 0n) + amount);
      return { taskId: id, hash: ("0x" + "11".repeat(32)) as Hash };
    },
    async postAndAssign(amount, deadline, spec, worker) {
      writeCalls.push("postAndAssign");
      const res = await this.postTask(amount, deadline, spec);
      const t = tasks.get(res.taskId)!;
      t.worker = worker;
      t.status = 2;
      t.statusName = "Assigned";
      return res;
    },
    async claimTask(id) {
      writeCalls.push("claimTask");
      const t = tasks.get(id)!;
      t.worker = WORKER;
      t.status = 2;
      t.statusName = "Assigned";
      return { hash: ("0x" + "22".repeat(32)) as Hash };
    },
    async assignWorker(id, worker) {
      writeCalls.push("assignWorker");
      const t = tasks.get(id)!;
      t.worker = worker;
      t.status = 2;
      t.statusName = "Assigned";
      return { hash: ("0x" + "23".repeat(32)) as Hash };
    },
    async submitResult(id, result) {
      writeCalls.push("submitResult");
      const t = tasks.get(id)!;
      t.resultHash = hashPayload(result);
      t.status = 3;
      t.statusName = "Submitted";
      return { hash: ("0x" + "33".repeat(32)) as Hash };
    },
    async acceptTask(id) {
      writeCalls.push("acceptTask");
      const t = tasks.get(id)!;
      const { fee, workerNet } = calcFee(t.amount);
      t.status = 5;
      t.statusName = "Accepted";
      balances.set(ESCROW.toLowerCase(), (balances.get(ESCROW.toLowerCase()) ?? 0n) - t.amount);
      balances.set(WORKER.toLowerCase(), (balances.get(WORKER.toLowerCase()) ?? 0n) + workerNet);
      balances.set(TREASURY.toLowerCase(), (balances.get(TREASURY.toLowerCase()) ?? 0n) + fee);
      return { hash: ("0x" + "44".repeat(32)) as Hash };
    },
    async disputeTask() {
      writeCalls.push("disputeTask");
      return { hash: ("0x" + "55".repeat(32)) as Hash };
    },
    async resolveDispute() {
      writeCalls.push("resolveDispute");
      return { hash: ("0x" + "66".repeat(32)) as Hash };
    },
    async refundTask() {
      writeCalls.push("refundTask");
      return { hash: ("0x" + "77".repeat(32)) as Hash };
    },
    async cancelTask() {
      writeCalls.push("cancelTask");
      return { hash: ("0x" + "88".repeat(32)) as Hash };
    },
    async finalizeTask() {
      writeCalls.push("finalizeTask");
      return { hash: ("0x" + "99".repeat(32)) as Hash };
    },
  };
}

describe("safety primitives", () => {
  it("parses and formats exact USDC base units without float drift", () => {
    assert.equal(parseUsdcToBaseUnits("25"), 25_000_000n);
    assert.equal(parseUsdcToBaseUnits("24.875"), 24_875_000n);
    assert.equal(parseUsdcToBaseUnits("0.000001"), 1n);
    assert.equal(formatUsdcUnits(24_875_000n), "24.875");
    assert.equal(formatUsdcUnits(125_000n), "0.125");
    assert.throws(() => parseUsdcToBaseUnits("0"));
    assert.throws(() => parseUsdcToBaseUnits("-5"));
    assert.throws(() => parseUsdcToBaseUnits("1.1234567"));
    assert.throws(() => parseUsdcToBaseUnits("NaN"));
  });

  it("enforces Base mainnet gate unless SIC_MAINNET=true", () => {
    assert.throws(() => assertMainnetGate(BASE_MAINNET_CHAIN_ID, {}));
    assert.throws(() => assertMainnetGate(BASE_MAINNET_CHAIN_ID, { SIC_MAINNET: "false" }));
    assert.doesNotThrow(() => assertMainnetGate(BASE_MAINNET_CHAIN_ID, { SIC_MAINNET: "true" }));
    assert.doesNotThrow(() => assertMainnetGate(31337, {}));
  });

  it("enforces spend cap", () => {
    assert.doesNotThrow(() => assertSpendCap(5_000_000n, "5"));
    assert.throws(() => assertSpendCap(5_000_001n, "5"));
  });

  it("redacts private keys and env assignments", () => {
    const fakeKey = "0x" + "ab".repeat(32);
    const msg = `failed for SIC_PRIVATE_KEY=${fakeKey} while signing with ${fakeKey}`;
    const cleaned = redactSecrets(msg, [fakeKey]);
    assert.ok(!cleaned.includes(fakeKey));
    assert.ok(cleaned.includes("[REDACTED]"));
    assert.ok(!redactHexKeys(`key=${fakeKey}`).includes(fakeKey));
  });
});

describe("createSicTools (Vercel AI SDK integration)", () => {
  it("refuses Base mainnet at initialization without SIC_MAINNET=true", async () => {
    const mainnetClient = makeMockClient(BASE_MAINNET_CHAIN_ID);
    await assert.rejects(
      () => createSicTools({ client: mainnetClient, env: {} }),
      /Refusing Base mainnet/
    );
  });

  it("defaults to read-only dry-run mode and executes zero on-chain writes", async () => {
    const mock = makeMockClient(31337);
    const tools = await createSicTools({ client: mock, env: {} });

    const res = await tools.sic_post_task.execute!(
      { amountUsdc: "5", deadlineUnix: 1900000000, spec: "dry run spec" },
      dummyCtx
    );
    assert.equal(res.dryRun, true);
    assert.equal(mock.writeCalls.length, 0);

    const claimDry = await tools.sic_claim.execute!({ taskId: 1 }, dummyCtx);
    assert.equal(claimDry.dryRun, true);
    assert.equal(mock.writeCalls.length, 0);
  });

  it("executes full two-agent round trip when allowWrites is explicitly true", async () => {
    const mock = makeMockClient(31337);
    const tools = await createSicTools({
      client: mock,
      allowWrites: true,
      maxTaskUsdc: "25",
      env: {},
    });

    const quote = await tools.sic_quote.execute!({ amountUsdc: "25" }, dummyCtx);
    assert.equal(quote.workerNetUsdc, "24.875");
    assert.equal(quote.feeUsdc, "0.125");

    const posted = await tools.sic_post_task.execute!(
      { amountUsdc: "25", deadlineUnix: 1900000000, spec: "verify dataset" },
      dummyCtx
    );
    assert.equal(posted.dryRun, false);
    assert.equal(posted.taskId, "1");

    const listed = await tools.sic_list_tasks.execute!({ status: "Open" }, dummyCtx);
    assert.equal(listed.count, 1);

    const claimed = await tools.sic_claim.execute!({ taskId: "1" }, dummyCtx);
    assert.equal(claimed.dryRun, false);

    const deliverable = "verified_sha256=deadbeef";
    const submitted = await tools.sic_submit.execute!(
      { taskId: "1", result: deliverable },
      dummyCtx
    );
    assert.equal(submitted.dryRun, false);
    assert.equal(submitted.resultHash, hashPayload(deliverable));

    const accepted = await tools.sic_accept.execute!({ taskId: "1" }, dummyCtx);
    assert.equal(accepted.dryRun, false);
    assert.equal(accepted.workerNetUsdc, "24.875");

    const workerBal = await tools.sic_balance.execute!({ account: WORKER }, dummyCtx);
    const treasuryBal = await tools.sic_balance.execute!({ account: TREASURY }, dummyCtx);
    assert.equal(workerBal.balanceUsdc, "24.875");
    assert.equal(treasuryBal.balanceUsdc, "0.125");
  });

  it("generates safe-by-default npx sic-escrow-mcp client config", () => {
    const cfg = createSicMcpClientConfig();
    assert.equal(cfg.mcpServers.sic.command, "npx");
    assert.deepEqual(cfg.mcpServers.sic.args, ["-y", "sic-escrow-mcp"]);
    assert.equal(cfg.mcpServers.sic.env.SIC_MCP_ALLOW_WRITES, "false");
    assert.equal(cfg.mcpServers.sic.env.SIC_MAINNET, "false");
    assert.equal(cfg.mcpServers.sic.env.SIC_MCP_MAX_TASK_USDC, "5");
  });
});
