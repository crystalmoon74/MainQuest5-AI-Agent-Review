// agent-run 문서 동작(add_document·mask_preview)과 본문 상한 단위 테스트 (M3b-T33) — 순수 모듈 documents.ts. LLM·DB 0회.
// 10만 자 마스킹 시간도 여기서 측정해 출력한다(Edge CPU 2초 대비 참고값, Node 실측).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  prepareAddDocument, addDocumentError, addDocumentResponse, buildMaskPreview, bodyLimitError, readBodyCapped, parseJsonObject,
  START_BODY_MAX, ADD_DOCUMENT_BODY_MAX, DOC_CHARS_MAX,
} from '../../functions/_shared/agent/documents.ts';
import { maskPii } from '../../functions/_shared/pii/mask.ts';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const CASE4 = JSON.parse(readFileSync(`${ROOT}eval/cases/case-04.json`, 'utf8'));
const AGENT_RUN = readFileSync(`${ROOT}supabase/functions/agent-run/index.ts`, 'utf8');
const PID = '22222222-2222-4222-8222-222222222222';
const body = (over = {}) => ({
  action: 'add_document', project_id: PID, filename: '퇴사 절차.txt', source: 'txt', mime: 'text/plain', type_tag: 'sop', byte_size: 1200,
  text: CASE4.problem, ...over,
});

test('add_document: case-04 가짜 PII 8종이 마스킹되고 탐침 19개가 RPC 인자·응답 어디에도 없다', () => {
  const r = prepareAddDocument(body());
  assert.equal(r.ok, true);
  assert.deepEqual(r.rpc.p_findings, CASE4.pii.expected_findings);
  const everything = JSON.stringify(r);
  for (const probe of CASE4.pii.leak_probes) assert.ok(!everything.includes(probe), `leak ${probe}`);
  for (const f of CASE4.pii.fakes) assert.ok(r.masked_text.includes(f.expected_token));
  assert.equal(r.rpc.p_masked_text, r.masked_text);
  assert.equal(r.project_id, PID);
  assert.deepEqual(Object.keys(r.rpc).sort(), ['p_byte_size', 'p_filename', 'p_findings', 'p_masked_text', 'p_mime', 'p_project_id', 'p_source', 'p_type_tag']);
});

test('add_document: NUL·제어문자는 RPC 전에 제거(SEC-F-22), 파일명 줄바꿈은 공백, CRLF 는 LF', () => {
  const r = prepareAddDocument(body({ filename: 'a\u0000b\u0007\nc.txt', mime: 'text/\u0000plain', text: '첫 줄\u0000\r\n둘째\u0001 줄\u0008\u000B끝' }));
  assert.equal(r.ok, true);
  assert.equal(r.rpc.p_filename, 'ab c.txt');
  assert.equal(r.rpc.p_mime, 'text/plain');
  assert.equal(r.masked_text, '첫 줄\n둘째 줄 끝');
  assert.doesNotMatch(r.masked_text, /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/);   // RPC invalid_text 정규식과 같은 범위
});

test('add_document: 필드 검사 -> bad_request / invalid_document / empty_text', () => {
  const st = (o) => { const r = prepareAddDocument(body(o)); return r.ok ? 'ok' : `${r.status}:${r.error}`; };
  assert.equal(st({ project_id: 'x' }), '400:bad_request');
  assert.equal(st({ text: 123 }), '400:bad_request');
  assert.equal(st({ filename: undefined }), '400:bad_request');
  assert.equal(st({ byte_size: '12' }), '400:bad_request');
  assert.equal(st({ source: 'exe' }), '400:invalid_document');
  assert.equal(st({ type_tag: 'secret' }), '400:invalid_document');
  assert.equal(st({ filename: '\u0000 ' }), '400:invalid_document');
  assert.equal(st({ filename: 'a'.repeat(201) }), '400:invalid_document');
  assert.equal(st({ filename: '가'.repeat(200) }), 'ok');
  assert.equal(st({ mime: 'm'.repeat(101) }), '400:invalid_document');
  assert.equal(st({ byte_size: -1 }), '400:invalid_document');
  assert.equal(st({ byte_size: 1.5 }), '400:invalid_document');
  assert.equal(st({ byte_size: 10485761 }), '400:invalid_document');
  assert.equal(st({ text: ' \n\t\u0000\r\n ' }), '400:empty_text');
  assert.equal(st({ type_tag: undefined, mime: undefined, byte_size: undefined }), 'ok');   // 기본값 other·''·0
  const d = prepareAddDocument(body({ type_tag: undefined, mime: undefined, byte_size: undefined }));
  assert.deepEqual([d.rpc.p_type_tag, d.rpc.p_mime, d.rpc.p_byte_size], ['other', '', 0]);
});

