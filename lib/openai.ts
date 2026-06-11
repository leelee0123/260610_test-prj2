import { readFile } from "node:fs/promises";
import OpenAI from "openai";
import {
  CATEGORIES,
  type Category,
  type Segment,
  type Severity,
} from "./types";

let client: OpenAI | null = null;
/** 공유 OpenAI 클라이언트 (비전 판정 + 오디오 전사에서 함께 사용). */
export function getClient(): OpenAI {
  if (!client) {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) {
      throw new Error("OPENAI_API_KEY 가 설정되지 않았습니다. .env.local 을 확인하세요. (제약②)");
    }
    client = new OpenAI({ apiKey });
  }
  return client;
}

export function getModel(): string {
  return process.env.OPENAI_MODEL || "gpt-5.5";
}

export function getTranscribeModel(): string {
  return process.env.OPENAI_TRANSCRIBE_MODEL || "whisper-1";
}

/** 전사 언어 (ISO-639-1). 기본 한국어. "auto"면 자동감지. */
export function getTranscribeLang(): string {
  return process.env.OPENAI_TRANSCRIBE_LANG || "ko";
}

/** 모델에게 출력 형식을 지시하는 시스템 프롬프트. 기준 본문은 rules 문서에서 옴(제약①). */
function buildSystemPrompt(rules: string, stage: Stage): string {
  // 2단계 역할 분리: 성김=재현율 우선 선별, 조밀=정밀 최종 판정
  const stageLines =
    stage === "coarse"
      ? [
          "[현재 단계: 1차 선별 — 재현율 우선]",
          "- 이 단계는 의심 구간을 놓치지 않고 다음 정밀 단계로 넘기는 것이 목적입니다.",
          "- 폭력·선정성 등 금칙이 조금이라도 의심되면 주저하지 말고 위반여부=true 또는 검토필요=true 로 표시하세요.",
          "- 애매하면 통과로 넘기지 말고 검토필요=true 로 표시하세요. (놓침을 최소화)",
        ]
      : [
          "[현재 단계: 2차 정밀 판정 — 정확도 우선]",
          "- 이 프레임들은 1차에서 의심된 구간을 좁게 조밀 샘플링한 것입니다.",
          "- 실제 금칙에 해당하는지 신중히 최종 판정하고, 가장 문제되는 프레임을 worst_frame_index 로 지목하세요.",
          "- 실제로 문제가 없으면 위반여부=false, 심각도=0 으로 정정하세요.",
        ];
  return [
    "당신은 방송 영상을 심의하는 검수 전문가입니다.",
    "입력은 한 영상 구간에서 시간순으로 뽑은 연속 프레임 여러 장과, 그 구간의 음성 자막(있을 경우)입니다.",
    "프레임 이미지, 음성 자막, 그리고 화면 속 글자(자막·간판·문서 등)를 모두 고려해 이 구간을 판정하세요.",
    "아래 [금칙 판단 기준]에 따라서만 판정하고, 기준에 없는 내용을 임의로 추가하지 마세요.",
    "",
    ...stageLines,
    "",
    "[금칙 판단 기준]",
    rules,
    "",
    "[출력 규칙]",
    "- 아래 JSON 객체 하나만 출력하세요. 다른 텍스트 금지.",
    `- 카테고리는 다음 중 하나이거나, 위반이 아니면 null 입니다: ${CATEGORIES.join(", ")}`,
    "- 심각도는 정수 0~5 입니다. 0=해당없음, 1~2=경미, 3=중간, 4~5=심각.",
    "- 위반이 아니면 위반여부=false, 카테고리=null, 심각도=0.",
    "- 구간 내 여러 위반이 있으면 가장 심각한 것 1개로 판정합니다.",
    "- worst_frame_index 는 제시된 프레임 중 가장 문제되는 프레임 번호(1부터)입니다. 위반이 없으면 1.",
    "",
    "출력 JSON 스키마:",
    '{"위반여부": boolean, "카테고리": string|null, "심각도": 0~5, "사유": string, "검토필요": boolean, "worst_frame_index": number}',
  ].join("\n");
}

/** 응답 문자열에서 JSON 객체를 안전하게 추출. 실패 시 null. */
function extractJson(text: string): Record<string, unknown> | null {
  if (!text) return null;
  let t = text.trim();
  t = t.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "");
  const start = t.indexOf("{");
  const end = t.lastIndexOf("}");
  if (start !== -1 && end !== -1 && end > start) t = t.slice(start, end + 1);
  try {
    const v = JSON.parse(t);
    return v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function clampSeverity(v: unknown): Severity {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n < 0) return 0;
  if (n > 5) return 5;
  return n as Severity;
}

function normalizeCategory(v: unknown): Category | null {
  if (typeof v !== "string") return null;
  const hit = CATEGORIES.find((c) => v.includes(c) || c === v.trim());
  return hit ?? null;
}

export type Stage = "coarse" | "fine";

