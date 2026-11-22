import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Pool } from "pg";
import { createPool } from "../src/db.js";
import {
  claimAttempts,
  completeAttempt,
  createCase,
  createDataset,
  createRun,
  finishRunIfDone,
  getRunDetail,
  insertGrades,
  upsertJudgeReview,
} from "../src/eval-store.js";
import { getJobHistory } from "../src/eval-history.js";
import {
  listRunArtifacts,
  readRunArtifact,
  writeRunArtifacts,
} from "../src/eval-artifacts.js";
import { migrate } from "../src/migrate.js";
import type { EvalsConfig } from "../src/config.js";

const databaseUrl = process.env.EVALS_TEST_DATABASE_URL;
const skip = databaseUrl
  ? false
  : "Set EVALS_TEST_DATABASE_URL to a disposable PostgreSQL database";

let pool: Pool | undefined;
let jobDir = "";
let sandboxId = "";
let agentRefId = "";

function db(): Pool {
  assert.ok(pool, "database pool is initialized");
  return pool;
}

function config(): EvalsConfig {
  return {
    environment: "test",
    databaseUrl: databaseUrl!,
    evalDatabaseUrl: databaseUrl!,
    productDatabaseUrl: databaseUrl!,
    host: "127.0.0.1",
    port: 4600,
    operatorToken: "evals-test-operator-token-000000000000",
    repoRoot: process.cwd(),
    jobDir,
    codeRevisionOverride: "test-revision",
    imageDigest: "test-image",
    runtimeVersion: "1.7.13",
    modelId: "test-model",
    adapterVersions: { core: "1" },
    evalDatabase: {
      host: "127.0.0.1",
      port: 5432,
      database: "evals",
      role: "evals_admin",
    },
    productDatabase: {
      host: "127.0.0.1",
      port: 5432,
      database: "agents",
      role: "agents_admin",
    },
    billingEnforcement: "sandbox",
    modelMode: "deterministic",
    identityMode: "seed",
    networkPolicy: "loopback",
  };
}

async function completeRun(runId: string, count = 4): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    const [attempt] = await claimAttempts(db(), 1);
    assert.ok(attempt, "expected a claimable trial");
    const passed = attempt.attempt === 1;
    await completeAttempt(db(), attempt.id, {
      status: "completed",
      latencyMs: 1_000 * attempt.attempt,
      tokens: 100 * attempt.attempt,
      transcript: [
        { id: `${attempt.id}:user`, role: "user", text: "Say hello" },
        { id: `${attempt.id}:assistant`, role: "assistant", text: passed ? "hello" : "no" },
      ],
      trace: {
        turns: [{
          task: {
            id: `task-${attempt.id}`,
            state: "completed",
            elapsedMs: 900,
            modelCalls: 1,
            toolCalls: 1,
            tokensUsed: 100,
          },
          operations: [
            {
              operationId: `${attempt.id}:tool`,
              kind: "tool",
              name: "search",
              state: passed ? "completed" : "failed",
              durationMs: 10,
            },
            {
              operationId: `${attempt.id}:model`,
              kind: "model",
              name: "generate",
              state: "completed",
              durationMs: 800,
            },
          ],
          events: [{ sequence: 1, kind: "tool.completed", payload: { ok: passed } }],
        }],
      },
    });
    await insertGrades(db(), attempt.id, [
      {
        graderKey: "contains",
        criterion: "contains hello",
        passed,
        score: passed ? 1 : 0,
        evidence: { expected: "hello" },
        rationale: passed ? "Matched" : "Missing hello",
      },
      {
        graderKey: "judge",
        criterion: "quality",
        graderType: "judge",
        passed,
        score: passed ? 0.9 : 0.2,
        evidence: { quote: passed ? "hello" : "no", model: "test/judge" },
        rationale: passed ? "Clear" : "Missing policy",
      },
    ]);
  }
  await finishRunIfDone(db(), runId);
}

