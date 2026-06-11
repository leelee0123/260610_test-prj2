// 방송심의 규정 PDF에서 텍스트를 추출해 stdout 으로 출력한다.
// 사용: node scripts/extract-pdf.mjs "경로.pdf"
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const pdfParse = require("pdf-parse");

const file = process.argv[2];
if (!file) {
  console.error("PDF 경로를 인자로 주세요.");
  process.exit(1);
}

const buf = await readFile(file);
const data = await pdfParse(buf);
process.stdout.write(data.text);
