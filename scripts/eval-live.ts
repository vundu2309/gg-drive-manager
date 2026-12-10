import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { driveService } from "@/lib/drive-service";
import { searchDriveForAgent } from "@/lib/ai-search";
import type { DriveItem } from "@/types/drive";

interface LiveEvalQuery {
  query: string;
  relevantFileIds: string[];
  category: string;
  fileType?: "all" | "image" | "video" | "pdf" | "doc" | "spreadsheet" | "archive" | "folder";
  sortBy?: "relevance" | "newest" | "oldest" | "largest" | "smallest";
  limit?: number;
  includeTrash?: boolean;
  modifiedFrom?: string;
  modifiedTo?: string;
}

interface ModeMetrics {
  label: string;
  recall10: number;
  mrr: number;
  p50Ms: number;
  p95Ms: number;
  degradedCount: number;
  byCategory: Record<
    string,
    { n: number; recall10: number; mrr: number; p50Ms: number; p95Ms: number }
  >;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)
  );
  return Math.round(sorted[idx]);
}

async function evaluateMode(
  label: string,
  queries: LiveEvalQuery[],
  files: DriveItem[],
  userEmail: string | undefined
): Promise<ModeMetrics> {
  let hits = 0;
  let rrSum = 0;
  let degradedCount = 0;
  const allLatencies: number[] = [];

  const buckets = new Map<
    string,
    { n: number; hits: number; rrSum: number; latencies: number[] }
  >();

  for (const q of queries) {
    const start = performance.now();
    const res = await searchDriveForAgent({
      query: q.query,
      files,
      userEmail,
      fileType: q.fileType,
      sortBy: q.sortBy,
      limit: q.limit ?? 10,
      includeTrash: q.includeTrash,
      modifiedFrom: q.modifiedFrom,
      modifiedTo: q.modifiedTo,
    });
    const elapsed = performance.now() - start;
    allLatencies.push(elapsed);
    if (res.degraded) degradedCount++;

    const relevant = new Set(q.relevantFileIds);
    const returnedIds = res.items.slice(0, 10).map((f) => f.id);
    const firstRank = returnedIds.findIndex((id) => relevant.has(id));
    const hit = firstRank >= 0 ? 1 : 0;
    const rr = firstRank >= 0 ? 1 / (firstRank + 1) : 0;

    hits += hit;
    rrSum += rr;

    const b = buckets.get(q.category) || {
      n: 0,
      hits: 0,
      rrSum: 0,
      latencies: [],
    };
    b.n++;
    b.hits += hit;
    b.rrSum += rr;
    b.latencies.push(elapsed);
    buckets.set(q.category, b);
  }

  const byCategory: ModeMetrics["byCategory"] = {};
  for (const [cat, b] of buckets.entries()) {
    byCategory[cat] = {
      n: b.n,
      recall10: b.n > 0 ? b.hits / b.n : 0,
      mrr: b.n > 0 ? b.rrSum / b.n : 0,
      p50Ms: percentile(b.latencies, 50),
      p95Ms: percentile(b.latencies, 95),
    };
  }

  const total = queries.length || 1;
  return {
    label,
    recall10: hits / total,
    mrr: rrSum / total,
    p50Ms: percentile(allLatencies, 50),
    p95Ms: percentile(allLatencies, 95),
    degradedCount,
    byCategory,
  };
}

function printMetricsTable(metrics: ModeMetrics) {
  console.log(`\n=== ${metrics.label} ===`);
  console.log(
    `Overall | Recall@10: ${(metrics.recall10 * 100).toFixed(2)}% | MRR: ${metrics.mrr.toFixed(4)} | p50: ${metrics.p50Ms}ms | p95: ${metrics.p95Ms}ms | degraded: ${metrics.degradedCount}`
  );
  console.log(
    "Category".padEnd(18) +
      "N".padStart(4) +
      "Recall@10".padStart(12) +
      "MRR".padStart(10) +
      "p50 (ms)".padStart(11) +
      "p95 (ms)".padStart(11)
  );
  console.log("-".repeat(66));
  for (const [cat, s] of Object.entries(metrics.byCategory)) {
    console.log(
      cat.padEnd(18) +
        String(s.n).padStart(4) +
        `${(s.recall10 * 100).toFixed(1)}%`.padStart(12) +
        s.mrr.toFixed(4).padStart(10) +
        String(s.p50Ms).padStart(11) +
        String(s.p95Ms).padStart(11)
    );
  }
}

async function main() {
  const args = process.argv.slice(2);
  const compareMode = args.includes("--compare");
  const queriesPath = resolve(process.cwd(), "scripts/eval-live.queries.json");

  if (!existsSync(queriesPath)) {
    console.error(
      "Thiếu file scripts/eval-live.queries.json.\n" +
        "Hãy sao chép scripts/eval-live.queries.example.json -> scripts/eval-live.queries.json " +
        "và điền file ID thật từ Google Drive của bạn trước khi chạy."
    );
    process.exit(1);
  }

  const raw = readFileSync(queriesPath, "utf-8");
  const queries = JSON.parse(raw) as LiveEvalQuery[];
  if (!Array.isArray(queries) || queries.length === 0) {
    console.error("File scripts/eval-live.queries.json phải là mảng JSON không rỗng.");
    process.exit(1);
  }

  const userArg = args.find((a) => a.startsWith("--user="))?.slice("--user=".length);
  const ownerEmail = (
    userArg ||
    process.env.EVAL_USER_EMAIL ||
    process.env.ADMIN_EMAIL ||
    ""
  )
    .trim()
    .toLowerCase();
  if (!ownerEmail) {
    console.error(
      "Thiếu tài khoản đánh giá. Truyền --user=<email> hoặc đặt EVAL_USER_EMAIL / ADMIN_EMAIL trong .env.local."
    );
    process.exit(1);
  }

  console.log(
    `[eval-live] Đang tải danh sách tệp Drive cho ${queries.length} truy vấn...`
  );
  const files = await driveService.getSearchableFiles(false, {
    userEmail: ownerEmail,
    bypassCache: true,
  });
  if (files.length === 0) {
    console.error("[eval-live] Không tải được danh sách tệp từ Google Drive.");
    process.exit(1);
  }
  console.log(`[eval-live] Đã tải ${files.length} tệp. Bắt đầu đánh giá...`);

  const sqlMetrics = await evaluateMode(
    "Live SQL (pgvector + pg_trgm + RRF + Rerank)",
    queries,
    files,
    ownerEmail
  );
  printMetricsTable(sqlMetrics);

  if (compareMode) {
    // Compare against in-memory fallback path (bypassing Supabase SQL RPCs)
    const fallbackMetrics = await evaluateMode(
      "In-Memory Fallback (RAM cosine + computeLexicalScore)",
      queries,
      files,
      undefined
    );
    printMetricsTable(fallbackMetrics);

    const dRecall = (sqlMetrics.recall10 - fallbackMetrics.recall10) * 100;
    const dMrr = sqlMetrics.mrr - fallbackMetrics.mrr;
    console.log("\n=== So sánh (Live SQL vs In-Memory Fallback) ===");
    console.log(
      `Delta Recall@10: ${dRecall >= 0 ? "+" : ""}${dRecall.toFixed(2)}% | Delta MRR: ${dMrr >= 0 ? "+" : ""}${dMrr.toFixed(4)} | p50: ${sqlMetrics.p50Ms}ms vs ${fallbackMetrics.p50Ms}ms`
    );
  }
}

main().catch((err) => {
  console.error("[eval-live] Lỗi:", err instanceof Error ? err.message : err);
  process.exit(1);
});