test('add_document: 길이는 코드 포인트 기준 100,000자(마스킹 전 차단 + 마스킹 뒤 재검사)', () => {
  const st = (text) => { const r = prepareAddDocument(body({ text })); return r.ok ? `ok:${[...r.masked_text].length}` : r.error; };
  assert.equal(st('가'.repeat(DOC_CHARS_MAX)), `ok:${DOC_CHARS_MAX}`);
  assert.equal(st('가'.repeat(DOC_CHARS_MAX + 1)), 'document_too_long');
  assert.equal(st('😀'.repeat(DOC_CHARS_MAX)), `ok:${DOC_CHARS_MAX}`);        // UTF-16 200,000 단위지만 10만 자 (Postgres char_length 와 같음)
  assert.equal(st('😀'.repeat(DOC_CHARS_MAX + 1)), 'document_too_long');
});

test('add_document 오류 매핑(D29): 22023·54000·P0002·55000·42501, 그 밖 500 internal', () => {
  const m = (c, t) => { const f = addDocumentError(c, t); return `${f.status}:${f.error}`; };
  assert.equal(m('22023', 'invalid_document'), '400:invalid_document');
  assert.equal(m('22023', 'empty_text'), '400:empty_text');
  assert.equal(m('22023', 'document_too_long'), '400:document_too_long');
  assert.equal(m('22023', 'invalid_text'), '400:invalid_text');
  assert.equal(m('22023', 'invalid_findings'), '500:internal');
  assert.equal(m('54000', 'document_limit'), '409:document_limit');
  assert.equal(m('54000', 'document_total_limit'), '409:document_total_limit');
  assert.equal(m('P0002', 'not_found'), '404:not_found');
  assert.equal(m('55000', 'project_deleted'), '404:project_deleted');
  assert.equal(m('42501', 'forbidden'), '403:forbidden');
  assert.equal(m('22P05', ''), '500:internal');
  assert.equal(m(null, ''), '500:internal');
});

test('add_document 응답: document 안에는 masked_text 없음, 본문은 최상위 masked_text 하나(계약 48-D)', () => {
  const row = { id: 'd1', project_id: PID, filename: 'f.txt', source: 'txt', mime: '', type_tag: 'sop', byte_size: 1, chars: 3, findings: [], created_at: 't', input_version: 4, masked_text: 'x' };
  const res = addDocumentResponse(row, '본문');
  assert.deepEqual(Object.keys(res), ['document', 'masked_text', 'input_version']);
  assert.deepEqual(Object.keys(res.document), ['id', 'filename', 'source', 'mime', 'type_tag', 'byte_size', 'chars', 'findings', 'created_at']);
  assert.equal(res.masked_text, '본문');
  assert.equal(res.input_version, 4);
});

test('본문 상한: start·mask_preview 4KB 초과 400, add_document 450KB 초과 413', () => {
  assert.equal(bodyLimitError('start', START_BODY_MAX), null);
  assert.deepEqual(bodyLimitError('start', START_BODY_MAX + 1), { ok: false, status: 400, error: 'bad_request' });
  assert.deepEqual(bodyLimitError('mask_preview', START_BODY_MAX + 1), { ok: false, status: 400, error: 'bad_request' });
  assert.deepEqual(bodyLimitError(undefined, START_BODY_MAX + 1), { ok: false, status: 400, error: 'bad_request' });
  assert.equal(bodyLimitError('add_document', ADD_DOCUMENT_BODY_MAX), null);
  assert.deepEqual(bodyLimitError('add_document', ADD_DOCUMENT_BODY_MAX + 1), { ok: false, status: 413, error: 'payload_too_large' });
  // 10만 자 한글 본문(UTF-8 3바이트) = 300,000바이트 + 필드 < 450KB
  const big = JSON.stringify(body({ text: '가'.repeat(DOC_CHARS_MAX) }));
  assert.ok(Buffer.byteLength(big) < ADD_DOCUMENT_BODY_MAX);
});

