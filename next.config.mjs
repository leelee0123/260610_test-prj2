/** @type {import('next').NextConfig} */
const nextConfig = {
  // ffmpeg/openai 호출 등 서버 처리에서 외부 패키지를 번들에서 제외
  serverExternalPackages: ["openai"],
  experimental: {
    // 대용량 영상 업로드 허용 (Server Action 미사용이지만 안전하게 상향)
    serverActions: {
      bodySizeLimit: "200mb",
    },
  },
  // 런타임 산출물(.tmp/, reports/)에 파일을 쓰면 dev 파일 워처가 전체 페이지 리로드를
  // 트리거해 검수 완료 직후 결과가 초기화된다. 워처에서 제외한다.
  // (현재 dev는 webpack. --turbopack 사용 시엔 산출물을 프로젝트 밖으로 옮겨야 함)
  webpack: (config, { dev }) => {
    if (dev) {
      config.watchOptions = {
        ...config.watchOptions,
        ignored: ["**/node_modules/**", "**/.tmp/**", "**/reports/**"],
      };
    }
    return config;
  },
};

export default nextConfig;
