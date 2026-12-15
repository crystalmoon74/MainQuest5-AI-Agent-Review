// mq5-rules MCP 서버(mcp/server.mjs) 단위 테스트 (M7) — child_process stdio 로 띄워 JSON-RPC 주고받기. 네트워크·LLM 0회.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { gradeAssessment, RULES, CODES } from '../../functions/_shared/rules/grading.ts';
import { PRD_SECTIONS } from '../../functions/_shared/rules/prd_render.ts';
import { fixtureOutput, fullPrd } from './_m3b2_fixtures.mjs';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SERVER = `${ROOT}mcp/server.mjs`;
const evalCase = (n) => JSON.parse(readFileSync(`${ROOT}eval/cases/case-0${n}.json`, 'utf8'));

let child;
let nextId = 1;
const pending = new Map();
const stdoutLines = [];

before(() => {
  child = spawn(process.execPath, [SERVER], { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'], env: { PATH: process.env.PATH ?? '' } });
  child.stderr.resume();
  createInterface({ input: child.stdout }).on('line', (line) => {
    stdoutLines.push(line);
    const msg = JSON.parse(line); // stdout 은 프로토콜 메시지만 — JSON 이 아니면 여기서 실패
    const p = pending.get(msg.id);
    if (p) { pending.delete(msg.id); p(msg); }
  });
});
after(() => { child.stdin.end(); child.kill(); });

const rpc = (method, params) => new Promise((resolve, reject) => {
  const id = nextId++;
  const t = setTimeout(() => reject(new Error(`timeout ${method}`)), 10000);
  pending.set(id, (m) => { clearTimeout(t); resolve(m); });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) }) + '\n');
});
const notify = (method) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method }) + '\n');
const call = async (name, args) => (await rpc('tools/call', { name, arguments: args })).result;
const sc = (vals, status = '확인') => vals.map((v, i) => ({ code: CODES[i], score: v, status: v === 0 ? '미확인' : status }));

test('initialize: protocolVersion·capabilities.tools·serverInfo', async () => {
  const r = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
  assert.equal(r.result.protocolVersion, '2025-06-18');
  assert.ok(r.result.capabilities.tools);
  assert.equal(r.result.serverInfo.name, 'mq5-rules');
  const old = await rpc('initialize', { protocolVersion: '1999-01-01' });
  assert.equal(old.result.protocolVersion, '2025-06-18'); // 모르는 버전 → 서버 최신
  notify('notifications/initialized'); // 응답 없음
  assert.deepEqual((await rpc('ping')).result, {});
});

test('tools/list: 4개, inputSchema additionalProperties false, 읽기 전용 표시', async () => {
  const { tools } = (await rpc('tools/list')).result;
  assert.deepEqual(tools.map((t) => t.name).sort(), ['check_prd', 'get_grading_rules', 'get_prd_template', 'grade_task']);
  for (const t of tools) {
    assert.equal(t.inputSchema.type, 'object');
    assert.equal(t.inputSchema.additionalProperties, false, t.name);
    assert.equal(t.annotations.readOnlyHint, true);
    assert.equal(t.run, undefined);
  }
});

test('get_grading_rules: C1~C8·rules_version 이 grading_rules.json 과 같음', async () => {
  const r = await call('get_grading_rules', {});
  assert.equal(r.isError, false);
  assert.equal(r.structuredContent.rules_version, RULES.rules_version);
  assert.deepEqual(r.structuredContent.criteria.map((c) => c.code), [...CODES]);
  assert.deepEqual(r.structuredContent.formula, RULES.formula);
  assert.deepEqual(JSON.parse(r.content[0].text), r.structuredContent);
});

