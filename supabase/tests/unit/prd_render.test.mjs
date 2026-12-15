// PRD 섹션 검사·가드레일·Markdown prd_render.ts 단위 테스트 (M3b-T22, PRD-01·02·03) — LLM 0회
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  missingSections, fillKeysFor, mergeFill, applyPrdGuardrails, renderPrdMarkdown, PRD_SECTIONS, missingSectionTitles,
} from '../../functions/_shared/rules/prd_render.ts';
import { validate } from '../../functions/_shared/schema/validate.ts';
import { SCHEMAS } from '../../functions/_shared/prompts/index.gen.ts';
import { fullPrd } from './_m3b2_fixtures.mjs';

const OUT = SCHEMAS['generate_prd.output'];
const meta = (over = {}) => ({
  grade: 'B', grade_label: 'B. 사람 검토형 Agent', prd_type: '사람 검토형 Agent PRD', task_name: '협력사 대금 지급',
  assessment: { confidence: '중간', grade_rationale: ['업무 단위 4개'], units: [{ no: 1, name: 'ERP 지급 승인(전결)', decision_type: '책임 있는 의사결정', unit_grade: 'D', verdict: '사람 수행', hard_stop: true }] },
  missing: [], ...over,
});

test('prd_sections: 15섹션 no 1~15 순서, legacy 제목, 9절 harness 검사(패턴·근거·에이전트·데이터 전달), 패턴 6종', () => {
  assert.deepEqual(PRD_SECTIONS.sections.map((s) => s.no), Array.from({ length: 15 }, (_, i) => i + 1));
  const s9 = PRD_SECTIONS.sections[8];
  assert.equal(s9.title, '권장 Agent 구성');
  assert.deepEqual(s9.checks.map((c) => c.path), ['architecture.structure', 'architecture.pattern', 'architecture.pattern_rationale', 'architecture.agents', 'architecture.data_flow']);
  assert.deepEqual(PRD_SECTIONS.patterns.map((p) => p.key), ['pipeline', 'fan_out_fan_in', 'expert_pool', 'generate_verify', 'supervisor', 'hierarchical_delegation']);
});

test('완전한 PRD: 스키마 통과, 누락 0, 15섹션 present', () => {
  const p = fullPrd();
  assert.deepEqual(validate(OUT, p).errors, []);
  const r = missingSections(p, 'B');
  assert.deepEqual(r.missing, []);
  assert.equal(r.sections.length, 15);
  assert.ok(r.sections.every((s) => s.present));
});

test('누락 검출: 섹션 키 없음·빈 배열·하한 미달·빈 문자열, B 만 승인 게이트 필수, fill_keys 합집합(섹션 순서)', () => {
  const p = fullPrd();
  delete p.tools;                                   // 7
  p.functional_requirements = p.functional_requirements.slice(0, 2); // 6 (min 3)
  p.architecture.pattern_rationale = '  ';          // 9
  p.approval_gates = [];                            // 4 (B 일 때만)
  p.tbd = [];                                       // 15: tbd 는 검사 대상 아님
  const r = missingSections(p, 'B');
  assert.deepEqual(r.missing, [
    { no: 4, key: 'role_split', path: 'approval_gates' },
    { no: 6, key: 'functional_requirements', path: 'functional_requirements' },
    { no: 7, key: 'tools', path: 'tools' },
    { no: 9, key: 'architecture', path: 'architecture.pattern_rationale' },
  ]);
  assert.deepEqual(r.sections.filter((s) => !s.present).map((s) => s.no), [4, 6, 7, 9]);
  assert.deepEqual(fillKeysFor(r.missing), ['role_split', 'approval_gates', 'functional_requirements', 'tools', 'architecture']);
  assert.deepEqual(missingSectionTitles(r.missing), ['4. 역할 분담', '6. 기능 요구사항', '7. 도구·연동', '9. 권장 Agent 구성']);
  assert.deepEqual(missingSections(p, 'A').missing.map((m) => m.no), [6, 7, 9]);   // A 는 게이트 없어도 됨
  assert.equal(missingSections({}, 'A').missing.length > 15, true);                // 빈 객체 = 전부 누락
});

test('보완 병합: 요청 키만, 빈 값은 덮어쓰지 않음', () => {
  const p = fullPrd();
  delete p.tools;
  const merged = mergeFill(p, { tools: [{ name: 'X', purpose: 'y', access: '읽기', source: 'TBD' }], title: '바꾸면 안 됨', nfr: [] }, ['tools', 'nfr']);
  assert.deepEqual(merged, ['tools']);
  assert.equal(p.title, '협력사 대금 지급 검토 Agent PRD');
  assert.equal(p.nfr.length, 1);
});

