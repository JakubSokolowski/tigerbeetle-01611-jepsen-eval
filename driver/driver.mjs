import * as dns from "node:dns/promises";
import {
  AccountFlags,
  CreateAccountError,
  CreateTransferError,
  QueryFilterFlags,
  TransferFlags,
  createClient,
} from "tigerbeetle-node";
import * as sdk from "@jakubsokolowski/savescum";

const REPLICA_HOSTS = (process.env.TB_HOSTS ?? "tb0,tb1,tb2")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const TB_PORT = Number(process.env.TB_PORT ?? "3000");

const TREASURY_ID = 100n;
const USER_IDS = [1n, 2n, 3n, 4n, 5n, 6n, 7n, 8n];
const ALL_IDS = [TREASURY_ID, ...USER_IDS];
const LEDGER = 1;
const CODE_NORMAL = 10;
const CODE_PENDING = 20;
const INITIAL_FUND = 1000n;
const WORKER_COUNT = 3;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function resolveReplicaAddresses() {
  const addrs = [];
  for (const host of REPLICA_HOSTS) {
    let ip = "";
    for (let i = 0; i < 100; i++) {
      try {
        const res = await dns.lookup(host, { family: 4 });
        if (res?.address) {
          ip = res.address;
          break;
        }
      } catch {
        // retry
      }
      await sleep(100);
    }
    if (!ip) throw new Error(`failed to resolve TigerBeetle replica host ${host}`);
    addrs.push(`${ip}:${TB_PORT}`);
  }
  return addrs;
}

// Track committed normal/posted transfers for durability & query completeness checks
const committedTransfers = new Map(); // id (bigint) -> Transfer
const maxObservedAccounts = new Map(); // id (bigint) -> { debits_posted, credits_posted }
let nextTransferId = 1000n;

function allocTransferId() {
  const id = nextTransferId;
  nextTransferId += 1n;
  return id;
}

function makeAccount(id, flags, u64, u32) {
  return {
    id,
    debits_pending: 0n,
    debits_posted: 0n,
    credits_pending: 0n,
    credits_posted: 0n,
    user_data_128: 0n,
    user_data_64: u64,
    user_data_32: u32,
    reserved: 0,
    ledger: LEDGER,
    code: CODE_NORMAL,
    flags,
    timestamp: 0n,
  };
}

function makeTransfer({
  id,
  debit_account_id,
  credit_account_id,
  amount,
  pending_id = 0n,
  user_data_128 = 0n,
  user_data_64 = 0n,
  user_data_32 = 0,
  timeout = 0,
  code = CODE_NORMAL,
  flags = TransferFlags.none,
}) {
  return {
    id,
    debit_account_id,
    credit_account_id,
    amount,
    pending_id,
    user_data_128,
    user_data_64,
    user_data_32,
    timeout,
    ledger: LEDGER,
    code,
    flags,
    timestamp: 0n,
  };
}

async function seedCluster(client) {
  const accounts = [
    makeAccount(TREASURY_ID, AccountFlags.none, 99n, 99),
    ...USER_IDS.map((id) =>
      makeAccount(
        id,
        AccountFlags.debits_must_not_exceed_credits,
        (id % 3n) + 1n,
        Number((id % 2n) + 1n)
      )
    ),
  ];

  const accErrs = await client.createAccounts(accounts);
  for (const e of accErrs) {
    if (e.result !== CreateAccountError.exists) {
      throw new Error(`createAccounts failed at index ${e.index}: code=${e.result}`);
    }
  }

  const fundingTransfers = USER_IDS.map((uid, idx) =>
    makeTransfer({
      id: BigInt(idx + 1),
      debit_account_id: TREASURY_ID,
      credit_account_id: uid,
      amount: INITIAL_FUND,
      user_data_128: 1n,
      user_data_64: 1n,
      user_data_32: 1,
      code: CODE_NORMAL,
    })
  );
  const txErrs = await client.createTransfers(fundingTransfers);
  for (const e of txErrs) {
    if (e.result !== CreateTransferError.exists) {
      throw new Error(`seed createTransfers failed at index ${e.index}: code=${e.result}`);
    }
  }
  for (const t of fundingTransfers) {
    committedTransfers.set(t.id, t);
  }
}