test('readBodyCapped: Content-Length 없이 흘려보내도 상한에서 끊는다, 잘못된 UTF-8 은 read_error', async () => {
  const stream = (n, chunk = 1024) => new ReadableStream({
    start(c) { for (let i = 0; i < n; i += chunk) c.enqueue(new Uint8Array(Math.min(chunk, n - i)).fill(0x61)); c.close(); },
  });
  const req = (s, headers = {}) => new Request('http://x/', { method: 'POST', body: s, headers, duplex: 'half' });
  assert.deepEqual(await readBodyCapped(req(stream(5000)), 4096), { ok: false, reason: 'too_large' });
  const ok = await readBodyCapped(req(stream(4096)), 4096);
  assert.equal(ok.ok, true);
  assert.equal(ok.text.length, 4096);
  assert.deepEqual(await readBodyCapped(req('{}', { 'content-length': '999999' }), 4096), { ok: false, reason: 'too_large' });
  const bad = new ReadableStream({ start(c) { c.enqueue(new Uint8Array([0xff, 0xfe])); c.close(); } });
  assert.deepEqual(await readBodyCapped(req(bad), 4096), { ok: false, reason: 'read_error' });
  assert.equal(parseJsonObject('[1]'), null);
  assert.deepEqual(parseJsonObject('{"a":1}'), { a: 1 });
});

test('mask_preview: case-04 입력·문서 마스킹, findings 합계, 탐침 0, 저장본 재마스킹(멱등)', () => {
  const raw = { task_name: CASE4.task_name, problem: CASE4.problem, goal: CASE4.goal, answers: [{ question_id: 'q1', question: '연락처?', answer: '010-0000-1234' }] };
  const storedPrepared = prepareAddDocument(body());
  const docs = [
    { id: 'd1', filename: 'a.txt', type_tag: 'sop', masked_text: storedPrepared.masked_text, findings: storedPrepared.rpc.p_findings },
    // 규칙이 바뀌어 저장본에 남은 값이 있다고 가정: 다시 마스킹되고 findings 에 더해진다
    { id: 'd2', filename: 'b.txt', type_tag: 'other', masked_text: '담당 fake.user01@example.test', findings: [] },
  ];
  const p = buildMaskPreview(raw, docs);
  assert.deepEqual(Object.keys(p), ['input', 'docs', 'total_findings']);
  assert.deepEqual(Object.keys(p.input), ['task_name', 'problem', 'goal', 'answers', 'findings']);
  assert.deepEqual(Object.keys(p.docs[0]), ['id', 'filename', 'type_tag', 'masked_text', 'findings']);
  const everything = JSON.stringify(p);
  for (const probe of CASE4.pii.leak_probes) assert.ok(!everything.includes(probe), `leak ${probe}`);
  assert.equal(p.docs[0].masked_text, storedPrepared.masked_text);
  assert.deepEqual(p.docs[0].findings, CASE4.pii.expected_findings);
  assert.deepEqual(p.docs[1].findings, [{ type: 'email', count: 1 }]);
  assert.equal(p.input.answers[0].answer, '[전화번호]');
  const inputCount = p.input.findings.reduce((n, f) => n + f.count, 0);
  assert.equal(p.total_findings, inputCount + 8 + 1);
});

test('mask_preview 는 LLM·한도 소비·저장 경로를 부르지 않는다(agent-run 소스 정적 검사)', () => {
  const start = AGENT_RUN.indexOf('async function maskPreview');
  const end = AGENT_RUN.indexOf('\n}\n', start);
  assert.ok(start > 0 && end > start);
  const fn = AGENT_RUN.slice(start, end);
  for (const bad of ['gateway', 'llm', 'consume', 'claim', '.rpc(', 'serviceClient', 'insert', 'update(']) {
    assert.ok(!fn.includes(bad), `maskPreview 안에 ${bad}`);
  }
  assert.ok(fn.includes('userClient(token)'), '사용자 토큰으로 읽기');
});

test('agent-run 진단 로그에 파일명·본문·토큰·사용자 id 필드가 없다(정적 검사)', () => {
  const logs = [...AGENT_RUN.matchAll(/\blog\(\{([^}]*)\}\)/g)].map((m) => m[1]);
  assert.ok(logs.length >= 10);
  const allowed = new Set(['event', 'db_code', 'http_status', 'run_id', 'error_code', 'key_source', 'stage', 'what', 'provider', 'model', 'status', 'chars', 'error_name']);
  for (const l of logs) {
    const parts = l.split(',').map((x) => x.trim()).filter((x) => x && !x.startsWith('...'));
    for (const part of parts) {
      const key = /^([a-z_]+)\s*:?/.exec(part)?.[1] ?? part;
      assert.ok(allowed.has(key), `허용 밖 로그 필드 ${key}: ${l}`);
      for (const bad of ['filename', 'masked_text', 'accessToken', 'auth.token', 'userId', 'apiKey', 'rb.text', 'body']) {
        assert.ok(!part.includes(bad), `로그 값 ${bad}: ${l}`);
      }
    }
  }
  assert.ok(!AGENT_RUN.includes('stage_not_supported'));
  assert.ok(!AGENT_RUN.includes('IMPLEMENTED_STAGES'));
});

