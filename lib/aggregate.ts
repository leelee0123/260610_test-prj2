import {
  CATEGORIES,
  type CategorySummary,
  type Segment,
  type Severity,
  type Verdict,
} from "./types";

/** 최고 심각도 → 종합 판정 등급. 0=통과 / 1~2=주의 / 3=경고 / 4~5=방영 불가 */
export function severityToVerdict(maxSeverity: Severity): Verdict {
  if (maxSeverity >= 4) return "방영 불가";
  if (maxSeverity === 3) return "경고";
  if (maxSeverity >= 1) return "주의";
  return "통과";
}

/** 구간 결과들을 종합 요약으로 집계한다. */
export function aggregate(segments: Segment[]) {
  let maxSeverity: Severity = 0;
  let violationCount = 0;
  let needsReviewCount = 0;
  let parseErrorCount = 0;

  const catMap = new Map<string, CategorySummary>();
  for (const c of CATEGORIES) {
    catMap.set(c, { category: c, count: 0, maxSeverity: 0 });
  }

  for (const s of segments) {
    if (s.status === "needsReview") needsReviewCount++;
    if (s.status === "parseError") parseErrorCount++;
    if (s.위반여부) {
      violationCount++;
      if (s.심각도 > maxSeverity) maxSeverity = s.심각도;
      if (s.카테고리) {
        const cs = catMap.get(s.카테고리)!;
        cs.count++;
        if (s.심각도 > cs.maxSeverity) cs.maxSeverity = s.심각도;
      }
    }
  }

  return {
    verdict: severityToVerdict(maxSeverity),
    maxSeverity,
    violationCount,
    needsReviewCount,
    parseErrorCount,
    segmentCount: segments.length,
    byCategory: Array.from(catMap.values()).filter((c) => c.count > 0),
  };
}
