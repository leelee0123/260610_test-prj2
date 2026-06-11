"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import type { ProgressEvent, ReviewReport, Segment, Phase } from "@/lib/types";

type UIPhase = "idle" | "running" | "done" | "error";

const PHASE_LABEL: Record<Phase, string> = {
  transcribe: "오디오 전사",
  coarse: "성김 스캔",
  fine: "조밀 분석",
};

const SEV_COLOR = ["#2a3242", "#e0b341", "#e0b341", "#e8743b", "#e8424b", "#e8424b"];
const sevColor = (n: number) => SEV_COLOR[Math.max(0, Math.min(5, n))];

export default function Home() {
  const [file, setFile] = useState<File | null>(null);
  const [coarseInterval, setCoarseInterval] = useState(5);
  const [batchSize, setBatchSize] = useState(4);
  const [fineInterval, setFineInterval] = useState(1);
  const [enableAudio, setEnableAudio] = useState(true);
  const [transcribeLang, setTranscribeLang] = useState("ko");
  const [drag, setDrag] = useState(false);

  const [uiPhase, setUiPhase] = useState<UIPhase>("idle");
  const [status, setStatus] = useState("");
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [liveSegments, setLiveSegments] = useState<Segment[]>([]);
  const [report, setReport] = useState<ReviewReport | null>(null);
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  const onPick = useCallback((f: File | null) => {
    if (f) setFile(f);
  }, []);

  const run = useCallback(async () => {
    if (!file) return;
    setUiPhase("running");
    setStatus("업로드 중...");
    setProgress({ done: 0, total: 0 });
    setLiveSegments([]);
    setReport(null);
    setError("");

    const fd = new FormData();
    fd.append("video", file);
    fd.append("coarseInterval", String(coarseInterval));
    fd.append("batchSize", String(batchSize));
    fd.append("fineInterval", String(fineInterval));
    fd.append("enableAudio", String(enableAudio));
    fd.append("transcribeLang", transcribeLang);

    try {
      const res = await fetch("/api/review", { method: "POST", body: fd });
      if (!res.body) throw new Error("스트리밍 응답을 받을 수 없습니다.");
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";

      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim()) continue;
          handleEvent(JSON.parse(line) as ProgressEvent);
        }
      }
    } catch (e) {
      setError((e as Error).message);
      setUiPhase("error");
    }

    function handleEvent(ev: ProgressEvent) {
      switch (ev.type) {
        case "status":
          setStatus(ev.message);
          break;
        case "phase":
          setStatus(`[${PHASE_LABEL[ev.phase]}] ${ev.message}`);
          if (ev.phase === "fine") setProgress({ done: 0, total: 0 });
          break;
        case "meta":
          break;
        case "segment":
          setProgress({ done: ev.done, total: ev.total });
          if (ev.phase === "coarse") setLiveSegments((prev) => [...prev, ev.result]);
          break;
        case "done":
          setReport(ev.report);
          setUiPhase("done");
          setStatus("완료");
          break;
        case "error":
          setError(ev.message);
          setUiPhase("error");
          break;
      }
    }
  }, [file, coarseInterval, batchSize, fineInterval, enableAudio, transcribeLang]);

  const pct = progress.total ? Math.round((progress.done / progress.total) * 100) : 0;
  const segments = report?.segments ?? liveSegments;

  return (
    <main className="container">
      <h1>금칙 영상 자동 검수</h1>
      <p className="sub">
        방송심의 기준(rules/금칙기준.md)으로 영상을 <b>구간 단위</b>로 판정합니다. 성김 스캔 → 의심
        구간 조밀 분석 + 오디오 전사 멀티모달.
      </p>

      {/* 입력 패널 */}
      <div className="panel">
        <div
          className={`dropzone${drag ? " drag" : ""}`}
          onClick={() => inputRef.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            onPick(e.dataTransfer.files?.[0] ?? null);
          }}
        >
          {file ? (
            <>
              <div className="file">{file.name}</div>
              <div className="hint">{(file.size / 1024 / 1024).toFixed(1)} MB · 클릭하여 변경</div>
            </>
          ) : (
            <>
              <div className="file">영상 파일을 드래그하거나 클릭해서 선택</div>
              <div className="hint">mp4, mov 등</div>
            </>
          )}
          <input
            ref={inputRef}
            type="file"
            accept="video/*"
            hidden
            onChange={(e) => onPick(e.target.files?.[0] ?? null)}
          />
        </div>

        <div className="row">
          <label>
            성김 간격(초)&nbsp;
            <input type="number" min={1} value={coarseInterval}
              onChange={(e) => setCoarseInterval(Math.max(1, parseInt(e.target.value) || 1))} />
          </label>
          <label>
            묶음 크기&nbsp;
            <input type="number" min={1} value={batchSize}
              onChange={(e) => setBatchSize(Math.max(1, parseInt(e.target.value) || 1))} />
          </label>
          <label>
            조밀 간격(초)&nbsp;
            <input type="number" min={1} value={fineInterval}
              onChange={(e) => setFineInterval(Math.max(1, parseInt(e.target.value) || 1))} />
          </label>
          <label className="chk">
            <input type="checkbox" checked={enableAudio}
              onChange={(e) => setEnableAudio(e.target.checked)} />
            &nbsp;오디오 전사
          </label>
          <label>
            전사 언어&nbsp;
            <select value={transcribeLang} disabled={!enableAudio}
              onChange={(e) => setTranscribeLang(e.target.value)}>
              <option value="ko">한국어</option>
              <option value="ja">일본어</option>
              <option value="en">영어</option>
              <option value="auto">자동감지</option>
            </select>
          </label>
          <button className="primary" disabled={!file || uiPhase === "running"} onClick={run}>
            {uiPhase === "running" ? "검수 중..." : "검수 시작"}
          </button>
        </div>
      </div>

      {/* 진행 상황 */}
      {uiPhase === "running" && (
        <div className="panel">
          <div className="progress-wrap">
            <div className="progress-bar" style={{ width: `${pct}%` }} />
          </div>
          <div className="status-line">
            {status} {progress.total ? `· ${progress.done}/${progress.total} (${pct}%)` : ""}
          </div>
        </div>
      )}

      {uiPhase === "error" && (
        <div className="panel">
          <p className="err">오류: {error}</p>
        </div>
      )}

      {report && <SummaryPanel report={report} />}
      {report && <ResultsView report={report} />}
      {segments.length > 0 && <SegmentTable segments={segments} />}
    </main>
  );
}

