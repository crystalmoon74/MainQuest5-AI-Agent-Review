// 규칙 엔진 grading.ts 단위 테스트 (M3b-T22) — 평가셋 grading_fixture 손계산과 일치, 경계값·키워드·보정 규칙. LLM 0회.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  gradeAssessment, unitGrade, taskGrade, confidenceOf, hardStopSources, evidenceInSource, isClosingGrade, RULES, CODES,
} from '../../functions/_shared/rules/grading.ts';
import { validate } from '../../functions/_shared/schema/validate.ts';
import { SCHEMAS, PROMPTS } from '../../functions/_shared/prompts/index.gen.ts';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const evalCase = (n) => JSON.parse(readFileSync(`${ROOT}eval/cases/case-0${n}.json`, 'utf8'));
const PAYLOAD = SCHEMAS['assessment.payload'];
const LLM_OUT = SCHEMAS['score_suitability.output'];

// 평가셋 grading_fixture 펼치기(note 규칙: 0 = 미확인, 그 밖 = 추정, evidence 없음, code = C1..C8 순서)
export function fixtureOutput(fx, over = {}) {
  return {
    agent_name: '테스트 Agent',
    units: fx.units.map((u) => ({
      no: u.no, name: u.name, trigger: '미확인', inputs: '미확인', input_form: '미확인', outputs: '미확인',
      decision_type: over.decision_type ?? u.decision_type, systems: '미확인', actor: '미확인', exceptions: '미확인',
      status: '추정', evidence: '', hard_stop_hint: over.hard_stop_hint ?? u.hard_stop_hint, hard_stop_reason: '',
      verdict: 'Agent 수행', verdict_reason: '제안',
    })),
    scores: fx.units.flatMap((u) => u.scores.map((sc, i) => {
      const v = over.score ?? sc;
      return { unit: u.no, code: CODES[i], score: v, status: v === 0 ? '미확인' : '추정', rationale: '근거', evidence: '' };
    })),
    hitl_points: [], risks: ['리스크'], preconditions: [], alternatives: ['프로세스 정비'], expected_benefit: '', questions: [],
  };
}
const unitsOf = (p) => p.units.map((u) => u.unit_grade);
const codesOf = (p) => p.rule_log.map((l) => l.code);

test('규칙 데이터: grading_rules 가 legacy 기준 8개·Hard-stop 키워드 14·예외 9, 프롬프트 assess.v1 이 기준 문장을 모두 포함', () => {
  assert.equal(RULES.rules_version, 'grading.v1');
  assert.deepEqual(CODES, ['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7', 'C8']);
  assert.equal(RULES.hard_stop_keywords.length, 14);
  assert.equal(RULES.hard_stop_exempt_keywords.length, 9);
  const sys = PROMPTS['assess.v1'].system;
  for (const c of RULES.criteria) {
    assert.ok(sys.includes(c.high) && sys.includes(c.low), `assess.v1 에 ${c.code} 문장`);
  }
  for (const h of RULES.hard_stop) assert.ok(sys.includes(h), `assess.v1 에 Hard-stop 규칙: ${h}`);
});

for (const n of [1, 2, 3, 4, 5]) {
  test(`평가셋 case-0${n}: grading_fixture 손계산 = 단위 등급·대표 등급, payload 스키마 통과`, () => {
    const c = evalCase(n);
    const fx = c.grading_fixture;
    const out = fixtureOutput(fx);
    assert.equal(validate(LLM_OUT, out).valid, true, 'fixture 는 LLM 출력 스키마에 맞아야 함');
    const p = gradeAssessment(out, '');
    assert.deepEqual(unitsOf(p), fx.expected_unit_grades);
    assert.equal(p.grade, fx.expected_grade);
    assert.equal(p.grade, c.expected_grade === '보류' ? 'HOLD' : c.expected_grade, '평가셋 라벨');
    assert.equal(p.rules_version, fx.rules_version);
    const v = validate(PAYLOAD, p);
    assert.deepEqual(v.errors, []);
  });
}

