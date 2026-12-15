// =============================================================================
// PRD 섹션 검사·가드레일·Markdown 렌더링 (PRD-01·02·03, M3b-T22) — 순수 TS, LLM 호출 없음
//
//   missingSections(prd, grade)    prd_sections.json checks 로 15섹션 present·누락 경로 계산(PRD-03)
//   fillKeysFor(missing)           누락 섹션의 fill_keys 합집합(보완 요청 1회에 쓸 최상위 키)
//   applyPrdGuardrails(prd, ctx)   legacy agent.js applyPrdGuardrails 이식: 문서 없을 때 '참고 문서' -> 'AI 제안',
//                                  원문에 없는 수치 -> 'AI 제안', Hard-stop 단위 역할 'Agent 수행' 금지, B 승인 게이트,
//                                  C 범위 제한. legacy 의 "필수 섹션 비어 있음 -> TBD 추가"는 이식하지 않는다
//                                  (빈 필수 섹션은 validation.missing 으로 남긴다 — PRD-03, T22 지시)
//   renderPrdMarkdown(prd, meta)   legacy agent_report.js prdMarkdown 이식 + 9절 harness 필드(패턴·에이전트·스킬·데이터 전달)
//                                  + 부록 판정 요약. 빠진 섹션은 제목을 두고 '[누락]' 표시. HTML 은 건드리지 않음(FE 정화)
// =============================================================================
import { SCHEMAS } from '../prompts/index.gen.ts';
import { RULES, normText, type GradingRules } from './grading.ts';
import { clampMd, inline, mdCell, mdTable, type RuleLogEntry } from './report.ts';

type Obj = Record<string, unknown>;

export interface SectionCheck { path: string; kind: 'text' | 'array' | 'enum'; min?: number; when_grade?: string[] }
export interface SectionDef { no: number; key: string; title: string; desc: string; checks: SectionCheck[]; fill_keys: string[] }
export interface PatternDef { key: string; name: string; desc: string; fits: string }
export interface PrdSectionsData { version: string; sections: SectionDef[]; patterns: PatternDef[] }

export const PRD_SECTIONS = SCHEMAS['prd_sections'] as unknown as PrdSectionsData;
export const PRD_MD_MAX = 40000;
const PRD_RULE_TYPES = ((SCHEMAS['prd.payload'] as Obj)['x-rule-log-types'] ?? {}) as Record<string, string>;

export interface MissingItem { no: number; key: string; path: string }
export interface SectionState { no: number; key: string; title: string; present: boolean }

const s = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v));
const arr = (v: unknown) => (Array.isArray(v) ? (v as unknown[]) : []);
const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});

export function getPath(o: unknown, path: string): unknown {
  let cur: unknown = o;
  for (const k of path.split('.')) {
    if (!cur || typeof cur !== 'object' || Array.isArray(cur)) return undefined;
    cur = (cur as Obj)[k];
  }
  return cur;
}

export function checkPasses(prd: Obj, c: SectionCheck, grade: string): boolean {
  if (Array.isArray(c.when_grade) && !c.when_grade.includes(grade)) return true;
  const v = getPath(prd, c.path);
  if (c.kind === 'array') return Array.isArray(v) && v.length >= (c.min ?? 1);
  return typeof v === 'string' && v.trim().length >= 1;
}

export function missingSections(prd: Obj, grade: string, data: PrdSectionsData = PRD_SECTIONS): { missing: MissingItem[]; sections: SectionState[] } {
  const missing: MissingItem[] = [];
  const sections: SectionState[] = [];
  for (const sec of data.sections) {
    let present = true;
    for (const c of sec.checks) {
      if (!checkPasses(prd, c, grade)) {
        present = false;
        missing.push({ no: sec.no, key: sec.key, path: c.path.slice(0, 60) });
      }
    }
    sections.push({ no: sec.no, key: sec.key, title: sec.title, present });
  }
  return { missing, sections };
}

