import { tool } from "ai";
import { z } from "zod";
import {
  asAddress,
  createSicClient,
  createSicReader,
  hashPayload,
  type SicClient,
  type SicReader,
  type TaskView,
} from "sic-escrow-mcp";

type EvmAddress = TaskView["poster"];
import {
  assertMainnetGate,
  assertSpendCap,
  DEFAULT_MAX_TASK_USDC,
  formatUsdcUnits,
  parseUsdcToBaseUnits,
  redactSecrets,
} from "./safety.js";

export type SicToolsOptions = {
  /** RPC endpoint (e.g. http://127.0.0.1:18545 for local Anvil or Base RPC). */
  rpcUrl?: string;
  /** SICEscrow contract address. */
  escrow?: string;
  /** USDC (or MockUSDC) token address. */
  usdc?: string;
  /** Optional signer private key. Never logged or returned. */
  privateKey?: string;
  /** Must be explicitly true to execute state-changing transactions. Defaults to false (dry-run). */
  allowWrites?: boolean;
  /** Client-side per-task USDC spend limit. Defaults to "5". */
  maxTaskUsdc?: string;
  /** Environment variables map for SIC_MAINNET check. Defaults to process.env. */
  env?: Record<string, string | undefined>;
  /** Optional pre-built reader/client injection (useful for testing). */
  reader?: SicReader;
  client?: SicClient;
};

export type SerializedTask = {
  id: string;
  poster: EvmAddress;
  worker: EvmAddress;
  amountUnits: string;
  amountUsdc: string;
  deadline: string;
  postedAt: string;
  submittedAt: string;
  feeBpsSnapshot: number;
  status: number;
  statusName: string;
  specHash: string;
  resultHash: string;
  disputeReasonHash: string;
};

function serializeTask(t: TaskView): SerializedTask {
  return {
    id: t.id.toString(),
    poster: t.poster,
    worker: t.worker,
    amountUnits: t.amount.toString(),
    amountUsdc: formatUsdcUnits(t.amount),
    deadline: t.deadline.toString(),
    postedAt: t.postedAt.toString(),
    submittedAt: t.submittedAt.toString(),
    feeBpsSnapshot: t.feeBpsSnapshot,
    status: t.status,
    statusName: t.statusName,
    specHash: t.specHash,
    resultHash: t.resultHash,
    disputeReasonHash: t.disputeReasonHash,
  };
}

function safeError(err: unknown, secrets: string[]): Error {
  const raw = err instanceof Error ? err.message : String(err);
  return new Error(redactSecrets(raw, secrets));
}

/**
 * Creates a Vercel AI SDK toolset backed by the published `sic-escrow-mcp` SDK.
 *
 * Safety defaults:
 * - Read-only / dry-run unless `allowWrites: true` AND a signer is configured.
 * - Refuses Base mainnet (chainId 8453) unless `SIC_MAINNET=true`.
 * - Enforces `maxTaskUsdc` spend cap (default 5 USDC) before posting.
 * - Never prints or returns private key material.
 */