function SummaryPanel({ report }: { report: ReviewReport }) {
  const { summary, video, model, transcribeModel } = report;
  const cls = "v-" + summary.verdict.replace(/\s/g, "");

  const jsonHref = useMemo(
    () => URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: "application/json" })),
    [report],
  );
  const csvHref = useMemo(() => {
    const header = ["시작", "끝", "카테고리", "심각도", "사유", "자막", "대표프레임", "상태"];
    const esc = (v: string | number) => {
      const s = String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const rows = report.segments
      .filter((s) => s.위반여부 || s.status === "needsReview")
      .map((s) =>
        [s.startLabel, s.endLabel, s.카테고리 ?? "", s.심각도, s.사유, s.transcriptText, s.keyFrameFile, s.status]
          .map(esc)
          .join(","),
      );
    return URL.createObjectURL(new Blob(["﻿" + [header.join(","), ...rows].join("\n")], { type: "text/csv" }));
  }, [report]);

  return (
    <div className="panel">
      <p className="section-title">종합 판정</p>
      <div className={`verdict-badge ${cls}`}>{summary.verdict}</div>

      <div className="stats">
        <div className="stat"><div className="n">{summary.maxSeverity}</div><div className="l">최고 심각도</div></div>
        <div className="stat"><div className="n">{summary.violationCount}</div><div className="l">위반 구간</div></div>
        <div className="stat"><div className="n">{summary.needsReviewCount}</div><div className="l">검토필요</div></div>
        <div className="stat"><div className="n">{summary.segmentCount}</div><div className="l">전체 구간</div></div>
        <div className="stat"><div className="n">{summary.parseErrorCount}</div><div className="l">파싱오류(정상처리)</div></div>
      </div>

      {summary.byCategory.length > 0 && (
        <div className="stats">
          {summary.byCategory.map((c) => (
            <div className="stat" key={c.category}>
              <div className="n">{c.count}</div>
              <div className="l">{c.category} · 최고{c.maxSeverity}</div>
            </div>
          ))}
        </div>
      )}

      <div className="downloads">
        <a href={jsonHref} download="report.json">report.json 다운로드</a>
        <a href={csvHref} download="violations.csv">violations.csv 다운로드</a>
      </div>
      <p className="path">
        모델: {model}{transcribeModel ? ` · 전사: ${transcribeModel}(${report.config.transcribeLang})` : " · 오디오 미사용"} · 오디오:
        {video.hasAudio ? " 있음" : " 없음"} · 저장: reports/{report.reportDir}/
      </p>
    </div>
  );
}

