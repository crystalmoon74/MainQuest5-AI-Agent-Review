---
name: frontend-conventions
description: "정적 웹 프런트엔드(web/) 작성 규칙: 파일 구조, 해시 라우터, 왼쪽 단계 메뉴(STEP 1~5)와 잠금 상태, 실행 로그 패널, 관리자 화면, 아티팩트 스타일 디자인 토큰, 안전한 Markdown 렌더링, Supabase 클라이언트 사용법. web/ 아래 HTML·CSS·JS를 만들거나 고칠 때 사용한다."
---

# 프런트엔드 작성 규칙

## 1. 구조

```
web/
├── index.html            # 단일 페이지, <div id="app">
├── config.js             # SUPABASE_URL, SUPABASE_ANON_KEY (공개값만)
├── css/tokens.css        # 디자인 토큰
├── css/app.css
└── js/
    ├── main.js           # 부트스트랩, 세션 확인
    ├── router.js         # #/login, #/projects, #/p/{id}/step/{n}, #/admin/...
    ├── api.js            # supabase-js 래퍼 + Edge Function 호출 (fetch 한 곳에 모음)
    ├── render.js         # 안전한 렌더링 유틸 (아래 4절)
    ├── components/       # sidebar.js, log-panel.js, banner.js, ...
    ├── steps/step1.js ~ step5.js
    └── admin/users.js, departments.js, projects.js, llm.js, ops.js
```

- 빌드 도구 없이 ES 모듈로 동작해야 한다. GitHub Pages에 그대로 올리기 위해서다. 외부 라이브러리는 버전을 고정한 CDN URL에 `integrity`(SRI) 속성을 붙여 쓴다.
- 기존 사이트의 `core.js`(C1~C8 표시), 샘플 데이터 화면은 재사용할 수 있지만, Gemini 직접 호출 코드와 `localStorage`의 키 저장 코드는 가져오지 않는다.

## 2. 단계 메뉴와 상태

- 사이드바 항목: STEP 1 업무 입력 · STEP 2 업무 분석 · STEP 3 적합성 판정 · STEP 4 PRD 생성 · STEP 5 결과·내보내기
- 상태 아이콘: 완료 ✓ · 진행 중 ● · 잠김 🔒 · 재실행 필요 ↻
- 잠금 규칙은 `artifacts`의 승인 여부(`approved_at`)로 계산한다. 앞 단계가 수정되면 뒤 단계는 ↻로 바꾼다.
- 승인 ② 화면에서 등급·점수를 바꾸면 사유 입력을 필수로 한다.

## 3. 실행 로그 패널

- 우측 접이식 패널. `run_logs`를 `seq` 순으로 보여 주고 실행 중에는 2초 간격 폴링(또는 Realtime 구독)으로 갱신한다.
- 한 줄 형식: `시간 · type 배지 · 도구 이름 · 요약 · 소요 ms · 토큰`. 오류는 빨간 배지.
- 실행 중에는 취소 버튼을 보여 준다.

## 4. 안전한 렌더링 (SEC-03)

- 사용자 입력과 LLM 출력은 `textContent`로 넣는다.
- Markdown은 `render.js`의 `renderMarkdown()` 한 곳에서만 HTML로 바꾸고, 결과를 DOMPurify로 정화한 뒤 넣는다. 다른 파일에서 `innerHTML =`을 쓰면 안 된다. QA가 `grep -n "innerHTML" web/js`로 확인한다.
- 링크는 `rel="noopener noreferrer"`를 붙이고 `javascript:` 스킴을 막는다.
- 렌더러 시험은 안전성(XSS 표본)과 함께 **내용 보존** 표본을 처음부터 넣는다: 범위 표기(`3~4시간`, `1~2회`), 표 정렬, 번호 목록 시작값, 코드·인용, 한글 문장. 라이브러리 기본 확장(GFM 단일 `~` 취소선 등)이 수치를 바꾸면 화면과 내보내기 파일이 함께 틀린다(M3b-2 F1: XSS 12종은 통과했지만 "3~4시간"이 "34시간"으로 표시).

## 5. 디자인 토큰 ("아티팩트 디자인")

카드형, 넉넉한 여백, 단일 액센트 색. 먼저 STEP 1 화면 한 장으로 확정한 뒤 전체에 적용한다.

```css
:root{
  --bg:#faf9f7; --surface:#ffffff; --border:#e7e5e0; --text:#1f1e1c; --muted:#6b6862;
  --accent:#c96442; --accent-weak:#f6e7e1; --ok:#2f7d4f; --warn:#b7791f; --err:#b3261e;
  --radius:12px; --space:8px; --font: "Pretendard", system-ui, sans-serif;
}
```
- 무료 티어 경고 배너(LLM-08)는 `--warn` 배경으로 모든 화면 최상단에 고정한다.

## 6. 인증과 오류

- 세션이 없으면 `#/login`으로 보낸다. `profiles.status = 'pending'`이면 "승인 대기" 화면을 보여 준다.
- 관리자 메뉴는 `role = 'admin'`일 때만 보이지만, 이는 편의 기능이다. 권한은 RLS가 강제한다.
- API 오류는 사용자에게 한국어 메시지로, 상세는 콘솔에만 남긴다. 429는 한도 안내 문구를 쓴다.

## 7. 확인 방법

- 로컬: `npx serve web` 또는 `python -m http.server -d web 5173` 뒤 브라우저로 확인한다.
- 변경한 화면마다 changes 파일에 "확인 경로(#/...)와 기대 동작"을 적어 QA가 그대로 따라 할 수 있게 한다.