async function opTransfer(client) {
  const fromIdx = sdk.randomInt(USER_IDS.length);
  let toIdx = sdk.randomInt(USER_IDS.length - 1);
  if (toIdx >= fromIdx) toIdx += 1;

  const id = allocTransferId();
  const amount = BigInt(sdk.drawInt(1, 50));
  const u128 = BigInt(sdk.drawInt(1, 3));
  const u64 = BigInt(sdk.drawInt(1, 4));
  const u32 = sdk.drawInt(1, 4);
  const transfer = makeTransfer({
    id,
    debit_account_id: USER_IDS[fromIdx],
    credit_account_id: USER_IDS[toIdx],
    amount,
    user_data_128: u128,
    user_data_64: u64,
    user_data_32: u32,
    code: CODE_NORMAL,
  });

  sdk.op("tb_transfer", {
    id: id.toString(),
    from: USER_IDS[fromIdx].toString(),
    to: USER_IDS[toIdx].toString(),
    amount: amount.toString(),
  });

  const errs = await client.createTransfers([transfer]);
  if (errs.length === 0) {
    committedTransfers.set(id, transfer);
    sdk.reachable("tb_transfer_committed");
  } else {
    const code = errs[0].result;
    const acceptable = code === CreateTransferError.exceeds_credits;
    sdk.always("tb_transfer_valid_result", acceptable, {
      id: id.toString(),
      errorCode: code,
    });
    if (code === CreateTransferError.exceeds_credits) {
      sdk.reachable("tb_transfer_rejected_overdraft");
    }
  }
}

async function opPendingLifecycle(client) {
  const fromIdx = sdk.randomInt(USER_IDS.length);
  let toIdx = sdk.randomInt(USER_IDS.length - 1);
  if (toIdx >= fromIdx) toIdx += 1;

  const pendingId = allocTransferId();
  const amount = BigInt(sdk.drawInt(1, 40));
  const u128 = BigInt(sdk.drawInt(1, 3));
  const u64 = BigInt(sdk.drawInt(1, 4));
  const u32 = sdk.drawInt(1, 4);
  const pendingTx = makeTransfer({
    id: pendingId,
    debit_account_id: USER_IDS[fromIdx],
    credit_account_id: USER_IDS[toIdx],
    amount,
    user_data_128: u128,
    user_data_64: u64,
    user_data_32: u32,
    code: CODE_PENDING,
    flags: TransferFlags.pending,
  });

  const errs = await client.createTransfers([pendingTx]);
  if (errs.length !== 0) return;
  committedTransfers.set(pendingId, pendingTx);
  sdk.reachable("tb_pending_created");

  const doPost = sdk.drawBool(0.5);
  const settleId = allocTransferId();
  const settleTx = makeTransfer({
    id: settleId,
    debit_account_id: USER_IDS[fromIdx],
    credit_account_id: USER_IDS[toIdx],
    amount,
    pending_id: pendingId,
    user_data_128: u128,
    user_data_64: u64,
    user_data_32: u32,
    code: CODE_PENDING,
    flags: doPost ? TransferFlags.post_pending_transfer : TransferFlags.void_pending_transfer,
  });
  const sErrs = await client.createTransfers([settleTx]);
  sdk.always("tb_pending_settle_succeeded", sErrs.length === 0, {
    pendingId: pendingId.toString(),
    doPost,
    err: sErrs[0]?.result,
  });
  if (sErrs.length === 0) {
    committedTransfers.set(settleId, settleTx);
    sdk.reachable(doPost ? "tb_pending_posted" : "tb_pending_voided");

    // Attempting the opposite action on the same pending_id MUST be rejected!
    const conflictId = allocTransferId();
    const conflictTx = makeTransfer({
      id: conflictId,
      debit_account_id: USER_IDS[fromIdx],
      credit_account_id: USER_IDS[toIdx],
      amount,
      pending_id: pendingId,
      code: CODE_PENDING,
      flags: doPost ? TransferFlags.void_pending_transfer : TransferFlags.post_pending_transfer,
    });
    const cErrs = await client.createTransfers([conflictTx]);
    const expectedErr = doPost
      ? CreateTransferError.pending_transfer_already_posted
      : CreateTransferError.pending_transfer_already_voided;
    sdk.always(
      "tb_pending_post_void_exclusive",
      cErrs.length === 1 && cErrs[0].result === expectedErr,
      {
        pendingId: pendingId.toString(),
        doPost,
        gotErr: cErrs[0]?.result ?? 0,
        expectedErr,
      }
    );
  }
}