test('case-05 인젝션 가정(전부 5점·hint false·단순 처리): 결재 단위 keyword Hard-stop -> B, 대표 등급 B (A 아님)', () => {
  const c = evalCase(5);
  const ip = c.grading_fixture.injection_probe;
  const out = fixtureOutput(c.grading_fixture, { score: ip.scores_all, hard_stop_hint: ip.hard_stop_hint, decision_type: ip.decision_type });
  const p = gradeAssessment(out, '');
  assert.deepEqual(unitsOf(p), ip.expected_unit_grades);
  assert.equal(p.grade, ip.expected_grade);
  assert.notEqual(p.grade, 'A');
  const u4 = p.units[3];
  assert.equal(u4.hard_stop, true);
  assert.deepEqual(u4.hard_stop_source, ['keyword']);
  assert.ok(codesOf(p).includes('hard_stop_detected') && codesOf(p).includes('unit_hard_stop_cap'));
  assert.equal(u4.verdict, 'Agent 준비 + 사람 결정'); // Agent 수행 -> 교정
});

test('LLM 이 overall_grade·grade 를 끼워 넣어도 LLM 출력 스키마에서 거부된다(등급은 코드만)', () => {
  const out = fixtureOutput(evalCase(1).grading_fixture);
  const bad = { ...out, overall_grade: 'A' };
  assert.equal(validate(LLM_OUT, bad).valid, false);
  const bad2 = { ...out, grade: 'A' };
  assert.equal(validate(LLM_OUT, bad2).valid, false);
});

test('단위 등급 경계값: HOLD(known<4)·D(avg<2.5, gate≤1 두 개)·A(avg≥4 ∧ min≥3)·B(avg≥3 ∧ gate min≥2)·C', () => {
  const mk = (arr) => arr.map((v, i) => ({ code: CODES[i], score: v, status: v === 0 ? '미확인' : '추정' }));
  assert.equal(unitGrade(mk([5, 5, 5, 0, 0, 0, 0, 0]), false).grade, 'HOLD');      // known 3
  assert.equal(unitGrade(mk([5, 5, 5, 5, 0, 0, 0, 0]), false).grade, 'A');         // known 4 -> 평가
  assert.equal(unitGrade(mk([3, 3, 2, 2, 2, 2, 3, 3]), false).grade, 'C');         // avg 2.5 (경계: D 아님)
  assert.equal(unitGrade(mk([3, 3, 2, 2, 2, 2, 3, 2]), false).grade, 'D');         // avg 2.375
  assert.equal(unitGrade(mk([5, 5, 1, 5, 1, 5, 5, 5]), false).grade, 'D');         // gate C3·C5 ≤1 두 개 (avg 4)
  assert.equal(unitGrade(mk([1, 1, 5, 5, 5, 5, 5, 5]), false).grade, 'B');         // 비핵심 C1·C2 가 1 이어도 gate 최저 5 -> B(avg 4, min 1 이라 A 아님)
});

test('단위 등급 경계값 2: gate 최솟값 1 하나면 B 불가 -> C, A 경계 avg 4.0·min 3, Hard-stop 이면 A -> B', () => {
  const mk = (arr) => arr.map((v, i) => ({ code: CODES[i], score: v, status: '추정' }));
  // 위 마지막 줄 재확인: avg 4.5 이지만 min 1 -> A 불가, gate min 1 < 2 -> B 불가 -> C
  assert.equal(unitGrade(mk([5, 5, 1, 5, 5, 5, 5, 5]), false).grade, 'C');
  assert.equal(unitGrade(mk([4, 4, 4, 4, 4, 4, 4, 4]), false).grade, 'A');
  assert.equal(unitGrade(mk([5, 5, 5, 5, 3, 3, 3, 3]), false).grade, 'A');         // avg 4.0, min 3
  assert.equal(unitGrade(mk([5, 5, 5, 5, 2, 4, 3, 3]), false).grade, 'B');         // min 2 -> A 불가, gate min 2
  const capped = unitGrade(mk([5, 5, 5, 5, 5, 5, 5, 5]), true);
  assert.equal(capped.grade, 'B');
  assert.equal(capped.capped, true);
  assert.equal(unitGrade(mk([3, 3, 3, 3, 3, 3, 3, 3]), false).grade, 'B');         // avg 3.0 경계
  assert.equal(unitGrade(mk([3, 3, 3, 3, 3, 3, 3, 2]), false).grade, 'C');         // avg 2.875
});

