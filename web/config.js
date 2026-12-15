// 브라우저 공개 설정 — 여기에는 공개값(Supabase URL, anon/publishable 키)만 둔다. (PRD SEC-01)
//
// 절대 넣지 말 것: service_role 키, sb_secret_ 키, DB 비밀번호, LLM API 키.
// (main.js 가 service_role / sb_secret_ 형태의 키를 감지하면 실행을 멈춘다.)
//
// 값을 채우는 방법 (둘 중 하나)
//   1) 권장(로컬 개발): 이 파일은 그대로 두고, 같은 폴더에 web/config.local.js 를 만든다.
//      config.local.js 는 .gitignore 대상이라 커밋되지 않는다.
//        export default {
//          SUPABASE_URL: 'https://<project-ref>.supabase.co',
//          SUPABASE_ANON_KEY: '<anon 또는 publishable 키>',
//        };
//      값은 Supabase 대시보드 > Project Settings > API (또는 API Keys)에서 복사한다.
//   2) 배포(GitHub Pages): 이 파일의 자리표시자를 실제 공개값으로 바꿔 배포한다.
//      anon 키는 공개값이지만 저장소 위생을 위해 배포 단계(M6)에서 넣는 것을 원칙으로 한다.
//
// 이 파일의 값이 자리표시자이면 main.js 가 config.local.js 를 불러와 덮어쓴다.
export default {
  SUPABASE_URL: 'https://YOUR-PROJECT-REF.supabase.co',
  SUPABASE_ANON_KEY: 'YOUR-SUPABASE-ANON-KEY',
};