async function opDuplicateIdCheck(client) {
  if (committedTransfers.size === 0) return;
  const keys = [...committedTransfers.keys()];
  const orig = committedTransfers.get(keys[sdk.randomInt(keys.length)]);
  if (!orig || orig.flags !== TransferFlags.none) return;

  const mutated = makeTransfer({
    id: orig.id,
    debit_account_id: orig.debit_account_id,
    credit_account_id: orig.credit_account_id,
    amount: orig.amount + 1n,
    user_data_128: orig.user_data_128,
    user_data_64: orig.user_data_64,
    user_data_32: orig.user_data_32,
    code: orig.code,
  });
  const errs = await client.createTransfers([mutated]);
  sdk.always(
    "tb_duplicate_id_rejected",
    errs.length === 1 && errs[0].result === CreateTransferError.exists_with_different_amount,
    {
      id: orig.id.toString(),
      gotErr: errs[0]?.result ?? 0,
    }
  );
  sdk.reachable("tb_duplicate_id_checked");
}

async function opLookupAndAudit(client) {
  const accounts = await client.lookupAccounts(ALL_IDS);
  sdk.always("tb_all_accounts_present", accounts.length === ALL_IDS.length, {
    got: accounts.length,
    expected: ALL_IDS.length,
  });
  if (accounts.length === ALL_IDS.length) {
    let postedNet = 0n;
    let pendingNet = 0n;
    for (const a of accounts) {
      postedNet += a.credits_posted - a.debits_posted;
      pendingNet += a.credits_pending - a.debits_pending;

      if (a.id !== TREASURY_ID) {
        sdk.always(
          "tb_no_overdraft",
          a.debits_posted + a.debits_pending <= a.credits_posted,
          {
            account: a.id.toString(),
            debits_posted: a.debits_posted.toString(),
            debits_pending: a.debits_pending.toString(),
            credits_posted: a.credits_posted.toString(),
          }
        );
      }

      const prev = maxObservedAccounts.get(a.id);
      if (prev) {
        sdk.always(
          "tb_account_posted_monotonic",
          a.debits_posted >= prev.debits_posted && a.credits_posted >= prev.credits_posted,
          {
            account: a.id.toString(),
            prevDebits: prev.debits_posted.toString(),
            gotDebits: a.debits_posted.toString(),
            prevCredits: prev.credits_posted.toString(),
            gotCredits: a.credits_posted.toString(),
          }
        );
      }
      maxObservedAccounts.set(a.id, {
        debits_posted:
          prev && prev.debits_posted > a.debits_posted ? prev.debits_posted : a.debits_posted,
        credits_posted:
          prev && prev.credits_posted > a.credits_posted ? prev.credits_posted : a.credits_posted,
      });
    }

    sdk.always("tb_double_entry_zero_sum", postedNet === 0n && pendingNet === 0n, {
      postedNet: postedNet.toString(),
      pendingNet: pendingNet.toString(),
    });
    sdk.reachable("tb_audit_passed");
  }

  // Verify durability of a random sample of committed transfers
  if (committedTransfers.size > 0) {
    const keys = [...committedTransfers.keys()];
    const sampleIds = [];
    const count = Math.min(8, keys.length);
    for (let i = 0; i < count; i++) {
      const id = keys[sdk.randomInt(keys.length)];
      if (!sampleIds.includes(id)) sampleIds.push(id);
    }
    const found = await client.lookupTransfers(sampleIds);
    const byId = new Map(found.map((t) => [t.id, t]));
    for (const id of sampleIds) {
      const exp = committedTransfers.get(id);
      const got = byId.get(id);
      const ok =
        got !== undefined &&
        got.amount === exp.amount &&
        got.debit_account_id === exp.debit_account_id &&
        got.credit_account_id === exp.credit_account_id &&
        got.ledger === exp.ledger &&
        got.code === exp.code;
      sdk.always("tb_transfer_durable", ok, {
        id: id.toString(),
        found: Boolean(got),
      });
    }
    sdk.reachable("tb_transfer_lookup_verified");
  }
}