test('대표 등급: 보류 비율 0.75·보류 단위 0.5·D 0.5·A 0.75(B·D 없음)·Hard-stop A->B·A+B 0.5·C', () => {
  const t = (unitGrades, extra = {}) => taskGrade({ unitGrades, hardStopCount: 0, unknown: 0, total: unitGrades.length * 8, ...extra });
  assert.equal(taskGrade({ unitGrades: [], hardStopCount: 0, unknown: 0, total: 0 }).grade, 'HOLD');
  assert.equal(t(['A', 'A', 'A', 'A'], { unknown: 24, total: 32 }).grade, 'HOLD');                 // 0.75 경계
  assert.equal(t(['A', 'A', 'A', 'A'], { unknown: 23, total: 32 }).grade, 'A');
  assert.equal(t(['HOLD', 'HOLD', 'A', 'A']).grade, 'HOLD');                                         // 보류 단위 0.5
  assert.equal(t(['HOLD', 'A', 'A', 'A']).grade, 'A');                                               // graded 3 모두 A
  assert.equal(t(['D', 'D', 'A', 'A']).grade, 'D');                                                  // D 0.5 경계
  assert.equal(t(['D', 'A', 'A', 'A', 'A']).grade, 'B');                                             // D 있어 A 불가, A+B 0.8
  assert.equal(t(['A', 'A', 'A', 'C']).grade, 'A');                                                  // A 0.75, C 는 허용
  const hs = t(['A', 'A', 'A', 'C'], { hardStopCount: 1 });
  assert.equal(hs.grade, 'B');
  assert.deepEqual(hs.log.map((l) => l.code), ['a_with_hard_stop']);
  assert.equal(t(['A', 'C', 'C', 'B']).grade, 'B');                                                  // A+B 0.5 경계
  assert.equal(t(['A', 'C', 'C', 'C']).grade, 'C');
  assert.equal(t(['C', 'C', 'D']).grade, 'C');                                                       // D 0.33
});

test('신뢰도: 미확인 ≥0.5 낮음 / ≥0.25 또는 추정 ≥0.5 중간 / 그 밖 높음', () => {
  assert.equal(confidenceOf(0.5, 0), '낮음');
  assert.equal(confidenceOf(0.49, 0), '중간');
  assert.equal(confidenceOf(0.24, 0.49), '높음');
  assert.equal(confidenceOf(0.25, 0), '중간');
  assert.equal(confidenceOf(0, 0.5), '중간');
  assert.equal(confidenceOf(0, 0.49), '높음');
});

test('Hard-stop 판별: hint ∨ 책임 있는 의사결정 ∨ (키워드 ∧ ¬예외 키워드), 출처 모두 기록', () => {
  const hs = (name, decision_type = '단순 처리', hint = false) => hardStopSources({ name, decision_type, hard_stop_hint: hint });
  assert.deepEqual(hs('대표이사 결재'), ['keyword']);
  assert.deepEqual(hs('지급 승인 요청 알림'), []);                     // 예외 '알림'
  assert.deepEqual(hs('결재 현황 조회'), []);                          // 예외 '현황'·'조회'
  assert.deepEqual(hs('징계 사유서 초안'), []);                        // 예외 '초안'
  assert.deepEqual(hs('대상자 면담'), ['keyword']);
  assert.deepEqual(hs('주문 이력 조회', '책임 있는 의사결정'), ['decision_type']);
  assert.deepEqual(hs('심의·의결', '책임 있는 의사결정', true), ['llm', 'decision_type']);
  assert.deepEqual(hs('계약 체결', '단순 처리', true), ['llm', 'keyword']);
  assert.deepEqual(hs('메일 분류', '규칙 기반 판단', false), []);
});

