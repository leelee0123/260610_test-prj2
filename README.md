# 금칙 영상 자동 검수 (로컬 Next.js)

방송심의 기준으로 영상을 프레임 단위 자동 검수하는 로컬 웹 도구입니다.
영상을 업로드하면 N초 간격으로 프레임을 뽑아 OpenAI 비전 모델로 판정하고, 종합 리포트를 만듭니다.

## 스크린샷

![금칙 영상 자동 검수 화면](docs/images/screenshot.png)

## 사전 요구사항
- Node.js 18+ (개발 환경 v24 확인)
- **ffmpeg / ffprobe** 가 PATH에 있어야 함 (`ffmpeg -version` 으로 확인)

## 설정
1. 의존성 설치
   ```
   npm install
   ```
2. `.env.example` 을 `.env.local` 로 복사하고 키를 채웁니다.
   ```
   OPENAI_API_KEY=sk-...      # 필수
   OPENAI_MODEL=gpt-5.5       # 모델명이 유효하지 않으면 이 값만 교체 (예: gpt-4o)
   REVIEW_CONCURRENCY=3       # 프레임 동시 판정 수
   ```

## 실행
```
npm run dev
```
브라우저에서 http://localhost:3000 접속 → 영상 업로드 → 샘플링 간격(기본 5초) 설정 → **검수 시작**.

## 결과물
- 화면: 종합 판정 배지 · 프레임별 판정 표 · 위반 프레임 미리보기 · JSON/CSV 다운로드
- 로컬 폴더 `reports/<영상명>_<타임스탬프>/` 에 자동 저장:
  - `report.json` — 전체 리포트
  - `violations.csv` — 위반/검토필요 목록 (Excel 한글 호환 BOM 포함)
  - 위반/검토필요 프레임 이미지(jpg)

## 판정 기준
판단 기준은 코드가 아니라 **`rules/금칙기준.md`** 문서가 단독으로 결정합니다.
기준을 바꾸려면 이 파일만 수정하면 됩니다(코드 변경 불필요).
- 카테고리: 폭력 · 선정성 · 혐오 · 유해행위 · 개인정보 · 저작권
- 심각도: 0(해당없음) ~ 5(매우 심각)
- 종합 판정: 0=통과 / 1~2=주의 / 3=경고 / 4~5=방영 불가

## 동작 규칙(제약)
- ① 판단 기준은 코드가 아닌 `rules/금칙기준.md` → 런타임 로드 후 프롬프트 주입
- ② API 키는 `.env.local`(서버에서만 사용)
- ③ 응답 JSON이 깨지면 해당 프레임을 **'정상'으로 처리하고 계속**
- ④ 모델이 불확실하면 **'검토필요'** 로 표시

## 구조
```
app/page.tsx              업로드·진행률·결과 UI
app/api/review/route.ts   스트리밍 검수 파이프라인
app/api/image/route.ts    위반 프레임 이미지 서빙
lib/frames.ts             ffmpeg 프레임 추출
lib/openai.ts             비전 판정 + JSON 파싱 폴백
lib/aggregate.ts          종합 판정 집계
lib/report.ts             json/csv/이미지 출력
lib/rules.ts              금칙기준.md 로드
rules/금칙기준.md          판단 기준 (방송심의 규정 기반)
scripts/extract-pdf.mjs   PDF 텍스트 추출 보조 스크립트
```