/** 누락 섹션의 fill_keys 합집합(섹션 순서) */
export function fillKeysFor(missing: MissingItem[], data: PrdSectionsData = PRD_SECTIONS): string[] {
  const keys: string[] = [];
  const secs = new Set(missing.map((m) => m.key));
  for (const sec of data.sections) {
    if (!secs.has(sec.key)) continue;
    for (const k of sec.fill_keys) if (!keys.includes(k)) keys.push(k);
  }
  return keys;
}

export function missingSectionTitles(missing: MissingItem[], data: PrdSectionsData = PRD_SECTIONS): string[] {
  const secs = new Set(missing.map((m) => m.key));
  return data.sections.filter((x) => secs.has(x.key)).map((x) => `${x.no}. ${x.title}`);
}

/** 보완 응답 병합: 요청한 최상위 키만, 새 값이 비어 있지 않을 때만 덮어쓴다. 덮어쓴 키 목록을 돌려준다 */
export function mergeFill(prd: Obj, fill: Obj, keys: string[]): string[] {
  const merged: string[] = [];
  for (const k of keys) {
    if (!Object.prototype.hasOwnProperty.call(fill, k)) continue;
    const v = fill[k];
    if (v === null || v === undefined) continue;
    if (Array.isArray(v) && v.length === 0) continue;
    if (typeof v === 'string' && v.trim() === '') continue;
    if (typeof v === 'object' && !Array.isArray(v) && Object.keys(v as Obj).length === 0) continue;
    prd[k] = v;
    merged.push(k);
  }
  return merged;
}

// -----------------------------------------------------------------------------
// 가드레일 (legacy applyPrdGuardrails 이식, TBD 채우기 제외)
// -----------------------------------------------------------------------------
const NUM_RE = /\d[\d,.]*\s*(?:%|건|명|분|시간|일|주|개월|원|만\s?원|억|회|개|초|배|점)/g;
const reEsc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export interface PrdGuardContext {
  grade: string;
  /** 판정서에서 hard_stop 인 단위 이름 */
  hardStopNames: string[];
  /** 분석에 쓰인 살아 있는 참고문서가 있는지 */
  hasDocs: boolean;
  /** 수치 확인용 원문(마스킹된 요청·답변 + 분석의 문서 근거 문장) */
  sourceText: string;
}

export function prdRuleLog(): { list: RuleLogEntry[]; add(code: string, where: string, content: string): void } {
  const list: RuleLogEntry[] = [];
  const cut = (x: string, n: number) => ([...x].length > n ? [...x].slice(0, n - 1).join('') + '…' : x);
  return {
    list,
    add(code, where, content) {
      if (list.length >= 100) return;
      list.push({ code, type: cut(PRD_RULE_TYPES[code] ?? code, 80), where: cut(inline(where), 120), content: cut(inline(content), 300) });
    },
  };
}