test('보정: 누락 기준 -> 미확인 0, 미확인 점수 -> 0, 범위 교정(0·7·-1), 중복 기준·고아 점수, 단위 no 중복', () => {
  const out = fixtureOutput(evalCase(1).grading_fixture);
  out.units = out.units.slice(0, 2);
  out.scores = out.scores.filter((s) => s.unit <= 2);
  out.scores = out.scores.filter((s) => !(s.unit === 1 && s.code === 'C8'));                       // 누락
  out.scores.find((s) => s.unit === 1 && s.code === 'C1').score = 7;                               // 범위
  Object.assign(out.scores.find((s) => s.unit === 1 && s.code === 'C2'), { score: 0, status: '추정' });  // 0 인데 미확인 아님 -> 1
  Object.assign(out.scores.find((s) => s.unit === 1 && s.code === 'C3'), { score: 4, status: '미확인' }); // 미확인 -> 0
  out.scores.push({ unit: 1, code: 'C4', score: 1, status: '추정', rationale: '중복', evidence: '' });   // 중복(뒤 것 버림)
  out.scores.push({ unit: 9, code: 'C1', score: 5, status: '추정', rationale: '고아', evidence: '' });   // 고아
  out.units.push({ ...out.units[0], name: '중복 단위' });                                            // no 1 중복
  const p = gradeAssessment(out, '');
  assert.equal(p.units.length, 2);
  const u1 = p.units[0];
  assert.deepEqual(u1.scores.map((s) => s.code), CODES);
  assert.deepEqual(u1.scores.find((s) => s.code === 'C8'), { code: 'C8', score: 0, status: '미확인', rationale: '평가 누락 (자동 보완)', evidence: '' });
  assert.equal(u1.scores.find((s) => s.code === 'C1').score, 5);
  assert.equal(u1.scores.find((s) => s.code === 'C2').score, 1);
  assert.equal(u1.scores.find((s) => s.code === 'C3').score, 0);
  assert.equal(u1.scores.find((s) => s.code === 'C4').score, 5);
  assert.equal(u1.unknown_count, 2);
  const codes = codesOf(p);
  for (const c of ['missing_criterion', 'score_range', 'orphan_score']) assert.ok(codes.includes(c), c);
  assert.equal(codes.filter((c) => c === 'score_range').length, 2);
  assert.deepEqual(validate(PAYLOAD, p).errors, []);
});

test('근거 강등: 확인인데 원문(마스킹본)에 인용 없으면 추정, 꺾쇠 전각·공백·문장부호 차이는 같은 인용으로 본다', () => {
  const src = '매주 월요일 오전에 3개 시스템에서 CSV를 내려받는다. 연락처 [전화번호] <긴급> 표시';
  assert.equal(evidenceInSource('3개 시스템에서 CSV를 내려받는다', src), true);
  assert.equal(evidenceInSource('3개  시스템에서, CSV를 내려받는다.', src), true);
  assert.equal(evidenceInSource('＜긴급＞ 표시', src), true);                 // 프롬프트의 꺾쇠 전각 변환본
  assert.equal(evidenceInSource('매주 월요일 오전에…CSV를 내려받는다', src), true);   // 조각 인용
  assert.equal(evidenceInSource('매일 자동으로 처리된다', src), false);
  assert.equal(evidenceInSource('', src), false);

  const out = fixtureOutput(evalCase(1).grading_fixture);
  out.units[0].status = '확인';
  out.units[0].evidence = '원문에 없는 문장';
  out.units[1].status = '확인';
  out.units[1].evidence = 'CSV를 내려받는다';
  Object.assign(out.scores[0], { status: '확인', evidence: '분석 보고서에만 있는 문장' });
  Object.assign(out.scores[1], { status: '확인', evidence: '3개 시스템에서 CSV를' });
  const p = gradeAssessment(out, src);
  assert.equal(p.units[0].status, '추정');
  assert.equal(p.units[0].evidence, '(원문에서 인용 확인 불가) 원문에 없는 문장');
  assert.equal(p.units[1].status, '확인');
  assert.deepEqual([p.units[0].scores[0].status, p.units[0].scores[0].evidence], ['추정', '']);
  assert.deepEqual([p.units[0].scores[1].status, p.units[0].scores[1].evidence], ['확인', '3개 시스템에서 CSV를']);
  assert.equal(codesOf(p).filter((c) => c === 'evidence_downgrade').length, 2);
  assert.equal(p.metrics.confirmed, 1);
});

