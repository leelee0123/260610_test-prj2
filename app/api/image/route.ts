import { readFile } from "node:fs/promises";
import path from "node:path";

export const runtime = "nodejs";

const REPORTS_ROOT = path.join(process.cwd(), "reports");

/**
 * reports/<dir>/<file> 의 위반 프레임 이미지를 서빙한다.
 * 경로 탈출(path traversal) 방지를 위해 reports 루트 하위인지 검증.
 */
export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const dir = searchParams.get("dir") ?? "";
  const fileParam = searchParams.get("file") ?? "";

  // basename 만 허용 (경로 구분자/.. 차단). 성김 frame_0001.jpg / 조밀 seg003_frame_0002.jpg 모두 허용.
  const dirName = path.basename(dir);
  const fileName = path.basename(fileParam);
  if (!dirName || !fileName || !/^[\w-]+\.jpg$/.test(fileName)) {
    return new Response("Bad request", { status: 400 });
  }

  const target = path.join(REPORTS_ROOT, dirName, fileName);
  if (!target.startsWith(REPORTS_ROOT + path.sep)) {
    return new Response("Forbidden", { status: 403 });
  }

  try {
    const buf = await readFile(target);
    return new Response(new Uint8Array(buf), {
      headers: {
        "content-type": "image/jpeg",
        "cache-control": "no-store",
      },
    });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}