before(async () => {
  if (!databaseUrl) return;
  jobDir = await mkdtemp(join(tmpdir(), "evals-job-"));
  await migrate(databaseUrl);
  pool = createPool(databaseUrl);
  await db().query(
    `TRUNCATE evals.eval_judge_reviews, evals.eval_grades, evals.eval_attempts,
       evals.eval_runs, evals.eval_cases, evals.eval_dataset_versions,
       evals.eval_datasets, evals.agent_refs, evals.workspace_refs, evals.sandboxes
     CASCADE`,
  );
  sandboxId = randomUUID();
  const workspaceRefId = randomUUID();
  agentRefId = randomUUID();
  await db().query("INSERT INTO evals.sandboxes(id, product) VALUES($1, 'agents')", [sandboxId]);
  await db().query(
    `INSERT INTO evals.workspace_refs(id, sandbox_id, product_workspace_id)
     VALUES($1, $2, 'workspace-artifact-test')`,
    [workspaceRefId, sandboxId],
  );
  await db().query(
    `INSERT INTO evals.agent_refs(
       id, sandbox_id, workspace_ref_id, product_agent_id, product_version_id,
       composition_digest, model_routes_digest
     ) VALUES($1, $2, $3, 'product-agent', 'version-1', $4, $5)`,
    [agentRefId, sandboxId, workspaceRefId, "a".repeat(64), "b".repeat(64)],
  );
});

after(async () => {
  await pool?.end();
  if (jobDir) await rm(jobDir, { recursive: true, force: true });
});