export function applyPrdGuardrails(prd: Obj, ctx: PrdGuardContext, log = prdRuleLog(), rules: GradingRules = RULES): RuleLogEntry[] {
  const ov = obj(prd.overview);
  const sc = obj(prd.scope);
  const ev = obj(prd.evaluation);

  // 1. 참고문서 없이 '참고 문서' 출처
  if (!ctx.hasDocs) {
    const sourced = [...arr(ov.expected_effects), ...arr(sc.in_scope), ...arr(sc.out_of_scope), ...arr(prd.guardrails),
      ...arr(prd.nfr), ...arr(ev.kpis), ...arr(ev.test_scenarios), ...arr(prd.risks),
      ...arr(prd.stakeholders), ...arr(prd.functional_requirements), ...arr(prd.tools)].map(obj);
    const fixed = sourced.filter((x) => x.source === '참고 문서');
    for (const x of fixed) x.source = 'AI 제안';
    if (fixed.length) {
      log.add('doc_source_without_docs', `${fixed.length}개 항목`,
        fixed.slice(0, 6).map((x) => s(x.text || x.role || x.id || x.name)).join(', '));
    }
  }

  // 2. 원문에 없는 수치
  const src = ctx.sourceText.replace(/\s/g, '');
  const unsupported = (text: unknown) => (s(text).match(NUM_RE) ?? []).filter((m) => !src.includes(m.replace(/\s/g, '')));
  const items: [string, Obj][] = [
    ...arr(ov.expected_effects).map((x) => ['기대 효과', obj(x)] as [string, Obj]),
    ...arr(sc.in_scope).map((x) => ['범위(In)', obj(x)] as [string, Obj]),
    ...arr(sc.out_of_scope).map((x) => ['범위(Out)', obj(x)] as [string, Obj]),
    ...arr(prd.guardrails).map((x) => ['가드레일', obj(x)] as [string, Obj]),
    ...arr(prd.nfr).map((x) => ['비기능', obj(x)] as [string, Obj]),
    ...arr(ev.kpis).map((x) => ['KPI', obj(x)] as [string, Obj]),
    ...arr(ev.test_scenarios).map((x) => ['테스트', obj(x)] as [string, Obj]),
    ...arr(prd.risks).map((x) => ['리스크', obj(x)] as [string, Obj]),
  ];
  for (const [where, it] of items) {
    const bad = ['입력 근거', '참고 문서'].includes(s(it.source)) ? unsupported(it.text) : [];
    if (bad.length) {
      log.add('unsupported_number', where, `${s(it.text)} (${bad.join(', ')})`);
      it.source = 'AI 제안';
    }
  }
  for (const frv of arr(prd.functional_requirements)) {
    const fr = obj(frv);
    const bad = ['입력 근거', '참고 문서'].includes(s(fr.source)) ? unsupported(fr.description) : [];
    if (bad.length) {
      log.add('unsupported_number', s(fr.id) || '기능 요구사항', `${s(fr.title)} (${bad.join(', ')})`);
      fr.source = 'AI 제안';
    }
  }

  // 3. Hard-stop 단위 역할
  const kw = new RegExp(rules.hard_stop_keywords.map(reEsc).join('|'));
  const exempt = new RegExp(rules.hard_stop_exempt_keywords.map(reEsc).join('|'));
  const hsNorm = ctx.hardStopNames.map(normText).filter(Boolean);
  for (const rv of arr(prd.role_split)) {
    const row = obj(rv);
    const task = s(row.task);
    const tn = normText(task);
    const hit = (tn !== '' && hsNorm.some((n) => tn.includes(n) || n.includes(tn))) || (kw.test(task) && !exempt.test(task));
    if (hit && row.owner === 'Agent 수행') {
      log.add('hard_stop_role', '역할 분담', task);
      row.owner = 'Agent 준비 + 사람 결정';
      if (!s(row.human_does).trim() || row.human_does === '-') row.human_does = '최종 검토·승인';
    }
  }

  // 4. B 승인 게이트
  if (ctx.grade === 'B' && arr(prd.approval_gates).length === 0) {
    const names = ctx.hardStopNames.length ? ctx.hardStopNames : ['Agent 처리 결과 확정'];
    prd.approval_gates = names.slice(0, 8).map((n) => ({ gate: `${n} 승인`.slice(0, 100), approver: 'TBD', timing: `${n} 전`.slice(0, 100), target: n.slice(0, 200) }));
    log.add('b_gate_added', '승인 게이트', ctx.hardStopNames.join(', ') || '-');
  }

  // 5. C 범위 제한 (범위 섹션이 있을 때만 — 없으면 누락으로 남긴다)
  if (ctx.grade === 'C' && Array.isArray(sc.out_of_scope) && !arr(sc.out_of_scope).some((x) => /결정|실행하지/.test(s(obj(x).text)))) {
    (sc.out_of_scope as unknown[]).unshift({ text: 'AI는 결정·실행하지 않고 사람의 작업을 보조한다', source: 'AI 제안' });
    log.add('c_scope_added', '범위(Out)', 'AI는 결정·실행하지 않음');
  }
  return log.list;
}

