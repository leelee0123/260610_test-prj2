// 금칙 검수 도메인 타입 정의 (구간 중심)

/** 금칙 카테고리 (6종) */
export const CATEGORIES = [
  "폭력",
  "선정성",
  "혐오",
  "유해행위",
  "개인정보",
  "저작권",
] as const;
export type Category = (typeof CATEGORIES)[number];

/** 심각도: 0(해당없음) ~ 5(매우 심각) */
export type Severity = 0 | 1 | 2 | 3 | 4 | 5;

/** 종합 판정 등급 */
export type Verdict = "통과" | "주의" | "경고" | "방영 불가";

/** 처리 상태 — ok: 정상 / parseError: JSON 깨짐→정상처리(제약③) / needsReview: 불확실(제약④) */
export type ResultStatus = "ok" | "parseError" | "needsReview";

/** 오디오 전사 구간 (whisper 타임스탬프 단위) */
export interface TranscriptSegment {
  startSec: number;
  endSec: number;
  text: string;
}

/**
 * 모델이 반환해야 하는 구간 판정 원본 형식.
 * { 위반여부, 카테고리, 심각도(0~5), 사유, 검토필요, worst_frame_index }
 */
export interface BatchJudgment {
  위반여부: boolean;
  카테고리: Category | null;
  심각도: Severity;
  사유: string;
  검토필요?: boolean;
  /** 배치 내 가장 문제되는 프레임 번호(1-base). 없으면 미지정 */
  worst_frame_index?: number;
}

/**
 * 판정 단위 = 시간 구간(연속 프레임 묶음 + 그 구간의 오디오 자막).
 */
export interface Segment {
  /** 구간 순번 (1부터) */
  index: number;
  startSec: number;
  endSec: number;
  /** "MM:SS" */
  startLabel: string;
  endLabel: string;
  /** 이 구간에 포함된 프레임 파일명 목록 */
  frameFiles: string[];
  /** 대표(최악) 프레임 파일명 — 썸네일/포스터용 */
  keyFrameFile: string;
  /** 구간과 겹치는 오디오 자막 텍스트 */
  transcriptText: string;
  위반여부: boolean;
  카테고리: Category | null;
  심각도: Severity;
  사유: string;
  status: ResultStatus;
  /** 조밀(fine) 재분석을 거친 구간이면 true */
  refined: boolean;
}

/** 카테고리별 요약 */
export interface CategorySummary {
  category: Category;
  count: number;
  maxSeverity: Severity;
}

/** 처리 설정 */
export interface ReviewConfig {
  coarseIntervalSec: number;
  fineIntervalSec: number;
  batchSize: number;
  enableAudio: boolean;
  transcribeLang: string;
}

/** 종합 판정 리포트 */
export interface ReviewReport {
  video: {
    name: string;
    durationSec: number | null;
    frameCount: number;
    hasAudio: boolean;
    /** 리포트 폴더 내 원본 영상 파일명 (구간 재생용) */
    sourceFile: string;
  };
  model: string;
  transcribeModel: string | null;
  config: ReviewConfig;
  createdAt: string;
  summary: {
    verdict: Verdict;
    maxSeverity: Severity;
    violationCount: number;
    needsReviewCount: number;
    parseErrorCount: number;
    segmentCount: number;
    byCategory: CategorySummary[];
  };
  segments: Segment[];
  /** 결과물 폴더 (디스크 저장은 절대경로, 스트림 전송은 basename) */
  reportDir: string;
}

/** 스트리밍 진행 이벤트 (NDJSON 한 줄당 하나) */
export type Phase = "transcribe" | "coarse" | "fine";

export type ProgressEvent =
  | { type: "status"; message: string }
  | { type: "phase"; phase: Phase; message: string }
  | { type: "meta"; videoName: string; durationSec: number | null; hasAudio: boolean }
  | { type: "segment"; phase: Phase; result: Segment; done: number; total: number }
  | { type: "done"; report: ReviewReport }
  | { type: "error"; message: string };
