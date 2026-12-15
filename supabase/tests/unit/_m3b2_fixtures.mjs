// M3b-2 단위 테스트 공용 fixture (테스트 파일이 아님: *.test.mjs 가 아니라 node --test 가 직접 돌리지 않는다)
// 모의 LLM 출력(판정·PRD)과 승인된 분석·판정 payload. 가짜 값만 쓴다.
import { CODES } from '../../functions/_shared/rules/grading.ts';

const I = (text, source = 'AI 제안') => ({ text, source });

/** generate_prd.output.json 을 모두 채운 PRD (등급 B, case-03 대금 지급 흐름) */
export function fullPrd(over = {}) {
  return {
    title: '협력사 대금 지급 검토 Agent PRD',
    agent_name: '대금 지급 검토 Agent',
    one_liner: '지급 요청 서류를 대조하고 승인자가 결정하도록 준비한다',
    overview: {
      purpose: '지급 요청 서류 검토 시간을 줄이고 오지급을 막는다',
      background: '담당자가 메일 첨부 서류를 수작업으로 대조한다',
      expected_effects: [I('검토 시간 단축(목표안)'), I('서류 누락 조기 발견', '입력 근거')],
    },
    scope: { in_scope: [I('서류 대조')], out_of_scope: [I('지급 승인 결정은 하지 않는다')] },
    stakeholders: [{ role: '구매 담당자', responsibility: '요청 접수', source: '입력 근거' }],
    role_split: [
      { task: '서류 금액 대조', owner: 'Agent 수행', agent_does: '대조', human_does: '-' },
      { task: 'ERP 지급 승인(전결)', owner: 'Agent 수행', agent_does: '자료 준비', human_does: '-' },
    ],
    approval_gates: [{ gate: '지급 승인', approver: '파트장', timing: '지급 전', target: '지급 요청' }],
    to_be_flow: [
      { order: 1, step: '지급 요청 메일 접수', actor: 'Agent', human_check: false },
      { order: 2, step: '승인자 검토·승인', actor: '사람', human_check: true },
    ],
    functional_requirements: [1, 2, 3, 4, 5].map((i) => ({
      id: `FR-0${i}`, title: `요구사항 ${i}`, description: `설명 ${i}`, acceptance_criteria: [`기준 ${i}`], priority: 'Must', source: 'AI 제안',
    })),
    tools: [{ name: 'ERP 조회', purpose: '발주서 조회', access: '읽기', source: 'AI 제안' }],
    data: [{ name: '세금계산서', direction: '입력', format: 'PDF', sensitive: '아니오', retention: 'TBD' }],
    architecture: {
      structure: '단일 Agent + 사람 승인', pattern: 'generate_verify', pattern_rationale: '대조 결과를 규칙으로 검증한 뒤 승인한다',
      agents: [{ name: '대조 Agent', role: '서류 대조', skills: ['ERP 조회', '메일 읽기'] }],
      data_flow: '메일 → 대조 Agent → 대조표 → 승인자 → ERP', model: 'Gemini Flash 계열(권장안)', framework: 'Google ADK(권장안)',
      memory_state: '요청 건별 상태', rationale: '권장안이며 확정 아님',
    },
    guardrails: [I('승인 없이 지급 실행 금지')],
    exceptions: [{ case: '서류 누락', handling: '보완 요청', escalate_to: '구매 담당자' }],
    nfr: [I('처리 결과 감사 로그 보관')],
    evaluation: { kpis: [I('대조 정확도(목표안)')], test_scenarios: [I('금액 불일치 건 검출')] },
    rollout: [{ phase: '그림자 운영', description: '사람과 병행', exit_criteria: '일치율 확인' }],
    risks: [I('스캔 서류 인식 오류')],
    tbd: [{ item: '전결 한도', question: '전결 한도 표가 최신인가요?' }],
    ...over,
  };
}

/** 승인된 analysis payload(필요 키만, 저장 형식과 같은 모양) */
export function approvedAnalysis() {
  const c = (content, tag = '추정') => ({ content, tag, evidence: '', source_doc: '' });
  return {
    summary: '대금 지급 요청 서류를 수작업으로 검토', task_purpose: c('오지급 방지'),
    as_is: [{ order: 1, step: '메일 접수', tag: '추정', evidence: '', source_doc: '' }],
    problems: [c('검토 시간 과다')], goals: [c('대조 자동화')], expected_effects: [],
    reference_findings: [{ type: '규정 근거', doc: 'SOP.txt', content: '전결 기준: 건당 1,000만 원 이하는 파트장 전결', evidence: '건당 1,000만 원 이하는 구매 담당 파트장 전결' }],
    confirmed_categories: ['업무 처리 빈도'], questions: [], unconfirmed: [], analysis_basis: '입력',
    tags: { confirmed: 0, estimated: 5, unconfirmed: 0 },
  };
}

/** 평가셋 grading_fixture -> score_suitability LLM 출력 */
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
    hitl_points: [{ task: '승인', approver: 'TBD', reason: '책임' }], risks: ['리스크'], preconditions: ['전제'],
    alternatives: ['프로세스 정비'], expected_benefit: '', questions: [{ question: '예외는 얼마나 자주 있나요?', reason: '판정' }],
  };
}
