// 부적합 리포트 report.ts 단위 테스트 (M3b-T22, C32) — LLM 0회
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gradeAssessment } from '../../functions/_shared/rules/grading.ts';
import { buildUnfitReport, mdTable, mdCell, REPORT_MAX } from '../../functions/_shared/rules/report.ts';
import { validate } from '../../functions/_shared/schema/validate.ts';
import { SCHEMAS } from '../../functions/_shared/prompts/index.gen.ts';
import { fixtureOutput } from './_m3b2_fixtures.mjs';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const evalCase = (n) => JSON.parse(readFileSync(`${ROOT}eval/cases/case-0${n}.json`, 'utf8'));

test('case-02(D): 리포트에 등급·근거·단위 표·Hard-stop 사유·대안·질문·다음 단계, payload(report_md 포함) 스키마 통과', () => {
  const p = gradeAssessment(fixtureOutput(evalCase(2).grading_fixture), '');
  assert.equal(p.grade, 'D');
  const md = buildUnfitReport(p, { task_name: '징계 절차 운영' });
  assert.match(md, /^# 부적합 리포트: 징계 절차 운영\n/);
  assert.ok(md.includes('D. 사람 수행 유지'));
  for (const h of ['## 1. 판정 결과', '## 2. 판정 근거', '## 3. 업무 단위별 판정', '## 4. Hard-stop 사유', '## 5. Agent 외 개선 대안', '## 8. 확인이 필요한 질문', '## 9. 다음 단계']) {
    assert.ok(md.includes(h), h);
  }
  assert.ok(md.includes('| 6 | 대표이사 결재 | 책임 있는 의사결정 |'));
  assert.ok(md.includes('**대상자·관련자 면담**'));
  assert.ok(md.includes('- 프로세스 정비'));
  assert.ok(md.includes('승인으로 확정되면'));
  assert.ok(!/승인 ②를 진행|승인 2|확정하려면/.test(md), '승인 전·후 모두 맞는 문구(F5)');
  assert.deepEqual(validate(SCHEMAS['assessment.payload'], { ...p, report_md: md }).errors, []);
});

test('HOLD 리포트: 보류 안내(입력 보완 후 재분석)', () => {
  const out = fixtureOutput(evalCase(1).grading_fixture);
  for (const s of out.scores) if (s.code !== 'C1') Object.assign(s, { score: 0, status: '미확인' });
  const p = gradeAssessment(out, '');
  assert.equal(p.grade, 'HOLD');
  const md = buildUnfitReport(p, { task_name: '주간 판매 집계' });
  assert.ok(md.includes('보류. 판정 보류'));
  assert.ok(md.includes('분석부터 다시 실행'));
});

test('표 칸 | 이스케이프·줄바꿈 공백, <script> 는 원문 그대로(정화는 FE), 빈 목록은 "없음"', () => {
  assert.equal(mdCell('a|b\nc'), 'a\\|b c');
  assert.equal(mdCell('x\\|y'), 'x\\\\\\|y');
  assert.equal(mdTable(['a'], []), '- 없음');
  const out = fixtureOutput(evalCase(2).grading_fixture);
  out.units[0].name = '접수|<script>alert(1)</script>';
  out.alternatives = [];
  const p = gradeAssessment(out, '');
  const md = buildUnfitReport(p, { task_name: '<b>업무</b>\n두줄' });
  assert.ok(md.includes('| 1 | 접수\\|<script>alert(1)</script> |'));
  assert.ok(md.startsWith('# 부적합 리포트: <b>업무</b> 두줄\n'));
  assert.match(md, /## 5\. Agent 외 개선 대안\n\n- 없음/);
});

test('길이 상한 20,000자: 넘으면 자르고 생략 안내', () => {
  const out = fixtureOutput(evalCase(2).grading_fixture);
  const p = gradeAssessment(out, '');
  p.grade_rationale = Array.from({ length: 200 }, () => '가'.repeat(290));
  const md = buildUnfitReport(p, {});
  assert.equal([...md].length, REPORT_MAX);
  assert.ok(md.endsWith('생략했습니다.'));
});