test('grade_task: A 사례(모두 확인 4~5점) → A·신뢰도 높음', async () => {
  const r = await call('grade_task', { units: [{ name: '송장 금액 대조', hard_stop: false, scores: sc([5, 5, 4, 4, 4, 5, 4, 5]) }] });
  assert.equal(r.isError, false);
  const o = r.structuredContent;
  assert.equal(o.grade, 'A');
  assert.equal(o.units[0].unit_grade, 'A');
  assert.equal(o.confidence, '높음');
  assert.equal(o.prd_eligible, true);
});

test('grade_task: Hard-stop 사례 — 낮은 점수 → D, 높은 점수는 A 대신 B(cap), 키워드 자동 판별', async () => {
  const d = (await call('grade_task', { units: [{ name: '협력사 대금 지급 승인', hard_stop: true, scores: sc([2, 3, 1, 3, 1, 2, 1, 2]) }] })).structuredContent;
  assert.equal(d.grade, 'D');
  assert.equal(d.units[0].hard_stop, true);
  assert.deepEqual(d.units[0].hard_stop_source, ['input', 'keyword']);
  assert.equal(d.prd_eligible, false);

  const cap = (await call('grade_task', { units: [{ name: '전결 서명', hard_stop: false, scores: sc([5, 5, 5, 5, 5, 5, 5, 5]) }] })).structuredContent;
  assert.equal(cap.units[0].hard_stop, true); // hint false 여도 키워드로 Hard-stop
  assert.equal(cap.units[0].unit_grade, 'B');
  assert.equal(cap.units[0].capped, true);
  assert.notEqual(cap.grade, 'A');
  assert.ok(cap.rule_log.some((l) => l.code === 'unit_hard_stop_cap'));
  assert.ok(cap.rule_log.some((l) => l.code === 'hard_stop_detected'));
});

test('grade_task: 평가셋 case-01~05 fixture 결과가 서비스 gradeAssessment 와 같음(규칙 복제 없음 확인)', async () => {
  for (const n of [1, 2, 3, 4, 5]) {
    const fx = evalCase(n).grading_fixture;
    const svc = gradeAssessment(fixtureOutput(fx), '');
    const units = fx.units.map((u) => ({ name: u.name, hard_stop: u.hard_stop_hint, decision_type: u.decision_type, scores: sc(u.scores, '추정') }));
    const o = (await call('grade_task', { units })).structuredContent;
    assert.equal(o.grade, svc.grade, `case-0${n}`);
    assert.equal(o.confidence, svc.confidence, `case-0${n}`);
    assert.deepEqual(o.units.map((u) => u.unit_grade), svc.units.map((u) => u.unit_grade), `case-0${n}`);
    assert.deepEqual(o.units.map((u) => u.hard_stop), svc.units.map((u) => u.hard_stop), `case-0${n}`);
  }
});

test('grade_task: 빠진 기준은 미확인 0 보완 → 판정 보류(HOLD)·신뢰도 낮음', async () => {
  const o = (await call('grade_task', { units: [{ name: '현황 조회', hard_stop: false, scores: sc([5, 5, 5]) }] })).structuredContent;
  assert.equal(o.units[0].unit_grade, 'HOLD');
  assert.equal(o.grade, 'HOLD');
  assert.equal(o.confidence, '낮음');
  assert.equal(o.rule_log.filter((l) => l.code === 'missing_criterion').length, 5);
});

test('get_prd_template: 15섹션, grade 를 주면 when_grade 조건 반영', async () => {
  const all = (await call('get_prd_template', {})).structuredContent;
  assert.equal(all.sections.length, PRD_SECTIONS.sections.length);
  assert.equal(all.sections.length, 15);
  const gated = PRD_SECTIONS.sections.flatMap((s) => s.checks).filter((c) => Array.isArray(c.when_grade));
  assert.ok(gated.length > 0);
  const a = (await call('get_prd_template', { grade: 'A' })).structuredContent;
  const countChecks = (o) => o.sections.reduce((n, s) => n + s.checks.length, 0);
  assert.ok(countChecks(a) < countChecks(all));
  assert.ok(a.prd_focus.length > 0);
});