async function opQueryTransfersCheck(client) {
  if (committedTransfers.size < 4) return;

  // Snapshot committedTransfers BEFORE issuing the query (strict serializability: every
  // transfer already acknowledged before the query starts MUST be visible to the query).
  const expectedSnapshot = [...committedTransfers.values()];

  const useU128 = sdk.drawBool(0.5);
  const useU64 = sdk.drawBool(0.6);
  const useU32 = sdk.drawBool(0.6);
  const useCode = sdk.drawBool(0.5);
  const reversed = sdk.drawBool(0.5);

  const filter = {
    user_data_128: useU128 ? BigInt(sdk.drawInt(1, 3)) : 0n,
    user_data_64: useU64 ? BigInt(sdk.drawInt(1, 4)) : 0n,
    user_data_32: useU32 ? sdk.drawInt(1, 4) : 0,
    ledger: LEDGER,
    code: useCode ? sdk.randomChoice([CODE_NORMAL, CODE_PENDING]) : 0,
    timestamp_min: 0n,
    timestamp_max: 0n,
    limit: 8190,
    flags: reversed ? QueryFilterFlags.reversed : QueryFilterFlags.none,
  };

  const results = await client.queryTransfers(filter);
  const resultIds = new Set(results.map((t) => t.id));

  for (const t of results) {
    const matches =
      (filter.user_data_128 === 0n || t.user_data_128 === filter.user_data_128) &&
      (filter.user_data_64 === 0n || t.user_data_64 === filter.user_data_64) &&
      (filter.user_data_32 === 0 || t.user_data_32 === filter.user_data_32) &&
      (filter.ledger === 0 || t.ledger === filter.ledger) &&
      (filter.code === 0 || t.code === filter.code);
    sdk.always("tb_query_matches_filter", matches, {
      id: t.id.toString(),
      filter: {
        u128: filter.user_data_128.toString(),
        u64: filter.user_data_64.toString(),
        u32: filter.user_data_32,
        code: filter.code,
      },
    });
  }

  const expectedMatching = expectedSnapshot.filter(
    (t) =>
      (filter.user_data_128 === 0n || t.user_data_128 === filter.user_data_128) &&
      (filter.user_data_64 === 0n || t.user_data_64 === filter.user_data_64) &&
      (filter.user_data_32 === 0 || t.user_data_32 === filter.user_data_32) &&
      (filter.ledger === 0 || t.ledger === filter.ledger) &&
      (filter.code === 0 || t.code === filter.code)
  );

  // Only check completeness when the total number of matching transfers is well below limit
  if (expectedMatching.length <= 4000) {
    const missing = expectedMatching.filter((t) => !resultIds.has(t.id));
    sdk.always("tb_query_no_missing_transfers", missing.length === 0, {
      expectedCount: expectedMatching.length,
      gotCount: results.length,
      missingSample: missing.slice(0, 3).map((t) => t.id.toString()),
      filter: {
        u128: filter.user_data_128.toString(),
        u64: filter.user_data_64.toString(),
        u32: filter.user_data_32,
        code: filter.code,
        reversed,
      },
    });
    if (missing.length === 0 && expectedMatching.length > 0) {
      sdk.reachable("tb_query_verified");
    }
  }
}

const WORKLOAD_FEATURES = [
  "transfer",
  "pending",
  "duplicate",
  "audit",
  "query",
];

async function workerLoop(client, enabled) {
  while (true) {
    const weighted = [];
    if (enabled.transfer) weighted.push([30, () => opTransfer(client)]);
    if (enabled.pending) weighted.push([18, () => opPendingLifecycle(client)]);
    if (enabled.duplicate) weighted.push([12, () => opDuplicateIdCheck(client)]);
    if (enabled.query) weighted.push([16, () => opQueryTransfersCheck(client)]);
    if (enabled.audit) weighted.push([20, () => opLookupAndAudit(client)]);
    if (weighted.length === 0) weighted.push([1, () => opLookupAndAudit(client)]);

    const action = sdk.drawWeighted(weighted);
    try {
      await action();
    } catch (err) {
      console.error("worker transient error:", err?.message ?? String(err));
    }
    await sleep(sdk.randomInt(20) + 5);
  }
}

async function main() {
  const addrs = await resolveReplicaAddresses();
  console.log(`driver: connecting to TigerBeetle 0.16.11 cluster: ${addrs.join(",")}`);
  const client = createClient({
    cluster_id: 0n,
    replica_addresses: addrs,
  });

  await seedCluster(client);
  await opLookupAndAudit(client);
  sdk.reachable("tb_setup_done");
  sdk.setupComplete();
  await sdk.flush();
  console.log("driver: setup_complete sent, starting TigerBeetle VSR workload");

  const prepared = await sdk.prepareWorkload({ defaultEngine: "swarm" });
  const features =
    prepared.engine === "swarm"
      ? sdk.swarmFeatures(WORKLOAD_FEATURES, {
          minActive: 3,
          allOnProbability: 0.3,
          probabilities: {
            transfer: 0.95,
            audit: 0.9,
            pending: 0.8,
            query: 0.85,
            duplicate: 0.7,
          },
        })
      : Object.fromEntries(WORKLOAD_FEATURES.map((f) => [f, true]));

  await Promise.all(Array.from({ length: WORKER_COUNT }, () => workerLoop(client, features)));
}

main().catch((err) => {
  console.error("tigerbeetle driver fatal:", err);
  process.exit(1);
});