// -----------------------------------------------------------------------------
// Markdown
// -----------------------------------------------------------------------------
export interface PrdRenderMeta {
  grade: string;
  grade_label: string;
  prd_type: string;
  task_name: string;
  /** 승인된 판정서(부록용): confidence, grade_rationale, units */
  assessment: Obj;
  missing: MissingItem[];
}

const items = (v: unknown) => {
  const list = arr(v).map(obj);
  return list.length ? list.map((x) => `- [${inline(x.source) || 'TBD'}] ${inline(x.text)}`).join('\n') : '- 없음';
};

export function patternName(key: unknown, data: PrdSectionsData = PRD_SECTIONS): string {
  const p = data.patterns.find((x) => x.key === key);
  return p ? `${p.name} (${p.key})` : s(key);
}

export function renderPrdMarkdown(prd: Obj, meta: PrdRenderMeta, data: PrdSectionsData = PRD_SECTIONS): string {
  const SEC = Object.fromEntries(data.sections.map((x) => [x.key, x])) as Record<string, SectionDef>;
  const missBy = new Map<string, string[]>();
  for (const m of meta.missing) missBy.set(m.key, [...(missBy.get(m.key) ?? []), m.path]);
  const h = (key: string) => {
    const lines = [`## ${SEC[key].no}. ${SEC[key].title}`, ''];
    const miss = missBy.get(key);
    if (miss) lines.push(`> [누락] 필수 항목이 비어 있습니다: ${miss.join(', ')} — 검토 때 보완이 필요합니다.`, '');
    return lines;
  };
  const ov = obj(prd.overview), sc = obj(prd.scope), ar = obj(prd.architecture), ev = obj(prd.evaluation);
  const a = meta.assessment ?? {};
  const pat = ar.pattern ? data.patterns.find((x) => x.key === ar.pattern) : null;
  const missTitles = missingSectionTitles(meta.missing, data);
  const title = inline(prd.title) || inline(meta.task_name) || 'AI Agent PRD 초안';

  const md: string[] = [
    `# ${title}`, '',
    `> ${inline(meta.prd_type)} · 판정 ${inline(meta.grade_label)} (신뢰도 ${inline(a.confidence) || '-'})`,
    '> AI가 생성한 PRD 초안입니다. 개발 착수 전 사람의 검토가 필요합니다. 출처 표시: [입력 근거] [참고 문서] [AI 제안] [TBD]',
    `> 원 요청: ${inline(meta.task_name)}`,
    ...(missTitles.length ? [`> 필수 섹션 누락 ${missTitles.length}개(자동 보완 1회 뒤에도 남음): ${missTitles.join(', ')}`] : []),
    '',
    `**${inline(prd.agent_name) || '(Agent 이름 없음)'}** — ${inline(prd.one_liner)}`, '',

    ...h('overview'),
    `- 목적: ${inline(ov.purpose)}`, `- 배경: ${inline(ov.background)}`, '', '**기대 효과**', items(ov.expected_effects), '',

    ...h('scope'),
    '**In scope**', items(sc.in_scope), '', '**Out of scope**', items(sc.out_of_scope), '',

    ...h('stakeholders'),
    mdTable(['역할', '책임', '출처'], arr(prd.stakeholders).map(obj).map((x) => [x.role, x.responsibility, x.source])), '',

    ...h('role_split'),
    mdTable(['작업', '주체', 'Agent(AI)', '사람'], arr(prd.role_split).map(obj).map((x) => [x.task, x.owner, x.agent_does, x.human_does])), '',
    '**승인 게이트**', '',
    mdTable(['게이트', '승인자', '시점', '승인 대상'], arr(prd.approval_gates).map(obj).map((x) => [x.gate, x.approver, x.timing, x.target])), '',

    ...h('to_be_flow'),
    ...(arr(prd.to_be_flow).length
      ? arr(prd.to_be_flow).map(obj).map((f, i) => `${Number.isInteger(f.order) ? f.order : i + 1}. **${inline(f.actor)}** — ${inline(f.step)}${f.human_check === true ? ' (사람 확인)' : ''}`)
      : ['- 없음']), '',

    ...h('functional_requirements'),
    ...(arr(prd.functional_requirements).length
      ? arr(prd.functional_requirements).map(obj).flatMap((f) => [
        `### ${inline(f.id)} ${inline(f.title)} (${inline(f.priority)}) [${inline(f.source)}]`, '',
        inline(f.description), '', '수용 기준:', ...arr(f.acceptance_criteria).map((x) => `- [ ] ${inline(x)}`), ''])
      : ['- 없음', '']),

    ...h('tools'),
    mdTable(['도구·연동', '용도', '권한', '출처'], arr(prd.tools).map(obj).map((x) => [x.name, x.purpose, x.access, x.source])), '',

    ...h('data'),
    mdTable(['데이터', '방향', '형식', '민감정보', '보관'], arr(prd.data).map(obj).map((x) => [x.name, x.direction, x.format, x.sensitive, x.retention])), '',

    ...h('architecture'),
    `- 구성: ${inline(ar.structure)}`,
    `- 오케스트레이션 패턴: ${pat ? `${pat.name} (\`${pat.key}\`) — ${pat.desc}` : inline(ar.pattern) || '(없음)'}`,
    `- 패턴 선택 근거: ${inline(ar.pattern_rationale)}`,
    `- 데이터 전달: ${inline(ar.data_flow)}`,
    `- 모델: ${inline(ar.model)}`, `- 프레임워크: ${inline(ar.framework)}`, `- 메모리·상태: ${inline(ar.memory_state)}`,
    `- 근거: ${inline(ar.rationale)}`, '- (권장안이며 개발팀이 확정)', '',
    '**에이전트 역할·스킬**', '',
    mdTable(['에이전트', '역할', '스킬·도구'], arr(ar.agents).map(obj).map((x) => [x.name, x.role, arr(x.skills).map(inline).join(', ')])), '',

    ...h('guardrails'), items(prd.guardrails), '',

    ...h('exceptions'),
    mdTable(['예외 상황', '처리', '에스컬레이션'], arr(prd.exceptions).map(obj).map((x) => [x.case, x.handling, x.escalate_to])), '',

    ...h('nfr'), items(prd.nfr), '',

    ...h('evaluation'),
    '**성공 지표(KPI)**', items(ev.kpis), '', '**테스트 시나리오**', items(ev.test_scenarios), '',

    ...h('rollout'),
    mdTable(['단계', '내용', '다음 단계 조건'], arr(prd.rollout).map(obj).map((x) => [x.phase, x.description, x.exit_criteria])), '',

    ...h('risks'), items(prd.risks), '', '**미확인 사항(TBD)**', '',
    mdTable(['항목', '확인 질문'], arr(prd.tbd).map(obj).map((x) => [x.item, x.question])), '',

    '---', '', '## 부록. AI Agent 적합성 판정 요약', '',
    `- 종합 판정: ${inline(meta.grade_label)} / 신뢰도 ${inline(a.confidence) || '-'}${a.adjustment ? ' (승인 ②에서 사람이 조정)' : ''}`,
    ...arr(a.grade_rationale).map((x) => `- ${inline(x)}`), '',
    mdTable(['#', '업무 단위', '판단 유형', '단위 등급', '판정', 'Hard-stop'],
      arr(a.units).map(obj).map((u) => [u.no, u.name, u.decision_type, u.unit_grade, u.verdict, u.hard_stop === true ? '예' : ''])), '',
  ];
  return clampMd(md.join('\n'), PRD_MD_MAX, 'PRD가 길어 뒷부분을 생략했습니다. 구조화 데이터(prd)에는 전체가 있습니다.');
}


