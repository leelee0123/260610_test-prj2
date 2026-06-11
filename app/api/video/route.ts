import { stat } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import path from "node:path";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const REPORTS_ROOT = path.join(process.cwd(), "reports");

const MIME: Record<string, string> = {
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".mkv": "video/x-matroska",
  ".m4v": "video/mp4",
  ".avi": "video/x-msvideo",
};

/**
 * reports/<dir>/<file>(원본 영상)을 HTTP Range 지원으로 스트리밍한다.
 * 구간 재생/스크럽을 위해 206 부분 응답을 지원한다.
 */
export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const dirName = path.basename(searchParams.get("dir") ?? "");
  const fileName = path.basename(searchParams.get("file") ?? "");

  if (!dirName || !/^source\.[A-Za-z0-9]+$/.test(fileName)) {
    return new Response("Bad request", { status: 400 });
  }
  const target = path.join(REPORTS_ROOT, dirName, fileName);
  if (!target.startsWith(REPORTS_ROOT + path.sep)) {
    return new Response("Forbidden", { status: 403 });
  }

  let size: number;
  try {
    size = (await stat(target)).size;
  } catch {
    return new Response("Not found", { status: 404 });
  }

  const contentType = MIME[path.extname(fileName).toLowerCase()] ?? "application/octet-stream";
  const range = req.headers.get("range");

  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (m) {
      let start = m[1] ? parseInt(m[1], 10) : 0;
      let end = m[2] ? parseInt(m[2], 10) : size - 1;
      if (Number.isNaN(start)) start = 0;
      if (Number.isNaN(end) || end >= size) end = size - 1;
      if (start > end || start >= size) {
        return new Response("Range Not Satisfiable", {
          status: 416,
          headers: { "content-range": `bytes */${size}` },
        });
      }
      const nodeStream = createReadStream(target, { start, end });
      return new Response(Readable.toWeb(nodeStream) as ReadableStream, {
        status: 206,
        headers: {
          "content-type": contentType,
          "content-range": `bytes ${start}-${end}/${size}`,
          "accept-ranges": "bytes",
          "content-length": String(end - start + 1),
          "cache-control": "no-store",
        },
      });
    }
  }

  const nodeStream = createReadStream(target);
  return new Response(Readable.toWeb(nodeStream) as ReadableStream, {
    status: 200,
    headers: {
      "content-type": contentType,
      "accept-ranges": "bytes",
      "content-length": String(size),
      "cache-control": "no-store",
    },
  });
}