export async function createSicTools(options: SicToolsOptions) {
  const env = options.env ?? process.env;
  const allowWrites = options.allowWrites === true;
  const maxTaskUsdc = options.maxTaskUsdc ?? DEFAULT_MAX_TASK_USDC;
  const secrets = options.privateKey ? [options.privateKey] : [];

  let reader: SicReader;
  let client: SicClient | undefined = options.client;

  if (options.reader) {
    reader = options.reader;
    assertMainnetGate(reader.chainId, env);
  } else if (client) {
    reader = client;
    assertMainnetGate(reader.chainId, env);
  } else {
    if (!options.rpcUrl || !options.escrow || !options.usdc) {
      throw new Error("createSicTools requires rpcUrl, escrow, and usdc (or an injected reader/client).");
    }
    const escrowAddr = asAddress(options.escrow, "escrow");
    const usdcAddr = asAddress(options.usdc, "usdc");

    if (options.privateKey) {
      client = await createSicClient({
        rpcUrl: options.rpcUrl,
        escrow: escrowAddr,
        usdc: usdcAddr,
        privateKey: options.privateKey,
      });
      reader = client;
    } else {
      reader = await createSicReader({
        rpcUrl: options.rpcUrl,
        escrow: escrowAddr,
        usdc: usdcAddr,
      });
    }
    assertMainnetGate(reader.chainId, env);
  }

  function requireWriteMode(action: string, preview: Record<string, unknown>) {
    assertMainnetGate(reader.chainId, env);
    if (!allowWrites || !client) {
      return {
        dryRun: true as const,
        action,
        reason: !allowWrites
          ? "Writes are disabled by default (set allowWrites: true to execute on-chain)."
          : "No signer privateKey configured; running in read-only dry-run mode.",
        preview,
      };
    }
    return null;
  }

  return {
    sic_config: tool({
      description: "Read the SIC escrow contract configuration, caps, fee basis points, and chain id.",
      inputSchema: z.object({}),
      execute: async () => {
        try {
          const cfg = await reader.readConfig();
          return {
            chainId: cfg.chainId,
            escrow: cfg.escrow,
            usdc: cfg.usdc,
            feeRecipient: cfg.feeRecipient,
            arbiter: cfg.arbiter,
            feeBps: cfg.feeBps,
            maxFeeBps: cfg.maxFeeBps,
            reviewWindowSecs: cfg.reviewWindow.toString(),
            newTasksPaused: cfg.newTasksPaused,
            nextTaskId: cfg.nextTaskId.toString(),
            totalEscrowedUsdc: formatUsdcUnits(cfg.totalEscrowed),
            maxTaskAmountUsdc: formatUsdcUnits(cfg.maxTaskAmount),
            maxTotalEscrowedUsdc: formatUsdcUnits(cfg.maxTotalEscrowed),
            version: cfg.version,
            writesEnabled: allowWrites && Boolean(client),
            maxTaskUsdcCap: maxTaskUsdc,
          };
        } catch (err) {
          throw safeError(err, secrets);
        }
      },
    }),

    sic_quote: tool({
      description: "Quote the SIC protocol fee and net worker payout for a USDC task amount.",
      inputSchema: z.object({
        amountUsdc: z.string().describe('USDC amount as a decimal string, e.g. "25" or "5.5"'),
      }),
      execute: async ({ amountUsdc }) => {
        try {
          const units = parseUsdcToBaseUnits(amountUsdc);
          const q = await reader.quoteFee(units);
          return {
            amountUsdc: formatUsdcUnits(units),
            amountUnits: units.toString(),
            feeUsdc: formatUsdcUnits(q.fee),
            feeUnits: q.fee.toString(),
            workerNetUsdc: formatUsdcUnits(q.workerNet),
            workerNetUnits: q.workerNet.toString(),
          };
        } catch (err) {
          throw safeError(err, secrets);
        }
      },
    }),

    sic_list_tasks: tool({
      description: "List tasks currently recorded in the SIC escrow contract, optionally filtered by status.",
      inputSchema: z.object({
        status: z
          .enum(["Open", "Assigned", "Submitted", "Disputed", "Accepted", "Refunded", "Resolved", "Cancelled"])
          .optional()
          .describe("Optional status filter"),
      }),
      execute: async ({ status }) => {
        try {
          const tasks = await reader.listTasks();
          const filtered = status ? tasks.filter((t) => t.statusName === status) : tasks;
          return {
            count: filtered.length,
            tasks: filtered.map(serializeTask),
          };
        } catch (err) {
          throw safeError(err, secrets);
        }
      },
    }),

    sic_read_task: tool({
      description: "Read full details for a single SIC task by numeric task ID.",
      inputSchema: z.object({
        taskId: z.union([z.string(), z.number()]).describe("Numeric task ID, e.g. 1"),
      }),
      execute: async ({ taskId }) => {
        try {
          const id = BigInt(taskId);
          const task = await reader.readTask(id);
          return serializeTask(task);
        } catch (err) {
          throw safeError(err, secrets);
        }
      },
    }),

    sic_balance: tool({
      description: "Read the USDC token balance for an address on the configured chain.",
      inputSchema: z.object({
        account: z.string().describe("0x EVM address to query"),
      }),
      execute: async ({ account }) => {
        try {
          const addr = asAddress(account, "account");
          const bal = await reader.balanceOf(addr);
          return {
            account: addr,
            balanceUnits: bal.toString(),
            balanceUsdc: formatUsdcUnits(bal),
          };
        } catch (err) {
          throw safeError(err, secrets);
        }
      },
    }),

    sic_post_task: tool({
      description:
        "Post a new USDC-escrowed task (optionally pre-assigned to a specific worker). Returns a dry-run quote unless allowWrites is enabled.",
      inputSchema: z.object({
        amountUsdc: z.string().describe('Escrow reward in USDC, e.g. "25"'),
        deadlineUnix: z.number().int().positive().describe("Unix timestamp (seconds) in the future"),
        spec: z.string().min(1).describe("Task specification text (hashed on-chain with keccak256)"),
        worker: z.string().optional().describe("Optional 0x worker address for direct postAndAssign"),
      }),
      execute: async ({ amountUsdc, deadlineUnix, spec, worker }) => {
        try {
          const units = parseUsdcToBaseUnits(amountUsdc);
          assertSpendCap(units, maxTaskUsdc);
          const quote = await reader.quoteFee(units);
          const specHash = hashPayload(spec);
          const workerAddr = worker ? asAddress(worker, "worker") : undefined;

          const dry = requireWriteMode(workerAddr ? "postAndAssign" : "postTask", {
            amountUsdc: formatUsdcUnits(units),
            feeUsdc: formatUsdcUnits(quote.fee),
            workerNetUsdc: formatUsdcUnits(quote.workerNet),
            deadlineUnix,
            specHash,
            worker: workerAddr ?? null,
          });
          if (dry) return dry;

          const res = workerAddr
            ? await client!.postAndAssign(units, BigInt(deadlineUnix), spec, workerAddr)
            : await client!.postTask(units, BigInt(deadlineUnix), spec);
          return {
            dryRun: false as const,
            taskId: res.taskId.toString(),
            txHash: res.hash,
            specHash,
            amountUsdc: formatUsdcUnits(units),
            workerNetUsdc: formatUsdcUnits(quote.workerNet),
          };
        } catch (err) {
          throw safeError(err, secrets);
        }
      },
    }),

    sic_claim: tool({
      description: "Claim an Open SIC task as the worker. Returns a dry-run preview unless allowWrites is enabled.",
      inputSchema: z.object({
        taskId: z.union([z.string(), z.number()]).describe("Numeric task ID to claim"),
      }),
      execute: async ({ taskId }) => {
        try {
          const id = BigInt(taskId);
          const dry = requireWriteMode("claimTask", { taskId: id.toString() });
          if (dry) return dry;
          const res = await client!.claimTask(id);
          return { dryRun: false as const, taskId: id.toString(), txHash: res.hash };
        } catch (err) {
          throw safeError(err, secrets);
        }
      },
    }),

    sic_submit: tool({
      description: "Submit work result text (hashed on-chain) for an Assigned SIC task.",
      inputSchema: z.object({
        taskId: z.union([z.string(), z.number()]).describe("Numeric task ID"),
        result: z.string().min(1).describe("Result payload text to hash and commit on-chain"),
      }),
      execute: async ({ taskId, result }) => {
        try {
          const id = BigInt(taskId);
          const resultHash = hashPayload(result);
          const dry = requireWriteMode("submitResult", { taskId: id.toString(), resultHash });
          if (dry) return dry;
          const res = await client!.submitResult(id, result);
          return { dryRun: false as const, taskId: id.toString(), resultHash, txHash: res.hash };
        } catch (err) {
          throw safeError(err, secrets);
        }
      },
    }),

    sic_accept: tool({
      description: "Accept a Submitted SIC task as the poster, releasing USDC payout to the worker.",
      inputSchema: z.object({
        taskId: z.union([z.string(), z.number()]).describe("Numeric task ID to accept"),
      }),
      execute: async ({ taskId }) => {
        try {
          const id = BigInt(taskId);
          const preview = await reader.previewRelease(id);
          const dry = requireWriteMode("acceptTask", {
            taskId: id.toString(),
            workerNetUsdc: formatUsdcUnits(preview.workerNet),
            feeUsdc: formatUsdcUnits(preview.fee),
          });
          if (dry) return dry;
          const res = await client!.acceptTask(id);
          return {
            dryRun: false as const,
            taskId: id.toString(),
            txHash: res.hash,
            workerNetUsdc: formatUsdcUnits(preview.workerNet),
            feeUsdc: formatUsdcUnits(preview.fee),
          };
        } catch (err) {
          throw safeError(err, secrets);
        }
      },
    }),

    sic_refund: tool({
      description: "Refund an expired SIC task back to the poster after its deadline.",
      inputSchema: z.object({
        taskId: z.union([z.string(), z.number()]).describe("Numeric task ID to refund"),
      }),
      execute: async ({ taskId }) => {
        try {
          const id = BigInt(taskId);
          const dry = requireWriteMode("refundTask", { taskId: id.toString() });
          if (dry) return dry;
          const res = await client!.refundTask(id);
          return { dryRun: false as const, taskId: id.toString(), txHash: res.hash };
        } catch (err) {
          throw safeError(err, secrets);
        }
      },
    }),

    sic_cancel: tool({
      description: "Cancel an unclaimed Open SIC task and return escrowed USDC to the poster.",
      inputSchema: z.object({
        taskId: z.union([z.string(), z.number()]).describe("Numeric task ID to cancel"),
      }),
      execute: async ({ taskId }) => {
        try {
          const id = BigInt(taskId);
          const dry = requireWriteMode("cancelTask", { taskId: id.toString() });
          if (dry) return dry;
          const res = await client!.cancelTask(id);
          return { dryRun: false as const, taskId: id.toString(), txHash: res.hash };
        } catch (err) {
          throw safeError(err, secrets);
        }
      },
    }),

    sic_finalize: tool({
      description: "Finalize a Submitted SIC task after the 3-day review window expires.",
      inputSchema: z.object({
        taskId: z.union([z.string(), z.number()]).describe("Numeric task ID to finalize"),
      }),
      execute: async ({ taskId }) => {
        try {
          const id = BigInt(taskId);
          const dry = requireWriteMode("finalizeTask", { taskId: id.toString() });
          if (dry) return dry;
          const res = await client!.finalizeTask(id);
          return { dryRun: false as const, taskId: id.toString(), txHash: res.hash };
        } catch (err) {
          throw safeError(err, secrets);
        }
      },
    }),
  };
}