test("writes a Harbor-style job bundle and rejects unsafe reads", { skip }, async () => {
  const dataset = await createDataset(db(), { name: "Sandwich Baron support", product: "agents" });
  const version = dataset.versions[0]!;
  await createCase(db(), version.id, {
    key: "alpha",
    name: "Alpha case",
    turns: ["Say hello"],
    graders: [{ type: "contains", value: ["hello"] }],
    tags: ["smoke"],
    severity: "medium",
  });
  await createCase(db(), version.id, {
    key: "beta",
    name: "Beta case",
    turns: ["Say hello"],
    graders: [{ type: "contains", value: ["hello"] }],
    tags: ["smoke"],
    severity: "high",
  });
  const run = await createRun(db(), {
    datasetVersionId: version.id,
    sandboxId,
    agentRefId,
    k: 2,
    manifest: {
      agent: { name: "Test agent", productAgentId: "product-agent", productVersionId: "version-1" },
      environment: { kind: "sandbox", product: "agents" },
      dataset: { versionId: version.id, version: 1 },
    },
    judgeModel: "test/judge",
  });
  await completeRun(run.id);

  const detail = await getRunDetail(db(), run.id);
  assert.ok(detail);
  assert.equal(detail.status, "completed");
  assert.equal(detail.attempts.length, 4);
  const judgeGrade = detail.attempts.flatMap((attempt) => attempt.grades)
    .find((grade) => grade.graderType === "judge");
  assert.ok(judgeGrade);
  await upsertJudgeReview(db(), judgeGrade.id, "owner", true, "matches");

  const index = await writeRunArtifacts(config(), db(), run.id);
  assert.ok(index);
  assert.equal(index.jobName.startsWith("sandwich-baron-support__test-agent__"), true);
  assert.equal(index.directory.startsWith(jobDir), true);
  assert.equal(index.files.length > 20, true);

  const paths = new Set(index.files.map((file) => file.path));
  for (const path of [
    "config.json",
    "lock.json",
    "result.json",
    "summary.md",
    "trials.csv",
    "dataset.json",
    "metrics.json",
    "calibration.json",
    "history.json",
    "alpha__test-agent__attempt-1/config.json",
    "alpha__test-agent__attempt-1/result.json",
    "alpha__test-agent__attempt-1/agent/trajectory.json",
    "alpha__test-agent__attempt-1/agent/trajectory.md",
    "alpha__test-agent__attempt-1/agent/transcript.md",
    "alpha__test-agent__attempt-1/verifier/grades.json",
    "alpha__test-agent__attempt-1/verifier/reward.txt",
    "alpha__test-agent__attempt-1/artifacts/manifest.json",
    "beta__test-agent__attempt-2/verifier/reward.txt",
  ]) {
    assert.equal(paths.has(path), true, `missing ${path}`);
  }

  const result = JSON.parse(await readFile(join(index.directory, "result.json"), "utf8"));
  assert.equal(result.schemaVersion, "kasitek-eval-job-result.v1");
  assert.equal(result.trials.length, 4);
  assert.equal(result.history.total, 1);
  assert.equal(result.summary.passRate, 0.5);
  assert.ok(result.outcomes.passRateInterval);

  const summary = await readFile(join(index.directory, "summary.md"), "utf8");
  assert.equal(summary.includes("Pass rate 95% CI"), true);
  assert.equal(summary.includes("## Verifiers"), true);
  assert.equal(summary.includes("## History"), true);
  assert.equal(summary.includes("Missing policy"), true);

  const csv = await readFile(join(index.directory, "trials.csv"), "utf8");
  assert.equal(csv.trim().split("\n").length, 5);

  const rewardOne = await readFile(join(index.directory, "alpha__test-agent__attempt-1/verifier/reward.txt"), "utf8");
  const rewardTwo = await readFile(join(index.directory, "alpha__test-agent__attempt-2/verifier/reward.txt"), "utf8");
  assert.equal(rewardOne.trim(), "1");
  assert.equal(rewardTwo.trim(), "0");

  const trajectory = JSON.parse(await readFile(join(index.directory, "alpha__test-agent__attempt-1/agent/trajectory.json"), "utf8"));
  assert.equal(trajectory.schemaVersion, "kasitek-eval-trajectory.v1");
  assert.equal(trajectory.turns.length, 1);
  assert.equal(trajectory.turns[0].operations.length, 2);

  const listed = await listRunArtifacts(config(), db(), run.id);
  assert.ok(listed);
  assert.deepEqual(listed.files, index.files);
  const read = await readRunArtifact(config(), db(), run.id, "summary.md");
  assert.ok(read);
  assert.equal(read.contentType.startsWith("text/markdown"), true);
  assert.equal(read.content.toString("utf8").includes("Job"), true);

  const history = await getJobHistory(db(), run.id);
  assert.ok(history);
  assert.equal(history.total, 1);
  assert.equal(history.jobs[0]!.runId, run.id);

  const regenerated = await writeRunArtifacts(config(), db(), run.id);
  assert.ok(regenerated);
  assert.equal(regenerated.files.length, index.files.length);

  const secondDataset = await createDataset(db(), { name: "Traversal", product: "agents" });
  const secondVersion = secondDataset.versions[0]!;
  await createCase(db(), secondVersion.id, {
    key: "only",
    name: "Only case",
    turns: ["hello"],
    graders: [{ type: "contains", value: ["hello"] }],
  });
  const secondRun = await createRun(db(), {
    datasetVersionId: secondVersion.id,
    sandboxId,
    agentRefId,
    k: 1,
    manifest: {
      agent: { name: "Traversal agent" },
      environment: { kind: "sandbox" },
    },
  });
  await completeRun(secondRun.id, 1);
  const secondIndex = await writeRunArtifacts(config(), db(), secondRun.id);
  assert.ok(secondIndex);
  await symlink("/etc/passwd", join(secondIndex.directory, "escape"));

  assert.equal(await readRunArtifact(config(), db(), secondRun.id, "../config.json"), null);
  assert.equal(await readRunArtifact(config(), db(), secondRun.id, "/etc/passwd"), null);
  assert.equal(await readRunArtifact(config(), db(), secondRun.id, "alpha/../../config.json"), null);
  assert.equal(await readRunArtifact(config(), db(), secondRun.id, "escape"), null);
  assert.equal(await readRunArtifact(config(), db(), secondRun.id, "only__traversal-agent__attempt-1"), null);
  assert.equal(await readRunArtifact(config(), db(), secondRun.id, "missing.md"), null);
  assert.equal(await listRunArtifacts(config(), db(), randomUUID()), null);
});
