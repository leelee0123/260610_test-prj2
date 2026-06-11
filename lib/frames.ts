import { spawn } from "node:child_process";
import { readdir, mkdir } from "node:fs/promises";
import path from "node:path";

/** 자식 프로세스를 실행하고 stdout/stderr/code 를 수집한다. */
function run(
  cmd: string,
  args: string[],
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d.toString()));
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.on("error", (err) =>
      reject(
        new Error(
          `${cmd} 실행 실패: ${err.message}. ffmpeg/ffprobe가 PATH에 있는지 확인하세요.`,
        ),
      ),
    );
    child.on("close", (code) => resolve({ code: code ?? -1, stdout, stderr }));
  });
}

/** 영상 길이(초)를 ffprobe로 조회. 실패 시 null. */
export async function probeDuration(videoPath: string): Promise<number | null> {
  try {
    const { stdout } = await run("ffprobe", [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "default=noprint_wrappers=1:nokey=1",
      videoPath,
    ]);
    const sec = parseFloat(stdout.trim());
    return Number.isFinite(sec) ? sec : null;
  } catch {
    return null;
  }
}

/** 오디오 스트림 존재 여부를 ffprobe로 확인. */
export async function hasAudioStream(videoPath: string): Promise<boolean> {
  try {
    const { stdout } = await run("ffprobe", [
      "-v",
      "error",
      "-select_streams",
      "a",
      "-show_entries",
      "stream=index",
      "-of",
      "csv=p=0",
      videoPath,
    ]);
    return stdout.trim().length > 0;
  } catch {
    return false;
  }
}

/**
 * 영상에서 모노 16kHz mp3 오디오를 추출한다. 오디오가 없거나 실패하면 null.
 */
export async function extractAudio(videoPath: string, outPath: string): Promise<string | null> {
  const { code } = await run("ffmpeg", [
    "-i",
    videoPath,
    "-vn",
    "-ac",
    "1",
    "-ar",
    "16000",
    "-b:a",
    "64k",
    "-y",
    outPath,
  ]);
  return code === 0 ? outPath : null;
}

/**
 * 오디오를 chunkSec 단위로 분할한다(전사 API의 용량 한계 대비).
 * @returns [{ path, offsetSec }] 목록. 실패 시 원본 단일 청크.
 */
export async function splitAudio(
  audioPath: string,
  outDir: string,
  chunkSec: number,
): Promise<{ path: string; offsetSec: number }[]> {
  await mkdir(outDir, { recursive: true });
  const pattern = path.join(outDir, "chunk_%03d.mp3");
  const { code } = await run("ffmpeg", [
    "-i",
    audioPath,
    "-f",
    "segment",
    "-segment_time",
    String(chunkSec),
    "-c",
    "copy",
    "-y",
    pattern,
  ]);
  if (code !== 0) return [{ path: audioPath, offsetSec: 0 }];

  const files = (await readdir(outDir))
    .filter((f) => /^chunk_\d+\.mp3$/.test(f))
    .sort();
  if (files.length === 0) return [{ path: audioPath, offsetSec: 0 }];

  return files.map((f, i) => ({ path: path.join(outDir, f), offsetSec: i * chunkSec }));
}

export interface ExtractedFrame {
  index: number;
  frameFile: string;
  framePath: string;
  timestampSec: number;
  timestampLabel: string;
}

/** 초 → "MM:SS" */
export function toLabel(totalSec: number): string {
  const m = Math.floor(totalSec / 60);
  const s = Math.floor(totalSec % 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/**
 * N초 간격으로 프레임을 추출한다 (성김 스캔용).
 * `fps=1/intervalSec` 필터로 균등 추출하며, 프레임 k의 타임스탬프는 (k-1)*interval 로 계산.
 */
export async function extractFrames(
  videoPath: string,
  outDir: string,
  intervalSec: number,
): Promise<ExtractedFrame[]> {
  await mkdir(outDir, { recursive: true });

  const { code, stderr } = await run("ffmpeg", [
    "-i",
    videoPath,
    "-vf",
    `fps=1/${intervalSec}`,
    "-q:v",
    "2",
    "-y",
    path.join(outDir, "frame_%04d.jpg"),
  ]);

  if (code !== 0) {
    throw new Error(`ffmpeg 프레임 추출 실패 (code ${code}):\n${stderr.slice(-800)}`);
  }

  const files = (await readdir(outDir))
    .filter((f) => /^frame_\d+\.jpg$/.test(f))
    .sort();

  return files.map((frameFile, i) => {
    const timestampSec = i * intervalSec;
    return {
      index: i + 1,
      frameFile,
      framePath: path.join(outDir, frameFile),
      timestampSec,
      timestampLabel: toLabel(timestampSec),
    };
  });
}

/**
 * 특정 구간 [startSec, endSec] 을 조밀 간격으로 추출한다 (조밀 분석용).
 * 파일명은 prefix 로 구분(예: seg03_frame_0001.jpg). 타임스탬프 = startSec + (k-1)*interval.
 */
export async function extractFramesRange(
  videoPath: string,
  outDir: string,
  startSec: number,
  endSec: number,
  intervalSec: number,
  prefix: string,
): Promise<ExtractedFrame[]> {
  await mkdir(outDir, { recursive: true });
  const dur = Math.max(intervalSec, endSec - startSec);

  const { code, stderr } = await run("ffmpeg", [
    "-ss",
    String(startSec),
    "-i",
    videoPath,
    "-t",
    String(dur),
    "-vf",
    `fps=1/${intervalSec}`,
    "-q:v",
    "2",
    "-y",
    path.join(outDir, `${prefix}_frame_%04d.jpg`),
  ]);

  if (code !== 0) {
    throw new Error(`ffmpeg 구간 추출 실패 (code ${code}):\n${stderr.slice(-800)}`);
  }

  const re = new RegExp(`^${prefix}_frame_\\d+\\.jpg$`);
  const files = (await readdir(outDir)).filter((f) => re.test(f)).sort();

  return files.map((frameFile, i) => {
    const timestampSec = startSec + i * intervalSec;
    return {
      index: i + 1,
      frameFile,
      framePath: path.join(outDir, frameFile),
      timestampSec,
      timestampLabel: toLabel(timestampSec),
    };
  });
}
