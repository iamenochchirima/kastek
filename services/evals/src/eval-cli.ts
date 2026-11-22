import "dotenv/config";

type Json = Record<string, any>;

const base = (process.env.EVALS_API_URL ?? "http://127.0.0.1:4600").replace(/\/+$/, "");
const token = process.env.EVALS_OPERATOR_TOKEN?.trim();

function usage(): never {
  console.error(`Usage:
  evals run --dataset-version <id> --agent <ref> [--agent <ref>] [--k 1]
            [--judge-model deepseek/deepseek-v4.1-flash-1017] [--min-pass 0.8]
  evals compare <runId> --baseline <runId>
  evals artifacts <runId> [<runId>...] [--all] [--limit 20]

Environment: EVALS_API_URL, EVALS_OPERATOR_TOKEN`);
  process.exit(2);
}

function parse(argv: string[]): {
  command: string;
  positional: string[];
  flags: Map<string, string[]>;
} {
  const [command, ...rest] = argv;
  if (!command) usage();
  const positional: string[] = [];
  const flags = new Map<string, string[]>();
  for (let index = 0; index < rest.length; index += 1) {
    const value = rest[index]!;
    if (!value.startsWith("--")) {
      positional.push(value);
      continue;
    }
    const key = value.slice(2);
    const next = rest[index + 1];
    const flagValue = next && !next.startsWith("--") ? next : "true";
    if (next && !next.startsWith("--")) index += 1;
    flags.set(key, [...(flags.get(key) ?? []), flagValue]);
  }
  return { command, positional, flags };
}

function flag(flags: Map<string, string[]>, name: string): string | undefined {
  return flags.get(name)?.at(-1);
}

function flagAll(flags: Map<string, string[]>, name: string): string[] {
  return flags.get(name) ?? [];
}

async function request(path: string, init: RequestInit = {}): Promise<Json> {
  if (!token) {
    console.error("EVALS_OPERATOR_TOKEN is required");
    process.exit(2);
  }
  let response: Response;
  try {
    response = await fetch(`${base}${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${token}`,
        ...(init.body ? { "content-type": "application/json" } : {}),
      },
      signal: AbortSignal.timeout(120_000),
    });
  } catch {
    throw new Error(`Evaluation service is unreachable at ${base}`);
  }
  const raw = await response.text();
  let value: Json = {};
  try { value = raw ? JSON.parse(raw) as Json : {}; } catch { value = {}; }
  if (!response.ok) {
    throw new Error(String(value.error ?? `HTTP ${response.status}`));
  }
  return value;
}