test('가드레일: 문서 없음 참고 문서 -> AI 제안, 원문 없는 수치 -> AI 제안, Hard-stop 역할, B 게이트 추가, C 범위 제한, TBD 채우기 없음', () => {
  const p = fullPrd({ approval_gates: [], guardrails: [], nfr: [] });
  p.stakeholders[0].source = '참고 문서';
  p.overview.expected_effects = [{ text: '처리 시간 30분 단축', source: '입력 근거' }, { text: '오류 50% 감소', source: '입력 근거' }];
  p.functional_requirements[0] = { ...p.functional_requirements[0], description: '하루 200건 처리', source: '입력 근거' };
  const log = applyPrdGuardrails(p, { grade: 'B', hardStopNames: ['ERP 지급 승인(전결)'], hasDocs: false, sourceText: '매일 30분이 걸린다' });
  const codes = log.map((l) => l.code);
  assert.deepEqual(codes, ['doc_source_without_docs', 'unsupported_number', 'unsupported_number', 'hard_stop_role', 'b_gate_added']);
  assert.equal(p.stakeholders[0].source, 'AI 제안');
  assert.equal(p.overview.expected_effects[0].source, '입력 근거');   // 30분은 원문에 있음
  assert.equal(p.overview.expected_effects[1].source, 'AI 제안');
  assert.equal(p.functional_requirements[0].source, 'AI 제안');
  assert.equal(p.role_split[1].owner, 'Agent 준비 + 사람 결정');
  assert.equal(p.role_split[1].human_does, '최종 검토·승인');
  assert.equal(p.role_split[0].owner, 'Agent 수행');                  // 일반 단위는 그대로
  assert.deepEqual(p.approval_gates, [{ gate: 'ERP 지급 승인(전결) 승인', approver: 'TBD', timing: 'ERP 지급 승인(전결) 전', target: 'ERP 지급 승인(전결)' }]);
  assert.deepEqual(p.guardrails, []);                                 // legacy TBD 추가는 이식하지 않음(PRD-03)
  assert.deepEqual(p.nfr, []);
  assert.deepEqual(validate(OUT, p).errors.filter((e) => !/minItems/.test(e.message)), []);
  const r = missingSections(p, 'B');
  assert.deepEqual(r.missing.map((m) => m.key), ['guardrails', 'nfr']);

  const c = fullPrd({ scope: { in_scope: [{ text: '초안 작성', source: 'AI 제안' }], out_of_scope: [{ text: 'ERP 직접 수정', source: 'AI 제안' }] } });
  const clog = applyPrdGuardrails(c, { grade: 'C', hardStopNames: [], hasDocs: true, sourceText: '' });
  assert.deepEqual(clog.map((l) => l.code), ['hard_stop_role', 'c_scope_added']);   // 판정서 단위가 없어도 역할 이름 키워드('승인')로 교정
  assert.equal(c.scope.out_of_scope[0].text, 'AI는 결정·실행하지 않고 사람의 작업을 보조한다');
  const noScope = fullPrd();
  delete noScope.scope;
  assert.deepEqual(applyPrdGuardrails(noScope, { grade: 'C', hardStopNames: [], hasDocs: true, sourceText: '' }).map((l) => l.code), ['hard_stop_role']);
  assert.equal(noScope.scope, undefined);                             // 범위가 없으면 만들지 않음(누락으로 남김)
});

test('Markdown: 15섹션 제목·9절 harness 필드·부록, 표 | 이스케이프, <script> 원문 유지, 누락 표시', () => {
  const p = fullPrd();
  p.tools[0].purpose = '조회|대조';
  p.one_liner = '<script>alert(1)</script>';
  const md = renderPrdMarkdown(p, meta());
  for (const s of PRD_SECTIONS.sections) assert.ok(md.includes(`## ${s.no}. ${s.title}`), s.title);
  assert.ok(md.includes('- 오케스트레이션 패턴: 생성-검증 (`generate_verify`)'));
  assert.ok(md.includes('- 패턴 선택 근거: 대조 결과를 규칙으로 검증한 뒤 승인한다'));
  assert.ok(md.includes('| 대조 Agent | 서류 대조 | ERP 조회, 메일 읽기 |'));
  assert.ok(md.includes('- 데이터 전달: 메일 → 대조 Agent'));
  assert.ok(md.includes('| ERP 조회 | 조회\\|대조 | 읽기 | AI 제안 |'));
  assert.ok(md.includes('<script>alert(1)</script>'));
  assert.ok(md.includes('## 부록. AI Agent 적합성 판정 요약'));
  assert.ok(md.includes('| 1 | ERP 지급 승인(전결) | 책임 있는 의사결정 | D | 사람 수행 | 예 |'));
  assert.ok(!md.includes('[누락]'));
  assert.ok(md.includes('### FR-01 요구사항 1 (Must) [AI 제안]'));
  assert.ok(md.includes('2. **사람** — 승인자 검토·승인 (사람 확인)'));

  const q = fullPrd();
  delete q.tools;
  delete q.architecture;
  const r = missingSections(q, 'B');
  const md2 = renderPrdMarkdown(q, meta({ missing: r.missing }));
  assert.ok(md2.includes('> 필수 섹션 누락 2개(자동 보완 1회 뒤에도 남음): 7. 도구·연동, 9. 권장 Agent 구성'));
  assert.ok(md2.includes('## 7. 도구·연동\n\n> [누락] 필수 항목이 비어 있습니다: tools'));
  assert.ok(md2.includes('## 9. 권장 Agent 구성\n\n> [누락]'));
  assert.ok(md2.includes('- 오케스트레이션 패턴: (없음)'));
  assert.ok(!md2.includes('TBD 정의 필요'));
});

test('빈 PRD 도 예외 없이 렌더링(모든 섹션 누락 표시), 40,000자 상한', () => {
  const r = missingSections({}, 'A');
  const md = renderPrdMarkdown({}, meta({ missing: r.missing, grade: 'A' }));
  assert.equal((md.match(/> \[누락\]/g) ?? []).length, 15);
  const big = fullPrd({ risks: Array.from({ length: 10 }, () => ({ text: '가'.repeat(300), source: 'TBD' })) });
  big.functional_requirements = Array.from({ length: 12 }, (_, i) => ({ id: `FR-${String(i + 1).padStart(2, '0')}`, title: '가'.repeat(100), description: '나'.repeat(500), acceptance_criteria: ['다'.repeat(200)], priority: 'Must', source: 'TBD' }));
  const md2 = renderPrdMarkdown(big, meta());
  assert.ok([...md2].length <= 40000);
});