test('측정: 10만 자 마스킹 시간(Node, 5회 중앙값) — Edge CPU 2초 대비 참고값', () => {
  const unit = CASE4.problem + '\n';
  const mixed = unit.repeat(Math.ceil(DOC_CHARS_MAX / unit.length)).slice(0, DOC_CHARS_MAX);
  const digits = ('0123456789 '.repeat(10000)).slice(0, DOC_CHARS_MAX);              // 숫자 묶음 최악 경우 후보
  const hangul = ('가나다라마바사 아자차카타파하\n').repeat(7000).slice(0, DOC_CHARS_MAX);
  const sep = ('010-0000-12 34 / 5678_99 . ').repeat(4000).slice(0, DOC_CHARS_MAX);   // 구분자 섞인 숫자
  const measure = (text) => {
    const xs = [];
    for (let i = 0; i < 5; i++) {
      const t = performance.now();
      const r = prepareAddDocument(body({ text }));
      xs.push(performance.now() - t);
      assert.equal(r.ok, true);
    }
    xs.sort((a, b) => a - b);
    return Math.round(xs[2]);
  };
  const res = { mixed_pii: measure(mixed), digits: measure(digits), hangul: measure(hangul), separators: measure(sep) };
  const findings = maskPii(mixed).findings.reduce((n, f) => n + f.count, 0);
  console.log(`[측정] 10만 자 add_document 준비(stripControls+maskPii) 중앙값 ms: ${JSON.stringify(res)}, mixed findings=${findings}`);
  // 상한은 느슨하게(CI 편차). Edge 판단은 changes 파일에 기록
  for (const [k, v] of Object.entries(res)) assert.ok(v < 2000, `${k} ${v}ms`);
});

test('SEC-F-24(재작업 2): 파일명도 마스킹 — 일반·NBSP·전각·(02)·폭 없는 문자 변형, RPC 인자·응답에 원문 0', () => {
  const names = [
    ['SEC_010-0000-1234_고객명단.txt', '[전화번호]'],
    ['명단 010 0000 1234.txt', '[전화번호]'],                 // NBSP
    ['명단 ０１０－００００－１２３４.txt', '[전화번호]'],               // 전각 숫자·하이픈
    ['지점 (02) 0000-5678 연락처.docx', '[전화번호]'],                  // 괄호 지역번호
    ['주민 990230​-1000001.pdf', '[주민번호]'],                    // 폭 없는 공백
    ['fake.user01@example.test 회신.md', '[이메일]'],
  ];
  for (const [fname, token] of names) {
    const r = prepareAddDocument(body({ filename: fname }));
    assert.equal(r.ok, true, fname);
    assert.ok(r.rpc.p_filename.includes(token), `${fname} -> ${r.rpc.p_filename}`);
    const blob = JSON.stringify(r.rpc.p_filename);
    for (const probe of CASE4.pii.leak_probes) assert.ok(!blob.includes(probe), `${fname} leak ${probe}`);
    const res = addDocumentResponse({ id: 'd', filename: r.rpc.p_filename, source: 'txt', mime: '', type_tag: 'sop', byte_size: 1, chars: 1, findings: [], created_at: 't', input_version: 1 }, r.masked_text);
    assert.equal(res.document.filename, r.rpc.p_filename);
  }
  assert.equal(prepareAddDocument(body({ filename: '보고서.txt' })).rpc.p_filename, '보고서.txt', 'PII 없는 이름은 그대로');
});

test('SEC-F-24: 파일명 길이는 마스킹 뒤 200 코드 포인트, 원문 1,000 초과는 마스킹 전 거부', () => {
  const st = (n) => { const r = prepareAddDocument(body({ filename: n })); return r.ok ? `ok:${[...r.rpc.p_filename].length}` : r.error; };
  // 원문 203자지만 전화번호(13자)가 [전화번호](6자)로 줄어 196자 -> 통과
  assert.equal(st('가'.repeat(190) + '010-0000-1234'), 'ok:196');
  assert.equal(st('가'.repeat(201)), 'invalid_document');
  assert.equal(st('가'.repeat(1001)), 'invalid_document');
});

test('SEC-F-24: mask_preview 는 옛 행의 원문 파일명도 마스킹해 응답', () => {
  const p = buildMaskPreview({ task_name: 't', problem: 'p', goal: null, answers: [] },
    [{ id: 'd1', filename: 'SEC_010-0000-1234_고객명단.txt', type_tag: 'other', masked_text: '본문', findings: [] }]);
  assert.equal(p.docs[0].filename, 'SEC_[전화번호]_고객명단.txt');
});