function percent(value: unknown): string {
  return typeof value === "number" && Number.isFinite(value)
    ? `${Math.round(value * 100)}%`
    : "—";
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForRun(runId: string, timeoutSeconds: number): Promise<Json> {
  const deadline = Date.now() + timeoutSeconds * 1_000;
  while (true) {
    const value = await request(`/v1/eval-runs/${encodeURIComponent(runId)}`);
    const run = value.run as Json;
    if (run.status === "completed" || run.status === "failed" || run.status === "cancelled") {
      return run;
    }
    if (Date.now() >= deadline) throw new Error(`Run ${runId} did not settle in ${timeoutSeconds}s`);
    await sleep(2_000);
  }
}

function printRun(run: Json): void {
  const summary = run.summary as Json;
  console.log(`${run.id}  ${run.status}`);
  console.log(`  cases ${summary.cases}  attempts ${summary.attempts}  pass ${percent(summary.passRate)}  pass@k ${percent(summary.passAtK)}  pass^k ${percent(summary.passPowerK)}`);
  console.log(`  latency p50 ${summary.latencyP50 ?? "—"}ms  tokens ${summary.tokens}`);
  for (const attempt of (run.attempts ?? []) as Json[]) {
    const failed = (attempt.grades ?? []).filter((grade: Json) => !grade.passed);
    if (!failed.length && attempt.status === "completed") continue;
    console.log(`  FAIL ${attempt.caseKey} try ${attempt.attempt}: ${attempt.error ?? failed.map((grade: Json) => grade.criterion).join(", ")}`);
  }
}

async function runCommand(flags: Map<string, string[]>): Promise<number> {
  const datasetVersionId = flag(flags, "dataset-version");
  const agentRefIds = flagAll(flags, "agent");
  if (!datasetVersionId || !agentRefIds.length) usage();
  const k = Number(flag(flags, "k") ?? 1);
  const judgeModel = flag(flags, "judge-model") ?? "deepseek/deepseek-v4.1-flash-1017";
  const minPass = Number(flag(flags, "min-pass") ?? 0);
  const timeoutSeconds = Number(flag(flags, "timeout") ?? 300);
  const created = await request("/v1/eval-runs", {
    method: "POST",
    body: JSON.stringify({ datasetVersionId, agentRefIds, k, judgeModel }),
  });
  const runs = (created.runs ?? []) as Json[];
  console.log(`Started ${runs.length} run${runs.length === 1 ? "" : "s"} in batch ${created.batchId}`);
  let failed = false;
  for (const run of runs) {
    const detail = await waitForRun(String(run.id), timeoutSeconds);
    printRun(detail);
    const summary = detail.summary as Json;
    const passRate = summary?.passRate;
    const failedAttempts = Number(summary?.failed ?? 0);
    if (detail.status !== "completed" || failedAttempts > 0 ||
        (typeof passRate === "number" && passRate < minPass)) {
      failed = true;
    }
  }
  return failed ? 1 : 0;
}

async function compareCommand(positional: string[], flags: Map<string, string[]>): Promise<number> {
  const candidateId = positional[0];
  const baselineId = flag(flags, "baseline");
  if (!candidateId || !baselineId) usage();
  const value = await request(
    `/v1/eval-runs/${encodeURIComponent(candidateId)}/compare?baseline=${encodeURIComponent(baselineId)}`,
  );
  const comparison = value.comparison as Json;
  console.log(`baseline ${comparison.baselineRunId}  pass ${percent((comparison.baseline as Json).passRate)}`);
  console.log(`candidate ${comparison.candidateRunId}  pass ${percent((comparison.candidate as Json).passRate)}`);
  console.log(`fixed ${comparison.fixed}  regressed ${comparison.regressed}  unchanged ${comparison.unchanged}  new ${comparison.newCases}  missing ${comparison.missingCases}`);
  for (const item of (comparison.cases ?? []) as Json[]) {
    if (item.status === "regressed" || item.status === "fixed") {
      console.log(`  ${String(item.status).toUpperCase()} ${item.caseKey}`);
    }
  }
  return Number(comparison.regressed ?? 0) > 0 ? 1 : 0;
}

async function artifactsCommand(positional: string[], flags: Map<string, string[]>): Promise<number> {
  const all = flag(flags, "all") === "true";
  const limit = Number(flag(flags, "limit") ?? 20);
  if (!all && !positional.length) usage();
  let targets = positional;
  if (all) {
    const value = await request(`/v1/eval-runs?limit=${encodeURIComponent(String(limit))}`);
    targets = ((value.runs ?? []) as Json[])
      .filter((run) => ["completed", "failed", "cancelled"].includes(String(run.status)))
      .map((run) => String(run.id));
  }
  let failures = 0;
  for (const runId of targets) {
    try {
      const value = await request(`/v1/eval-runs/${encodeURIComponent(runId)}/artifacts`, {
        method: "POST",
      });
      const artifacts = value.artifacts as Json;
      console.log(`${runId}  ${artifacts.jobName}  ${(artifacts.files as Json[] | undefined)?.length ?? 0} files`);
      console.log(`  ${artifacts.directory}`);
    } catch (error) {
      failures += 1;
      console.error(`${runId}  ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return failures ? 1 : 0;
}

const parsed = parse(process.argv.slice(2));
try {
  let code: number;
  if (parsed.command === "run") code = await runCommand(parsed.flags);
  else if (parsed.command === "compare") code = await compareCommand(parsed.positional, parsed.flags);
  else if (parsed.command === "artifacts") code = await artifactsCommand(parsed.positional, parsed.flags);
  else usage();
  process.exit(code);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