/** 통합 플레이어 + 타임라인 이슈 마커 + 썸네일 이슈 카드 */
function ResultsView({ report }: { report: ReviewReport }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const stopAtRef = useRef<number | null>(null);
  const [duration, setDuration] = useState(report.video.durationSec ?? 0);
  const [playhead, setPlayhead] = useState(0);

  const videoSrc = `/api/video?dir=${encodeURIComponent(report.reportDir)}&file=${encodeURIComponent(report.video.sourceFile)}`;
  const issues = report.segments.filter((s) => s.위반여부 || s.status === "needsReview");
  const dur = duration || report.video.durationSec || 0;

  const seekTo = (seg: Segment, preview: boolean) => {
    const v = videoRef.current;
    if (!v) return;
    v.currentTime = seg.startSec;
    stopAtRef.current = preview ? seg.endSec : null;
    void v.play();
    v.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  const onTime = () => {
    const v = videoRef.current;
    if (!v) return;
    setPlayhead(v.currentTime);
    if (stopAtRef.current != null && v.currentTime >= stopAtRef.current) {
      v.pause();
      stopAtRef.current = null;
    }
  };

  return (
    <div className="panel">
      <p className="section-title">원본 재생 · 이슈 타임라인</p>
      <video
        ref={videoRef}
        className="main-player"
        src={videoSrc}
        controls
        preload="metadata"
        onLoadedMetadata={(e) => setDuration(e.currentTarget.duration || 0)}
        onTimeUpdate={onTime}
        onSeeking={() => (stopAtRef.current = null)}
      />

      <div className="timeline">
        {dur > 0 &&
          issues.map((seg) => {
            const left = (seg.startSec / dur) * 100;
            const width = Math.max(0.8, ((seg.endSec - seg.startSec) / dur) * 100);
            return (
              <button
                key={seg.index}
                className="tl-marker"
                style={{ left: `${left}%`, width: `${width}%`, background: sevColor(seg.심각도) }}
                title={`${seg.startLabel}~${seg.endLabel} · ${seg.카테고리 ?? "검토필요"} (심각도 ${seg.심각도})`}
                onClick={() => seekTo(seg, true)}
              />
            );
          })}
        {dur > 0 && (
          <div className="tl-playhead" style={{ left: `${(playhead / dur) * 100}%` }} />
        )}
      </div>
      <div className="tl-legend">
        타임라인의 색 막대 = 이슈 구간(심각도 색). 클릭하면 해당 구간으로 이동해 미리보기합니다.
      </div>

      {issues.length > 0 && (
        <>
          <p className="section-title" style={{ marginTop: 20 }}>
            위반/검토필요 구간 ({issues.length})
          </p>
          <div className="issue-cards">
            {issues.map((seg) => (
              <button key={seg.index} className="issue-card" onClick={() => seekTo(seg, true)}>
                <img
                  src={`/api/image?dir=${encodeURIComponent(report.reportDir)}&file=${encodeURIComponent(seg.keyFrameFile)}`}
                  alt={`구간 ${seg.index}`}
                  loading="lazy"
                />
                <div className="cap">
                  <span className="sev" style={{ background: sevColor(seg.심각도), color: seg.심각도 <= 2 && seg.심각도 >= 1 ? "#1a1a1a" : "#fff" }}>
                    {seg.심각도}
                  </span>{" "}
                  {seg.카테고리 ?? "검토필요"}
                  {seg.status === "needsReview" && <span className="tag tag-review">검토필요</span>}
                  <div className="t">{seg.startLabel}~{seg.endLabel} · {seg.사유 || ""}</div>
                  {seg.transcriptText && <div className="tx2">🎙 {seg.transcriptText}</div>}
                  <div className="jump">▶ 클릭하여 이동·미리보기</div>
                </div>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function SegmentTable({ segments }: { segments: Segment[] }) {
  return (
    <div className="panel">
      <p className="section-title">구간별 판정 (전체)</p>
      <table>
        <thead>
          <tr>
            <th>#</th><th>구간</th><th>위반</th><th>카테고리</th><th>심각도</th>
            <th>사유</th><th>자막</th><th>상태</th>
          </tr>
        </thead>
        <tbody>
          {segments.map((s) => (
            <tr key={s.index}>
              <td>{s.index}</td>
              <td>{s.startLabel}~{s.endLabel}{s.refined ? " 🔬" : ""}</td>
              <td>{s.위반여부 ? "⚠️" : "—"}</td>
              <td>{s.카테고리 ?? "—"}</td>
              <td><span className={`sev sev${s.심각도}`}>{s.심각도}</span></td>
              <td>{s.사유 || "—"}</td>
              <td className="tx">{s.transcriptText || "—"}</td>
              <td>
                {s.status === "needsReview" && <span className="tag tag-review">검토필요</span>}
                {s.status === "parseError" && <span className="tag tag-err">파싱오류</span>}
                {s.status === "ok" && "—"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