export interface SegmentMeta {
  index: number;
  startSec: number;
  endSec: number;
  startLabel: string;
  endLabel: string;
  /** framePaths 와 같은 순서의 파일명 목록 */
  frameFiles: string[];
  framePaths: string[];
  transcriptText: string;
  refined: boolean;
  /** 판정 단계 (성김 선별 / 조밀 정밀) */
  stage: Stage;
}

/**
 * 한 구간(연속 프레임 묶음 + 자막)을 OpenAI 비전 모델로 판정해 Segment 로 정규화한다.
 * - JSON/호출 실패 → 구간을 '정상'(통과)으로 처리하고 status=parseError 로 계속 (제약③)
 * - 불확실 → status=needsReview (제약④)
 */
export async function judgeBatch(rules: string, meta: SegmentMeta): Promise<Segment> {
  const n = meta.framePaths.length;
  const baseSeg = {
    index: meta.index,
    startSec: meta.startSec,
    endSec: meta.endSec,
    startLabel: meta.startLabel,
    endLabel: meta.endLabel,
    frameFiles: meta.frameFiles,
    transcriptText: meta.transcriptText,
    refined: meta.refined,
  };
  const keyDefault = meta.frameFiles[Math.floor((n - 1) / 2)] ?? meta.frameFiles[0] ?? "";

  let rawText = "";
  try {
    const images = await Promise.all(
      meta.framePaths.map(async (p) => {
        const buf = await readFile(p);
        return `data:image/jpeg;base64,${buf.toString("base64")}`;
      }),
    );

    const intro =
      `다음은 영상 구간 ${meta.startLabel}~${meta.endLabel} 에서 시간순으로 추출한 연속 프레임 ${n}장입니다.` +
      (meta.transcriptText
        ? `\n\n[이 구간의 음성 자막]\n${meta.transcriptText}`
        : `\n\n(이 구간의 음성 자막 없음)`) +
      `\n\n프레임과 자막, 화면 속 글자를 함께 고려해 이 구간을 판정하세요.`;

    // 조밀(정밀) 단계는 고해상도로 보내 작은 폭력/선정 요소까지 잡는다.
    const detail: "high" | "auto" = meta.stage === "fine" ? "high" : "auto";
    const content: OpenAI.Chat.Completions.ChatCompletionContentPart[] = [
      { type: "text", text: intro },
      ...images.map(
        (url): OpenAI.Chat.Completions.ChatCompletionContentPart => ({
          type: "image_url",
          image_url: { url, detail },
        }),
      ),
    ];

    const res = await getClient().chat.completions.create({
      model: getModel(),
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: buildSystemPrompt(rules, meta.stage) },
        { role: "user", content },
      ],
    });
    rawText = res.choices[0]?.message?.content ?? "";
  } catch (err) {
    return {
      ...baseSeg,
      위반여부: false,
      카테고리: null,
      심각도: 0,
      사유: `API 호출 실패로 정상 처리: ${(err as Error).message}`,
      status: "parseError",
      keyFrameFile: keyDefault,
    };
  }

  const parsed = extractJson(rawText);
  if (!parsed) {
    return {
      ...baseSeg,
      위반여부: false,
      카테고리: null,
      심각도: 0,
      사유: "응답 JSON 파싱 실패로 정상 처리",
      status: "parseError",
      keyFrameFile: keyDefault,
    };
  }

  const needsReview = parsed["검토필요"] === true;
  const severity = clampSeverity(parsed["심각도"]);
  const category = normalizeCategory(parsed["카테고리"]);
  const violated = parsed["위반여부"] === true && severity > 0;
  const reason = typeof parsed["사유"] === "string" ? (parsed["사유"] as string) : "";

  let worstIdx = Math.round(Number(parsed["worst_frame_index"]));
  if (!Number.isFinite(worstIdx) || worstIdx < 1 || worstIdx > n) {
    worstIdx = meta.frameFiles.indexOf(keyDefault) + 1 || 1;
  }
  const keyFrameFile = meta.frameFiles[worstIdx - 1] ?? keyDefault;

  return {
    ...baseSeg,
    위반여부: violated,
    카테고리: violated ? category : null,
    심각도: violated ? severity : 0,
    사유: reason,
    status: needsReview ? "needsReview" : "ok",
    keyFrameFile,
  };
}

/**
 * 동시성 제한 풀. 최대 limit 개를 병렬 실행하고, 완료될 때마다 onResult 콜백.
 * 결과는 입력 순서대로 채워진다.
 */
export async function runPool<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, idx: number) => Promise<R>,
  onResult: (result: R, done: number, item: T, idx: number) => void,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let nextIdx = 0;
  let done = 0;

  async function runner() {
    for (;;) {
      const i = nextIdx++;
      if (i >= items.length) return;
      const r = await worker(items[i], i);
      results[i] = r;
      done++;
      onResult(r, done, items[i], i);
    }
  }

  const n = Math.max(1, Math.min(limit, items.length || 1));
  await Promise.all(Array.from({ length: n }, () => runner()));
  return results;
}
