// =============================================================================
// 부적합 리포트 Markdown (C32, PRD §6.2 — LLM 호출 없음, M3b-T22) — 순수 TS
//   판정 대표 등급이 D 또는 HOLD 일 때 score_suitability 가 assessment payload 의 report_md 로 넣는다.
//   (사람이 승인 ②에서 D/HOLD 로 바꾼 경우는 SQL approve_assessment 가 고정 문구 리포트를 넣는다 — T21)
//   표 칸의 '|' 는 '\|' 로, 줄바꿈은 공백으로 바꾼다. HTML 은 건드리지 않는다(정화는 FE renderMarkdown 한 곳).
//   길이 상한 20,000자(assessment.payload.json report_md maxLength).
// =============================================================================
import { RULES, type GradingRules } from './grading.ts';

type Obj = Record<string, unknown>;
export const REPORT_MAX = 20000;

const s = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v));
/** 줄 안 텍스트: 줄바꿈 -> 공백 */
export const inline = (v: unknown) => s(v).replace(/\r?\n|\r/g, ' ').trim();
/** 표 칸: '|' 이스케이프 + 줄바꿈 -> 공백 */
export const mdCell = (v: unknown) => inline(v).replace(/\\/g, '\\\\').replace(/\|/g, '\\|');

export function mdTable(head: string[], rows: unknown[][]): string {
  if (!rows.length) return '- 없음';
  return [
    `| ${head.map(mdCell).join(' | ')} |`,
    `|${head.map(() => '---').join('|')}|`,
    ...rows.map((r) => `| ${r.map(mdCell).join(' | ')} |`),
  ].join('\n');
}

export function mdList(items: unknown[], f: (x: unknown) => string = inline): string {
  const list = items.map(f).filter((x) => x !== '');
  return list.length ? list.map((x) => `- ${x}`).join('\n') : '- 없음';
}

export function clampMd(md: string, max: number, note: string): string {
  if ([...md].length <= max) return md;
  const tail = `\n\n> ${note}`;
  return [...md].slice(0, max - [...tail].length).join('') + tail;
}

/** D/HOLD 부적합 리포트. payload = assessment payload(grading.ts 결과) */
export function buildUnfitReport(payload: Obj, meta: { task_name?: string } = {}, rules: GradingRules = RULES): string {
  const grade = s(payload.grade);
  const label = rules.grade_labels[grade] ?? grade;
  const legacyKey = grade === 'HOLD' ? '보류' : grade;
  const meaning = rules.grades[legacyKey]?.meaning ?? '';
  const units = (Array.isArray(payload.units) ? payload.units : []) as Obj[];
  const hs = units.filter((u) => u.hard_stop === true);
  const arr = (k: string) => (Array.isArray(payload[k]) ? (payload[k] as unknown[]) : []);
  const title = inline(meta.task_name) || '업무';

  // M3b-2 재작업 1(F5): 리포트는 한 번 저장되고 승인해도 바뀌지 않으므로 승인 전·후 어느 때 읽어도 맞는 문구만 쓴다
  const next = grade === 'HOLD'
    ? [
      '- 핵심 정보가 부족해 판정을 보류했습니다. 아래 확인 질문에 답한 내용을 STEP 1 입력(추가 답변)에 반영하고 분석부터 다시 실행하세요.',
      '- 보류 판정이 승인으로 확정되면 이 작업은 종료(부적합)되고 PRD 단계는 열리지 않습니다.',
      '- 판정 승인 전이라면 등급·점수를 조정하고 사유(10자 이상)를 남길 수 있습니다. 승인 뒤에 다시 판단하려면 STEP 1 입력을 고쳐 분석·판정을 다시 실행하세요.',
    ]
    : [
      '- AI Agent 전환보다 프로세스·제도 개선을 먼저 검토하세요(아래 대안 참고).',
      '- D 판정이 승인으로 확정되면 이 작업은 종료(부적합)되고 PRD 단계는 열리지 않습니다.',
      '- 판정 승인 전이라면 등급·점수를 조정하고 사유(10자 이상)를 남길 수 있습니다. 승인 뒤에 다시 판단하려면 STEP 1 입력을 고쳐 분석·판정을 다시 실행하세요.',
    ];

  const md = [
    `# 부적합 리포트: ${title}`,
    '',
    `> 판정 ${label} · 신뢰도 ${inline(payload.confidence)} · 규칙 ${inline(payload.rules_version)}`,
    '> 이 리포트는 규칙 엔진이 판정 결과로 자동 작성했습니다(AI 추가 호출 없음). 사람의 검토가 필요합니다.',
    '',
    '## 1. 판정 결과',
    '',
    `- 등급: ${label}${meaning ? ` — ${meaning}` : ''}`,
    `- 업무 단위 ${units.length}개, Hard-stop 단위 ${hs.length}개`,
    '',
    '## 2. 판정 근거',
    '',
    mdList(arr('grade_rationale')),
    '',
    '## 3. 업무 단위별 판정',
    '',
    mdTable(['#', '업무 단위', '판단 유형', '평균', '단위 등급', '판정 제안', 'Hard-stop'],
      units.map((u) => [u.no, u.name, u.decision_type, u.avg, rules.grade_labels[s(u.unit_grade)] ?? u.unit_grade, u.verdict, u.hard_stop ? '예' : ''])),
    '',
    '## 4. Hard-stop 사유',
    '',
    hs.length ? mdList(hs.map((u) => `**${inline(u.name)}**: ${inline(u.hard_stop_reason)}`), (x) => s(x)) : '- 없음',
    '',
    '## 5. Agent 외 개선 대안',
    '',
    mdList(arr('alternatives')),
    '',
    '## 6. 도입 리스크',
    '',
    mdList(arr('risks')),
    '',
    '## 7. 전제 조건',
    '',
    mdList(arr('preconditions')),
    '',
    '## 8. 확인이 필요한 질문',
    '',
    mdList(arr('questions').map((q) => {
      const o = (q && typeof q === 'object' ? q : {}) as Obj;
      return `${inline(o.question)}${inline(o.reason) ? ` (이유: ${inline(o.reason)})` : ''}`;
    }), (x) => s(x)),
    '',
    '## 9. 다음 단계',
    '',
    ...next,
    '',
  ].join('\n');
  return clampMd(md, REPORT_MAX, '리포트가 길어 뒷부분을 생략했습니다.');
}
