import { mkdir, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import { loadRules } from "@/lib/rules";
import {
  extractFrames,
  extractFramesRange,
  extractAudio,
  hasAudioStream,
  probeDuration,
  toLabel,
  type ExtractedFrame,
} from "@/lib/frames";
import { judgeBatch, runPool, getModel, getTranscribeModel } from "@/lib/openai";
import { transcribeAudio, transcriptForWindow } from "@/lib/transcribe";
import { aggregate } from "@/lib/aggregate";
import { writeReport } from "@/lib/report";
import type { ProgressEvent, Segment, ReviewReport, TranscriptSegment } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 800;

const TMP_ROOT = path.join(process.cwd(), ".tmp");

function tsStamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function intField(form: FormData, key: string, def: number): number {
  const v = parseInt(String(form.get(key) ?? ""), 10);
  return Number.isFinite(v) && v > 0 ? v : def;
}

export async function POST(req: Request) {
  const form = await req.formData();
  const file = form.get("video");
  const coarseIntervalSec = intField(form, "coarseInterval", 5);
  const batchSize = intField(form, "batchSize", 4);
  const fineIntervalSec = intField(form, "fineInterval", 1);
  const enableAudio = String(form.get("enableAudio") ?? "true") !== "false";
  const transcribeLang = String(form.get("transcribeLang") || "ko");

  if (!(file instanceof File)) {
    return new Response(JSON.stringify({ error: "영상 파일이 없습니다." }), {
      status: 400,
      headers: { "content-type": "application/json" },
    });
  }

  const videoName = file.name || "video.mp4";
  const jobId = tsStamp();
  const uploadDir = path.join(TMP_ROOT, "uploads");
  const framesDir = path.join(TMP_ROOT, "frames", jobId);
  const audioDir = path.join(TMP_ROOT, "audio", jobId);
  const videoPath = path.join(
    uploadDir,
    `${jobId}_${videoName.replace(/[^\w가-힣.-]+/g, "_")}`,
  );

  const concurrency = Math.max(1, parseInt(process.env.REVIEW_CONCURRENCY ?? "3", 10) || 3);
  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      const send = (ev: ProgressEvent) =>
        controller.enqueue(encoder.encode(JSON.stringify(ev) + "\n"));

      try {
        // 1. 업로드 저장
        send({ type: "status", message: "영상 저장 중..." });
        await mkdir(uploadDir, { recursive: true });
        await writeFile(videoPath, Buffer.from(await file.arrayBuffer()));

        // 2. 메타 + 오디오 유무
        const durationSec = await probeDuration(videoPath);
        const audioPresent = enableAudio && (await hasAudioStream(videoPath));
        send({ type: "meta", videoName, durationSec, hasAudio: audioPresent });

        const rules = await loadRules();
        const frameLocations: Record<string, string> = {};

        // 3. 오디오 전사
        let transcript: TranscriptSegment[] = [];
        let transcribeModel: string | null = null;
        if (audioPresent) {
          send({ type: "phase", phase: "transcribe", message: "오디오 추출·전사 중..." });
          await mkdir(audioDir, { recursive: true });
          const audioPath = await extractAudio(videoPath, path.join(audioDir, "audio.mp3"));
          if (audioPath) {
            transcript = await transcribeAudio(audioPath, transcribeLang);
            transcribeModel = getTranscribeModel();
          }
          send({
            type: "phase",
            phase: "transcribe",
            message: `전사 완료 (구간 ${transcript.length}개)`,
          });
        }

        // 4. 성김 스캔: 프레임 추출 → 연속 batchSize개씩 윈도우
        send({ type: "phase", phase: "coarse", message: "성김 스캔용 프레임 추출 중..." });
        const coarseDir = path.join(framesDir, "coarse");
        const frames = await extractFrames(videoPath, coarseDir, coarseIntervalSec);
        if (frames.length === 0) {
          send({ type: "error", message: "추출된 프레임이 없습니다. 영상 형식을 확인하세요." });
          controller.close();
          return;
        }
        for (const f of frames) frameLocations[f.frameFile] = f.framePath;

        const windows: ExtractedFrame[][] = [];
        for (let i = 0; i < frames.length; i += batchSize) {
          windows.push(frames.slice(i, i + batchSize));
        }
        const durCap = durationSec ?? Infinity;
        const winMeta = windows.map((group, wi) => {
          const startSec = group[0].timestampSec;
          const lastSec = group[group.length - 1].timestampSec;
          const endSec = Math.min(durCap, lastSec + coarseIntervalSec);
          return { wi, group, startSec, endSec };
        });

        send({ type: "phase", phase: "coarse", message: `${windows.length}개 구간 스캔 중 (모델: ${getModel()})...` });
        const coarseSegs: Segment[] = await runPool(
          winMeta,
          concurrency,
          (w) =>
            judgeBatch(rules, {
              index: w.wi + 1,
              startSec: w.startSec,
              endSec: w.endSec,
              startLabel: toLabel(w.startSec),
              endLabel: toLabel(w.endSec),
              frameFiles: w.group.map((g) => g.frameFile),
              framePaths: w.group.map((g) => g.framePath),
              transcriptText: transcriptForWindow(transcript, w.startSec, w.endSec),
              refined: false,
              stage: "coarse",
            }),
          (result, done) =>
            send({ type: "segment", phase: "coarse", result, done, total: windows.length }),
        );

        // 5. 후보 선정
        const candidateIdx = coarseSegs
          .map((s, i) => ({ s, i }))
          .filter(({ s }) => s.위반여부 || s.status === "needsReview" || s.심각도 >= 1)
          .map(({ i }) => i);

        // 6. 조밀 분석 (후보 구간만)
        const finalSegs = [...coarseSegs];
        if (candidateIdx.length > 0) {
          send({
            type: "phase",
            phase: "fine",
            message: `의심 구간 ${candidateIdx.length}개 조밀 재분석 중...`,
          });
          await runPool(
            candidateIdx,
            concurrency,
            async (ci) => {
              const w = winMeta[ci];
              const coarse = coarseSegs[ci];
              const prefix = `seg${String(w.wi + 1).padStart(3, "0")}`;

              // 1차에서 가장 의심된 프레임 시각을 중심으로 좁은 창만 조밀 분석한다.
              const coarseWorstSec =
                w.group.find((g) => g.frameFile === coarse.keyFrameFile)?.timestampSec ?? w.startSec;
              const MAX_FINE_FRAMES = 10;
              const halfWidth = Math.min(coarseIntervalSec, Math.floor(MAX_FINE_FRAMES / 2) * fineIntervalSec);
              const fStart = Math.max(0, coarseWorstSec - halfWidth);
              const fEnd = Math.min(durCap === Infinity ? coarseWorstSec + halfWidth : durCap, coarseWorstSec + halfWidth);

              const dense = await extractFramesRange(
                videoPath,
                path.join(framesDir, "fine"),
                fStart,
                fEnd,
                fineIntervalSec,
                prefix,
              );
              if (dense.length === 0) return coarse; // 추출 실패 시 성김 결과 유지
              for (const f of dense) frameLocations[f.frameFile] = f.framePath;

              const res = await judgeBatch(rules, {
                index: w.wi + 1,
                startSec: fStart,
                endSec: fEnd,
                startLabel: toLabel(fStart),
                endLabel: toLabel(fEnd),
                frameFiles: dense.map((g) => g.frameFile),
                framePaths: dense.map((g) => g.framePath),
                transcriptText: transcriptForWindow(transcript, fStart, fEnd),
                refined: true,
                stage: "fine",
              });

              // 위반/검토필요면 실제 문제 프레임 주변의 좁은 밴드로 마킹 구간을 좁힌다.
              if (res.위반여부 || res.status === "needsReview") {
                const worstSec =
                  dense.find((g) => g.frameFile === res.keyFrameFile)?.timestampSec ?? coarseWorstSec;
                const band = Math.max(1, fineIntervalSec);
                const mStart = Math.max(0, worstSec - band);
                const mEnd = (durCap === Infinity ? worstSec + band : Math.min(durCap, worstSec + band));
                res.startSec = mStart;
                res.endSec = mEnd;
                res.startLabel = toLabel(mStart);
                res.endLabel = toLabel(mEnd);
              }
              return res;
            },
            (result, done, ci) => {
              finalSegs[ci] = result;
              send({ type: "segment", phase: "fine", result, done, total: candidateIdx.length });
            },
          );
        }

        // 7. 정렬·재인덱싱 → 집계 → 저장
        finalSegs.sort((a, b) => a.startSec - b.startSec);
        finalSegs.forEach((s, i) => (s.index = i + 1));
        const summary = aggregate(finalSegs);

        send({ type: "status", message: "리포트 저장 중..." });
        const reportBase: Omit<ReviewReport, "reportDir"> = {
          video: { name: videoName, durationSec, frameCount: frames.length, hasAudio: audioPresent, sourceFile: "" },
          model: getModel(),
          transcribeModel,
          config: { coarseIntervalSec, fineIntervalSec, batchSize, enableAudio, transcribeLang },
          createdAt: new Date().toISOString(),
          summary,
          segments: finalSegs,
        };
        const { reportDir, sourceFile } = await writeReport(reportBase, {
          sourcePath: videoPath,
          frameLocations,
          timestamp: jobId,
        });

        send({
          type: "done",
          report: {
            ...reportBase,
            video: { ...reportBase.video, sourceFile },
            reportDir: path.basename(reportDir),
          },
        });
      } catch (err) {
        send({ type: "error", message: (err as Error).message });
      } finally {
        // 원본이 리포트로 이동되지 않았으면(에러 등) 정리
        await rm(videoPath, { force: true }).catch(() => {});
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "application/x-ndjson; charset=utf-8",
      "cache-control": "no-cache, no-transform",
    },
  });
}
