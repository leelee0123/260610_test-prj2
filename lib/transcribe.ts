import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { getClient, getTranscribeModel, getTranscribeLang } from "./openai";
import { splitAudio } from "./frames";
import type { TranscriptSegment } from "./types";

// OpenAI 오디오 전사 API 파일 용량 한계(약 25MB). 여유를 두고 24MB.
const SIZE_LIMIT = 24 * 1024 * 1024;
// 분할 시 청크 길이(초)
const CHUNK_SEC = 600;

interface WhisperSeg {
  start?: number;
  end?: number;
  text?: string;
  no_speech_prob?: number;
  avg_logprob?: number;
  compression_ratio?: number;
}

// 무음/환각 판정 임계값 (whisper는 무음·배경음에서 없는 말을 지어내는 경향이 있다)
const NO_SPEECH_PROB = 0.6; // 이 이상이면 사실상 무음
const MIN_AVG_LOGPROB = -1.0; // 이 미만이면 신뢰도 낮음(환각 의심)
const MAX_COMPRESSION = 2.4; // 이 초과면 반복(환각) 의심

/** 무음/환각 구간을 걸러낸다. 말이 없는 구간은 자막을 만들지 않는다. */
function isLikelySpeech(s: WhisperSeg): boolean {
  const text = (s.text ?? "").trim();
  if (!text) return false;
  if ((s.no_speech_prob ?? 0) >= NO_SPEECH_PROB) return false;
  if ((s.avg_logprob ?? 0) <= MIN_AVG_LOGPROB) return false;
  if ((s.compression_ratio ?? 0) >= MAX_COMPRESSION) return false;
  return true;
}

/** verbose_json 응답에서 타임스탬프 구간을 추출(오프셋 보정 + 무음/환각 필터). */
function mapSegments(resp: unknown, offsetSec: number): TranscriptSegment[] {
  const segs = (resp as { segments?: WhisperSeg[] })?.segments;
  if (!Array.isArray(segs)) {
    // segments 가 없으면(신뢰도 정보 없음) 전체 text 한 덩어리로 (있을 때만)
    const text = (resp as { text?: string })?.text ?? "";
    return text.trim() ? [{ startSec: offsetSec, endSec: offsetSec, text: text.trim() }] : [];
  }
  return segs
    .filter(isLikelySpeech)
    .map((s) => ({
      startSec: offsetSec + (s.start ?? 0),
      endSec: offsetSec + (s.end ?? 0),
      text: (s.text ?? "").trim(),
    }));
}

async function transcribeOne(
  filePath: string,
  offsetSec: number,
  lang: string,
): Promise<TranscriptSegment[]> {
  const resp = await getClient().audio.transcriptions.create({
    file: createReadStream(filePath),
    model: getTranscribeModel(),
    response_format: "verbose_json",
    timestamp_granularities: ["segment"],
    // "auto" 면 언어 파라미터 생략(자동감지)
    ...(lang && lang !== "auto" ? { language: lang } : {}),
  });
  return mapSegments(resp, offsetSec);
}

/**
 * 오디오 파일을 전사해 타임스탬프 구간 목록을 반환한다.
 * 실패 시 [] 반환하고 호출부는 오디오 없이 계속 진행한다(제약③ 정신).
 * 용량 한계를 넘으면 시간 분할 후 각각 전사한다.
 */
export async function transcribeAudio(
  audioPath: string,
  lang: string = getTranscribeLang(),
): Promise<TranscriptSegment[]> {
  try {
    const size = (await stat(audioPath)).size;
    if (size <= SIZE_LIMIT) {
      return await transcribeOne(audioPath, 0, lang);
    }
    const chunks = await splitAudio(audioPath, path.join(path.dirname(audioPath), "chunks"), CHUNK_SEC);
    const all: TranscriptSegment[] = [];
    for (const c of chunks) {
      try {
        all.push(...(await transcribeOne(c.path, c.offsetSec, lang)));
      } catch {
        // 개별 청크 실패는 건너뛰고 계속
      }
    }
    return all;
  } catch {
    return [];
  }
}

/** 구간 [startSec, endSec] 과 겹치는 자막 텍스트를 연결해 반환. */
export function transcriptForWindow(
  segs: TranscriptSegment[],
  startSec: number,
  endSec: number,
): string {
  return segs
    .filter((s) => s.endSec >= startSec && s.startSec <= endSec)
    .map((s) => s.text)
    .filter(Boolean)
    .join(" ")
    .trim();
}