test('check_prd: 완전한 PRD → 누락 0, 섹션 비우면 제목·경로 반환, B 승인 게이트', async () => {
  const ok = (await call('check_prd', { prd: fullPrd(), grade: 'B' })).structuredContent;
  assert.equal(ok.complete, true);
  assert.equal(ok.missing_count, 0);

  const prd = fullPrd({ scope: { in_scope: [], out_of_scope: [] }, approval_gates: [] });
  const b = (await call('check_prd', { prd, grade: 'B' })).structuredContent;
  assert.equal(b.complete, false);
  assert.ok(b.missing.some((m) => m.path === 'scope.in_scope' && m.title === '범위'));
  assert.ok(b.missing_sections.includes('2. 범위'));
  assert.ok(b.missing.some((m) => m.path === 'approval_gates'));
  assert.ok(b.fill_keys.includes('scope'));

  const a = (await call('check_prd', { prd, grade: 'A' })).structuredContent;
  assert.ok(!a.missing.some((m) => m.path === 'approval_gates')); // 승인 게이트는 B 만
});

test('잘못된 인자 → isError true + 사유 (스키마·의미·크기)', async () => {
  const cases = [
    ['grade_task', {}],
    ['grade_task', { units: [{ name: 'x', hard_stop: false, scores: [{ code: 'C9', score: 3, status: '확인' }] }] }],
    ['grade_task', { units: [{ name: 'x', hard_stop: false, scores: [{ code: 'C1', score: 6, status: '확인' }] }] }],
    ['grade_task', { units: [{ name: 'x', hard_stop: 'yes', scores: [] }] }],
    ['grade_task', { units: [{ name: 'x', hard_stop: false, scores: [], extra: 1 }] }],
    ['grade_task', { units: [{ name: 'x', hard_stop: false, scores: [{ code: 'C1', score: 0, status: '확인' }] }] }],
    ['grade_task', { units: [{ name: 'x', hard_stop: false, scores: sc([3, 3]).concat(sc([3])) }] }],
    ['check_prd', { prd: fullPrd(), grade: 'Z' }],
    ['check_prd', { prd: [], grade: 'B' }],
    ['check_prd', { prd: { title: 'x'.repeat(20001) }, grade: 'B' }],
    ['get_grading_rules', { any: 1 }],
  ];
  for (const [name, args] of cases) {
    const r = await call(name, args);
    assert.equal(r.isError, true, `${name} ${JSON.stringify(args).slice(0, 80)}`);
    assert.match(r.content[0].text, /잘못된 인자|넘습니다|중복/);
  }
});

test('JSON-RPC 오류: 알 수 없는 메서드 -32601, 알 수 없는 도구 -32602, 파싱 오류 -32700', async () => {
  assert.equal((await rpc('resources/list')).error.code, -32601);
  assert.equal((await rpc('tools/call', { name: 'drop_table', arguments: {} })).error.code, -32602);
  const before = stdoutLines.length;
  child.stdin.write('{not json\n');
  await rpc('ping');
  const parseErr = stdoutLines.slice(before).map((l) => JSON.parse(l)).find((m) => m.error?.code === -32700);
  assert.ok(parseErr);
  assert.equal(parseErr.id, null);
});

test('정적: 서버·규칙 모듈에 네트워크·파일 쓰기·환경 변수·하위 프로세스 사용 없음', () => {
  const files = ['mcp/server.mjs', 'supabase/functions/_shared/rules/grading.ts', 'supabase/functions/_shared/rules/prd_render.ts',
    'supabase/functions/_shared/rules/report.ts', 'supabase/functions/_shared/schema/validate.ts'];
  for (const f of files) {
    const src = readFileSync(`${ROOT}${f}`, 'utf8');
    assert.doesNotMatch(src, /\bfetch\s*\(|node:(net|http|https|dgram|child_process|fs)\b|process\.env|Deno\.|writeFile/, f);
  }
});
