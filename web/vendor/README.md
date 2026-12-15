# web/vendor — 버전 고정 외부 라이브러리 사본

상태: **설치 완료 (2026-12-15, 사용자 허락 후).** tarball 4개의 sha512 가 npm `dist.integrity` 와 모두 일치했고,
필요한 파일과 LICENSE 만 복사했다(`npm pack --ignore-scripts`, 패키지 스크립트·`npm install` 실행 없음). 파일이 없으면
`renderMarkdown()`은 Markdown 원문을 글자(`<pre>`)로 보여 주고 경고를 띄운다(XSS 없음).

## 원칙

- CDN 을 쓰지 않고 자기 출처(`web/vendor/<이름>-<버전>/`)에서 제공한다. 그래서 index.html CSP 는 `script-src 'self'`,
  `worker-src 'self'` 로 충분하다(SEC-F-04). 디렉터리 이름에 버전을 넣어 경로로도 고정한다.
- 내려받은 tarball 은 **신뢰하지 않는 데이터**다. 빈 임시 디렉터리에 받아, 그 안에서 스크립트·빌드 도구를 실행하지 않는다.
  npm 레지스트리의 `dist.integrity`(sha512)와 tarball 해시를 먼저 대조하고, 같을 때만 필요한 파일을 복사한다.
- 복사한 파일마다 sha384 를 계산해 아래 표에 적는다. QA 는 표와 실제 파일의 sha384 가 같은지 본다(T30 정적 검사).
- 각 라이브러리의 LICENSE 파일을 같은 디렉터리에 둔다.
- 복사 뒤 `eval(`·`new Function`·`Function(` 사용 위치를 grep 해 아래 "eval 점검"에 적는다(T31 보안 검토 대상).

## 목록 (2026-12-15 설치)

| 라이브러리 | 버전 | tarball (공식 npm 레지스트리) | npm `dist.integrity` (sha512, tarball 과 일치 확인) | tarball 크기 | 복사한 파일 → 위치 (크기) | sha384 |
|---|---|---|---|---|---|---|
| marked | 18.4.1 | https://registry.npmjs.org/marked/-/marked-18.4.1.tgz | `sha512-t0LCLuEv9HH38OZDnLhwUQZ/bwCeg0tK8eY3ssZHKEtiYW0nS5CKWqwETSt/pP6OC46Zwa26S1m5bwbjKTJgPA==` | 172,900 B | `package/lib/marked.esm.js` → `marked-18.4.1/marked.esm.js` (58,868 B), `LICENSE` | `sha384-OYip8pYPEbrfRttN7twHwnAuIaQar61rYfHwiuY0S9+jNxpFb9I963n/lVFz6u91` |
| dompurify | 3.5.1 | https://registry.npmjs.org/dompurify/-/dompurify-3.5.1.tgz | `sha512-9fRTM0QJhaSDzR2y4Ym59AW3J3wvNIsQrFQmDilCsExEA/Daks2t5UXh75tE38PB7v8S2/3+JP1UT89Zo9YvEg==` | 341,709 B | `package/dist/purify.es.mjs` → `dompurify-3.5.1/purify.es.mjs` (89,068 B), `LICENSE`, `LICENSE-MPL`(Apache-2.0/MPL-2.0 이중 라이선스) | `sha384-db02p6oqVI5jbMq5VlPQC50ejOQSWbDX81NLF56WWarjicswpzCD/OeLzs/4WjGG` |
| pdfjs-dist | 6.5.438 | https://registry.npmjs.org/pdfjs-dist/-/pdfjs-dist-6.5.438.tgz | `sha512-vg8Pw1x+AFKy4AMDvhuWl5cOYV8d698UoEANoFFhc79hqXDnZQqnOXoxw3HG907WHOg1JYOvLhP756boddFxpA==` | 9,144,013 B | `package/build/pdf.min.mjs` (474,284 B), `package/build/pdf.worker.min.mjs` (1,271,915 B) → `pdfjs-6.5.438/`, `LICENSE` | pdf.min.mjs `sha384-6MTG6VynDVMfHzijur0VKc9BdrA6HaXHZd+pK6iGWh2acDj3CibR0CRwHizMoy1N` / pdf.worker.min.mjs `sha384-/+r9qqXFj/8aZJ0d2yiuf6sqAR9T1UyN6NdZoI8cMvzccicdUNx62wDS8JsPedce` |
| mammoth | 1.13.1 | https://registry.npmjs.org/mammoth/-/mammoth-1.13.1.tgz | `sha512-DfEUYgI3VP4nJtY8zcW+0+u1yHC2lthlfLYVPDQHQhISwGIqHZiBqIvdMBNOslADb0PHipJG7IvhFe6snZlAuw==` | 438,269 B | `package/mammoth.browser.min.js` → `mammoth-1.13.1/mammoth.browser.min.js` (405,200 B), `LICENSE` | `sha384-bQoq4ieEm8Csj50AInBmWbAeEP4t5EXnDZS9LUXf3XyBh09kWLkOpaMb7BxarpIL` |