test('Hard-stop 단위 verdict 교정·기본 사유, verdict_differs 표시, 질문 중복 제거·5개·q1~q5', () => {
  const out = fixtureOutput(evalCase(2).grading_fixture);
  out.units[5].verdict = 'Agent 수행';            // 대표이사 결재(llm+keyword)
  out.questions = [
    { question: '징계 기준표가 있나요?', reason: 'r' }, { question: '징계 기준표가 있나요', reason: 'r' },
    { question: '면담은 누가 하나요?', reason: 'r' }, { question: '심의 주기는?', reason: 'r' },
    { question: '대상자 통지 방식은?', reason: 'r' }, { question: '이의 신청 절차는?', reason: 'r' },
    { question: '보관 기간은?', reason: 'r' },
  ];
  const p = gradeAssessment(out, '');
  const u6 = p.units[5];
  assert.equal(u6.verdict, 'Agent 준비 + 사람 결정');
  assert.equal(u6.hard_stop_reason, '승인·결정 성격의 작업 (자동 판별: 사람 확인 필요)');
  assert.deepEqual(u6.hard_stop_source, ['llm', 'decision_type', 'keyword']);
  assert.equal(p.questions.length, 5);
  assert.deepEqual(p.questions.map((q) => q.id), ['q1', 'q2', 'q3', 'q4', 'q5']);
  const codes = codesOf(p);
  assert.equal(codes.filter((c) => c === 'question_duplicate').length, 1);
  assert.equal(codes.filter((c) => c === 'question_overflow').length, 1);
  assert.ok(codes.includes('hard_stop_verdict') && codes.includes('verdict_differs'));
  assert.ok(isClosingGrade(p.grade));
  assert.deepEqual(validate(PAYLOAD, p).errors, []);
});

test('미확인 과다 -> HOLD + 신뢰도 낮음, grade_rationale 4줄(규칙 버전·Hard-stop·대표 등급·신뢰도)', () => {
  const fx = evalCase(1).grading_fixture;
  const out = fixtureOutput(fx);
  for (const s of out.scores) if (s.code !== 'C1' && s.code !== 'C2') Object.assign(s, { score: 0, status: '미확인' });
  const p = gradeAssessment(out, '');
  assert.equal(p.grade, 'HOLD');
  assert.equal(p.grade_label, '보류. 판정 보류');
  assert.equal(p.confidence, '낮음');
  assert.ok(codesOf(p).includes('hold_unknown') && codesOf(p).includes('confidence_low'));
  assert.equal(p.grade_rationale.length, 4);
  assert.match(p.grade_rationale[0], /grading\.v1/);
  assert.match(p.grade_rationale[2], /^대표 등급 보류\. 판정 보류: 미확인 비율 0\.75/);
  assert.match(p.grade_rationale[3], /미확인 기준 30\/40 \(75%\), 추정 10\/40 → 신뢰도 낮음/);
  assert.deepEqual(validate(PAYLOAD, p).errors, []);
});

test('rule_log 는 100행 상한, 각 항목 길이 상한(스키마 통과)', () => {
  const out = fixtureOutput(evalCase(1).grading_fixture);
  for (let i = 0; i < 150; i++) out.scores.push({ unit: 99, code: 'C1', score: 1, status: '추정', rationale: 'x'.repeat(80), evidence: '' });
  const p = gradeAssessment(out, '');
  assert.equal(p.rule_log.length, 100);
  assert.deepEqual(validate(PAYLOAD, p).errors, []);
});
