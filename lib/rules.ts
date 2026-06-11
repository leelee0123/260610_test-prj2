import { readFile } from "node:fs/promises";
import path from "node:path";

const RULES_PATH = path.join(process.cwd(), "rules", "금칙기준.md");

/**
 * 판단 기준 문서(rules/금칙기준.md)를 런타임에 로드한다.
 * 기준은 코드가 아닌 이 문서가 단독으로 결정한다 (제약①).
 * 규정이 바뀌면 이 파일만 수정하면 된다.
 */
export async function loadRules(): Promise<string> {
  try {
    return await readFile(RULES_PATH, "utf-8");
  } catch {
    throw new Error(
      `금칙기준 문서를 찾을 수 없습니다: ${RULES_PATH}\n` +
        `rules/금칙기준.md 파일을 먼저 생성하세요.`,
    );
  }
}