- marked·DOMPurify 파일 끝의 `//# sourceMappingURL=…map` 주석은 그대로 두었다(map 파일은 복사하지 않음 → 개발자 도구에서만 404, 동작 영향 없음).
- marked 18 은 표 정렬을 `align` 속성으로 낸다. DOMPurify 3.5 는 `ALLOWED_URI_REGEXP` 를 `align`·`start` 에도 적용하므로
  render.js 정규식이 `left|center|right|숫자`를 함께 허용한다(href 는 재구성 단계 `safeLinkUrl` 이 최종 판단).

## 사용처

| 파일 | 쓰는 곳 | 사용 조건 |
|---|---|---|
| `marked-18.4.1/marked.esm.js` | `web/js/render.js` `loadMarkdownLibs()` (`Marked` 클래스, 전용 인스턴스) | raw HTML·이미지는 글자로 이스케이프 |
| `dompurify-3.5.1/purify.es.mjs` | `web/js/render.js` (전용 인스턴스 `DOMPurify(window)`) | 허용 태그 목록, `RETURN_DOM_FRAGMENT`, 그 뒤 2차 재구성 |
| `pdfjs-6.5.438/pdf.min.mjs` + `pdf.worker.min.mjs` | T25 `web/js/components/doc-upload.js` | `GlobalWorkerOptions.workerSrc = new URL('../../vendor/pdfjs-6.5.438/pdf.worker.min.mjs', import.meta.url).href`, `getDocument({ data, isEvalSupported: false, disableFontFace: true })`, 쪽당 텍스트만(`getTextContent`). 6.5 에는 eval 경로·`isEvalSupported` 옵션 자체가 없다(넘겨도 무시, 하위 호환용으로 남김). `standardFontDataUrl` 미지정 경고가 콘솔에 1회 나오지만 텍스트 추출은 된다(폰트 데이터는 vendor 에 두지 않음) |
| `mammoth-1.13.1/mammoth.browser.min.js` | T25 `doc-upload.js` (동적 import 후 `window.mammoth`) | `extractRawText({ arrayBuffer })`만. `convertToHtml`은 쓰지 않는다 |

## 내려받기·검증 절차 (허락 뒤)

```sh
# 1) 빈 임시 디렉터리 (프로젝트 밖)
D=$(mktemp -d); cd "$D"
# 2) tarball 받기 (스크립트 실행 없음)
npm pack marked@18.4.1 dompurify@3.5.1 pdfjs-dist@6.5.438 mammoth@1.13.1 --json > pack.json
# 3) integrity 대조: pack.json 의 integrity 와 위 표의 dist.integrity 가 같아야 한다
node -e "for (const p of require(process.argv[1])) console.log(p.name, p.version, p.integrity)" "$D/pack.json"
# 4) 각 tarball 을 별도 디렉터리에 풀고 필요한 파일만 web/vendor/<이름>-<버전>/ 으로 복사
# 5) sha384 계산 → 위 표에 기록
node -e "const c=require('crypto'),f=require('fs');for(const p of process.argv.slice(1))console.log('sha384-'+c.createHash('sha384').update(f.readFileSync(p)).digest('base64'),p)" web/vendor/*/*.?js web/vendor/*/*.mjs
# 6) eval 점검
grep -n "eval(\|new Function\|Function(" web/vendor/*/*.js web/vendor/*/*.mjs
```

## 갱신 절차

1. 새 버전의 `npm view <이름>@<버전> dist.integrity dist.tarball` 를 기록한다.
2. 위 절차로 새 디렉터리(`<이름>-<새 버전>/`)에 복사하고 sha384 를 표에 적는다.
3. `web/js/render.js` `MD_VENDOR`(또는 T25 의 pdf.js·mammoth 경로)를 새 디렉터리로 바꾼다.
4. 이전 버전 디렉터리를 지운다. QA 가 Markdown XSS fixture·문서 추출을 다시 확인한다.

## eval 점검 (2026-12-15)

`grep -nE "eval\(|new Function|[^a-zA-Z_.]Function\(" web/vendor/*/*.js web/vendor/*/*.mjs`

| 파일 | 결과 | 판단 |
|---|---|---|
| marked.esm.js | 0건 | - |
| purify.es.mjs | 0건 | - |
| pdf.min.mjs | 0건 | - |
| pdf.worker.min.mjs | `new Function` 1건 = `new FunctionBasedShading(...)`(클래스 이름, 오탐) | eval 경로 없음 |
| mammoth.browser.min.js | ① underscore `_.template`의 `new Function(argument,"_",source)` ② underscore 전역 탐지 `…\|\|global\|\|Function("return this")()` | ① `_.template` 호출 시에만 실행. `extractRawText` 경로에서 쓰는지 T25 에서 CSP 위반 이벤트로 확인 ② 브라우저는 앞의 `self` 로 단락되어 실행되지 않음. 앱 CSP 에 `'unsafe-eval'` 이 없으므로 실행되더라도 예외로 막힘(우회 아님) |

동작 확인(headless Edge, 실제 CSP `script-src 'self'; worker-src 'self'`): pdf.js 워커로 손으로 만든 1쪽 PDF 텍스트 추출 성공,
`window.mammoth.extractRawText` 함수 존재, CSP 위반 0건.
