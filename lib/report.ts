import { mkdir, writeFile, copyFile, rename } from "node:fs/promises";
import path from "node:path";
import type { ReviewReport, Segment } from "./types";

const REPORTS_ROOT = path.join(process.cwd(), "reports");

/** 파일명에 안전한 문자열로 변환 */
function safeName(name: string): string {
  return name.replace(/\.[^.]+$/, "").replace(/[^\w가-힣.-]+/g, "_");
}

/** CSV 셀 이스케이프 */
function csvCell(v: string | number): string {
  const s = String(v);
  if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

/** 위반/검토필요 구간만 CSV 로 (BOM 포함, Excel 한글 호환). */
function buildCsv(segments: Segment[]): string {
  const header = ["시작", "끝", "카테고리", "심각도", "사유", "자막", "대표프레임", "상태"];
  const rows = segments
    .filter((s) => s.위반여부 || s.status === "needsReview")
    .map((s) =>
      [
        s.startLabel,
        s.endLabel,
        s.카테고리 ?? "",
        s.심각도,
        s.사유,
        s.transcriptText,
        s.keyFrameFile,
        s.status,
      ]
        .map(csvCell)
        .join(","),
    );
  return "﻿" + [header.join(","), ...rows].join("\n");
}

interface WriteOpts {
  /** 처리에 사용한 원본 영상의 임시 경로 (리포트 폴더로 이동됨) */
  sourcePath: string;
  /** 프레임 파일명 → 절대경로 (대표프레임 복사용) */
  frameLocations: Record<string, string>;
  /** 폴더명 타임스탬프 */
  timestamp: string;
}

/**
 * 검수 결과물을 reports/<영상명>_<타임스탬프>/ 에 저장한다.
 * - report.json: 전체 리포트
 * - violations.csv: 위반/검토필요 구간 목록
 * - source.<ext>: 원본 영상(구간 재생용) — .tmp 에서 이동
 * - 위반/검토필요 구간 대표 프레임 이미지 복사
 * @returns { reportDir(절대경로), sourceFile }
 */
export async function writeReport(
  report: Omit<ReviewReport, "reportDir">,
  opts: WriteOpts,
): Promise<{ reportDir: string; sourceFile: string }> {
  const dirName = `${safeName(report.video.name)}_${opts.timestamp}`;
  const reportDir = path.join(REPORTS_ROOT, dirName);
  await mkdir(reportDir, { recursive: true });

  // 원본 영상 이동 (자체완결 리포트)
  const ext = path.extname(opts.sourcePath) || ".mp4";
  const sourceFile = `source${ext}`;
  const sourceDest = path.join(reportDir, sourceFile);
  try {
    await rename(opts.sourcePath, sourceDest);
  } catch {
    // 다른 볼륨 등으로 rename 실패 시 복사 폴백
    await copyFile(opts.sourcePath, sourceDest);
  }

  const full: ReviewReport = {
    ...report,
    video: { ...report.video, sourceFile },
    reportDir,
  };

  await writeFile(path.join(reportDir, "report.json"), JSON.stringify(full, null, 2), "utf-8");
  await writeFile(path.join(reportDir, "violations.csv"), buildCsv(report.segments), "utf-8");

  // 위반/검토필요 구간 대표 프레임 복사
  const flagged = report.segments.filter((s) => s.위반여부 || s.status === "needsReview");
  for (const s of flagged) {
    const src = opts.frameLocations[s.keyFrameFile];
    if (!src) continue;
    try {
      await copyFile(src, path.join(reportDir, s.keyFrameFile));
    } catch {
      // 개별 복사 실패는 무시
    }
  }

  return { reportDir, sourceFile };
}