export type SicMcpConfigOptions = {
  rpcUrl?: string;
  escrowAddress?: string;
  usdcAddress?: string;
  allowWrites?: boolean;
  maxTaskUsdc?: string;
  enableMainnet?: boolean;
};

/**
 * Generates a safe-by-default stdio MCP server configuration invoking `npx -y sic-escrow-mcp`
 * for Claude Desktop, Cursor, or Vercel AI SDK `@ai-sdk/mcp` clients.
 */
export function createSicMcpClientConfig(opts: SicMcpConfigOptions = {}) {
  return {
    mcpServers: {
      sic: {
        command: "npx",
        args: ["-y", "sic-escrow-mcp"],
        env: {
          SIC_RPC_URL: opts.rpcUrl ?? "https://mainnet.base.org",
          SIC_ESCROW_ADDRESS: opts.escrowAddress ?? "0x6a156bb17046cb941b79ac7691b242163f98a472",
          SIC_USDC_ADDRESS: opts.usdcAddress ?? "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
          SIC_MAINNET: opts.enableMainnet ? "true" : "false",
          SIC_MCP_ALLOW_WRITES: opts.allowWrites ? "true" : "false",
          SIC_MCP_MAX_TASK_USDC: opts.maxTaskUsdc ?? DEFAULT_MAX_TASK_USDC,
        },
      },
    },
  };
}
