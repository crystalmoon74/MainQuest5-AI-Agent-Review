#!/usr/bin/env node
// =============================================================================
// mq5-rules MCP 서버 (M7, PRD §16.2) — 의존성 없는 stdio MCP 서버
//
//   전송: stdin/stdout 줄 단위 JSON-RPC 2.0 (메시지 1개 = 한 줄). stdout 에는 프로토콜 메시지만, 로그는 stderr.
//   도구: get_grading_rules · grade_task · get_prd_template · check_prd (모두 읽기 전용)
//   규칙: supabase/functions/_shared/rules/grading.ts · prd_render.ts 를 그대로 import (Node 24 타입 제거).
//         규칙 수치·키워드는 grading_rules.json·prd_sections.json(index.gen.ts) 에서만 온다 — 여기서 복제하지 않는다.
//   보안: 네트워크·파일 쓰기·Supabase·LLM·환경 변수 비밀값 사용 0. 입력 크기 상한(줄 1MB, 문자열 20,000자, 깊이·노드 수).
// =============================================================================
import { createInterface } from 'node:readline';
import {
  RULES, CODES, unitGrade, taskGrade, confidenceOf, hardStopSources, ruleLogger,
} from '../supabase/functions/_shared/rules/grading.ts';
import { PRD_SECTIONS, missingSections, missingSectionTitles, fillKeysFor } from '../supabase/functions/_shared/rules/prd_render.ts';
import { validate, summarizeErrors } from '../supabase/functions/_shared/schema/validate.ts';

const SERVER_INFO = { name: 'mq5-rules', version: '1.0.0' };
const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const LIMITS = { lineBytes: 1_000_000, string: 20_000, depth: 12, nodes: 5_000, units: 30 };
const GRADES = ['A', 'B', 'C', 'D', 'HOLD'];

const log = (...a) => process.stderr.write(`[mq5-rules] ${a.join(' ')}\n`);
const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');
const round2 = (x) => Math.round(x * 100) / 100;
const round4 = (x) => Math.round(x * 10000) / 10000;

class ToolInputError extends Error {}

// -----------------------------------------------------------------------------
// 입력 크기 검사 (스키마 검증 전에: 임의 객체 prd 에도 적용)
// -----------------------------------------------------------------------------
function checkSize(value) {
  let nodes = 0;
  const walk = (v, depth, path) => {
    if (++nodes > LIMITS.nodes) throw new ToolInputError(`입력이 너무 큽니다(값 ${LIMITS.nodes}개 초과)`);
    if (depth > LIMITS.depth) throw new ToolInputError(`입력이 너무 깊습니다(깊이 ${LIMITS.depth} 초과): ${path || '/'}`);
    if (typeof v === 'string') {
      if (v.length > LIMITS.string) throw new ToolInputError(`문자열이 ${LIMITS.string}자를 넘습니다: ${path || '/'}`);
    } else if (Array.isArray(v)) {
      v.forEach((x, i) => walk(x, depth + 1, `${path}/${i}`));
    } else if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) {
        if (k.length > 200) throw new ToolInputError(`키 이름이 200자를 넘습니다: ${path || '/'}`);
        walk(x, depth + 1, `${path}/${k.slice(0, 40)}`);
      }
    }
  };
  walk(value, 0, '');
}

function checkSchema(schema, args) {
  const r = validate(schema, args);
  if (!r.valid) throw new ToolInputError(`잘못된 인자: ${summarizeErrors(r, 5).join('; ')}`);
}

// -----------------------------------------------------------------------------
// 도구 정의
// -----------------------------------------------------------------------------
const EMPTY_SCHEMA = { type: 'object', properties: {}, additionalProperties: false };

const GRADE_TASK_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['units'],
  properties: {
    units: {
      type: 'array', minItems: 1, maxItems: LIMITS.units,
      description: '업무 단위 목록. 단위마다 C1~C8 점수(빠진 기준은 미확인 0으로 보완).',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'hard_stop', 'scores'],
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 200, description: '업무 단위 이름(Hard-stop 키워드 검사 대상)' },
          hard_stop: { type: 'boolean', description: '사람이 판단한 Hard-stop 여부. false 여도 이름 키워드·decision_type 이 맞으면 Hard-stop' },
          decision_type: { type: 'string', enum: RULES.decision_types, description: '선택. 판단 유형' },
          scores: {
            type: 'array', maxItems: CODES.length,
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['code', 'score', 'status'],
              properties: {
                code: { type: 'string', enum: [...CODES] },
                score: { type: 'integer', minimum: RULES.score_scale.unknown, maximum: RULES.score_scale.max, description: '1~5, 미확인이면 0' },
                status: { type: 'string', enum: RULES.statuses },
              },
            },
          },
        },
      },
    },
  },
};

const PRD_TEMPLATE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: { grade: { type: 'string', enum: GRADES, description: '선택. 주면 그 등급에 적용되는 검사만 표시' } },
};

const CHECK_PRD_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['prd', 'grade'],
  properties: {
    prd: { type: 'object', description: 'generate_prd 출력 형태의 PRD 객체(최상위 키는 get_prd_template 의 checks.path 첫 조각)' },
    grade: { type: 'string', enum: GRADES, description: '판정 등급(B 는 승인 게이트 섹션 필수)' },
  },
};

const TOOLS = [
  {
    name: 'get_grading_rules',
    title: 'C1~C8 판정 규칙',
    description: 'AI Agent 전환 적합성 판정 기준 C1~C8, 점수 척도, 단위·대표 등급 계산식, Hard-stop 규칙, 신뢰도 규칙을 돌려준다(읽기 전용).',
    inputSchema: EMPTY_SCHEMA,
    annotations: { readOnlyHint: true, openWorldHint: false, idempotentHint: true },
    run: () => ({
      rules_version: RULES.rules_version,
      criteria: RULES.criteria,
      score_scale: RULES.score_scale,
      statuses: RULES.statuses,
      decision_types: RULES.decision_types,
      hard_stop: RULES.hard_stop,
      hard_stop_rule: RULES.hard_stop_rule,
      hard_stop_keywords: RULES.hard_stop_keywords,
      hard_stop_exempt_keywords: RULES.hard_stop_exempt_keywords,
      hard_stop_decision_types: RULES.hard_stop_decision_types,
      hard_stop_allowed_verdicts: RULES.hard_stop_allowed_verdicts,
      grades: RULES.grades,
      grade_labels: RULES.grade_labels,
      unit_grade_verdict: RULES.unit_grade_verdict,
      prd_grades: RULES.prd_grades,
      closing_grades: RULES.closing_grades,
      formula: RULES.formula,
      confidence: RULES.confidence,
    }),
  },
  {
    name: 'grade_task',
    title: '업무 등급 계산',
    description: '업무 단위별 C1~C8 점수로 단위 등급과 대표 등급(A/B/C/D/HOLD), 신뢰도, 규칙 적용 로그를 계산한다. 서비스와 같은 규칙 엔진 코드(LLM 없음).',
    inputSchema: GRADE_TASK_SCHEMA,
    annotations: { readOnlyHint: true, openWorldHint: false, idempotentHint: true },
    run: gradeTask,
  },
  {
    name: 'get_prd_template',
    title: 'PRD 필수 섹션',
    description: 'Agent PRD 15개 필수 섹션(제목·설명·검사 경로·등급별 조건)과 아키텍처 패턴 목록을 돌려준다.',
    inputSchema: PRD_TEMPLATE_SCHEMA,
    annotations: { readOnlyHint: true, openWorldHint: false, idempotentHint: true },
    run: prdTemplate,
  },
  {
    name: 'check_prd',
    title: 'PRD 누락 섹션 검사',
    description: 'PRD 객체와 판정 등급을 받아 비어 있거나 빠진 필수 섹션(제목·경로)을 돌려준다.',
    inputSchema: CHECK_PRD_SCHEMA,
    annotations: { readOnlyHint: true, openWorldHint: false, idempotentHint: true },
    run: checkPrd,
  },
];
const TOOL_MAP = new Map(TOOLS.map((t) => [t.name, t]));

// -----------------------------------------------------------------------------
// grade_task — grading.ts 의 hardStopSources·unitGrade·taskGrade·confidenceOf 조합(gradeAssessment 단위·대표 부분과 같은 순서)
// -----------------------------------------------------------------------------
function gradeTask(args) {
  const rlog = ruleLogger(RULES.rule_log_types);
  const units = [];
  const unitGrades = [];
  let total = 0, unknown = 0, estimated = 0, confirmed = 0, hsCount = 0;

  args.units.forEach((u, i) => {
    const where = `단위 ${i + 1}. ${u.name}`;
    const byCode = new Map();
    for (const s of u.scores) {
      if (byCode.has(s.code)) throw new ToolInputError(`잘못된 인자: ${where} 에 ${s.code} 점수가 중복됩니다`);
      byCode.set(s.code, s);
    }
    const scores = CODES.map((code) => {
      const s = byCode.get(code);
      if (!s) {
        rlog.add('missing_criterion', where, code);
        return { code, score: 0, status: '미확인' };
      }
      if (s.status === '미확인') return { code, score: 0, status: '미확인' };
      if (s.score < RULES.score_scale.min) {
        throw new ToolInputError(`잘못된 인자: ${where} · ${code} 는 status '${s.status}' 인데 score 가 ${s.score} 입니다(1~5, 미확인만 0)`);
      }
      return { code, score: s.score, status: s.status };
    });

    const sources = hardStopSources({ name: u.name, decision_type: u.decision_type, hard_stop_hint: u.hard_stop }, RULES)
      .map((x) => (x === 'llm' ? 'input' : x));
    const hardStop = sources.length > 0;
    if (hardStop && !sources.includes('input')) rlog.add('hard_stop_detected', where, `코드 판별: ${sources.join('+')}`);

    const ug = unitGrade(scores, hardStop, RULES);
    if (ug.capped) rlog.add('unit_hard_stop_cap', where, `A → ${ug.grade}`);

    const unk = scores.filter((s) => s.status === '미확인').length;
    total += scores.length;
    unknown += unk;
    estimated += scores.filter((s) => s.status === '추정').length;
    confirmed += scores.filter((s) => s.status === '확인').length;
    if (hardStop) hsCount++;
    unitGrades.push(ug.grade);
    units.push({
      no: i + 1, name: u.name, hard_stop: hardStop, hard_stop_source: sources,
      unit_grade: ug.grade, unit_grade_label: RULES.grade_labels[ug.grade], suggested_verdict: RULES.unit_grade_verdict[ug.grade] ?? '',
      avg: round2(ug.avg), min: ug.min, known: ug.known, capped: ug.capped, rule: ug.rule, scores,
    });
  });

  const tg = taskGrade({ unitGrades, hardStopCount: hsCount, unknown, total }, RULES);
  for (const l of tg.log) rlog.add(l.code, '종합 판정', l.content);
  const unknownRatio = total ? unknown / total : 1;
  const estimatedRatio = total ? estimated / total : 0;
  const confidence = confidenceOf(unknownRatio, estimatedRatio, RULES);
  if (confidence === '낮음') rlog.add('confidence_low', '판정 신뢰도', `미확인 ${unknown}/${total}`);

  return {
    rules_version: RULES.rules_version,
    grade: tg.grade,
    grade_label: RULES.grade_labels[tg.grade],
    grade_rule: tg.rule,
    prd_eligible: RULES.prd_grades.includes(tg.grade),
    confidence,
    metrics: {
      units: units.length, scores_total: total, unknown, estimated, confirmed,
      unknown_ratio: round4(unknownRatio), estimated_ratio: round4(estimatedRatio),
      share_a: round4(tg.shares.a), share_b: round4(tg.shares.b), share_d: round4(tg.shares.d), hard_stop_count: hsCount,
    },
    units,
    rule_log: rlog.list,
    note: '서비스와 같은 규칙 엔진(grading.ts) 계산값. 서비스는 이 계산 전에 원문 인용이 없는 \'확인\' 점수를 \'추정\'으로 강등한다.',
  };
}

// -----------------------------------------------------------------------------
// get_prd_template · check_prd — prd_render.ts 재사용
// -----------------------------------------------------------------------------
function prdTemplate(args) {
  const g = args.grade;
  return {
    version: PRD_SECTIONS.version,
    prd_grades: RULES.prd_grades,
    ...(g ? { grade: g, prd_eligible: RULES.prd_grades.includes(g), prd_focus: RULES.grades[g]?.prd_focus ?? '' } : {}),
    check_rules: PRD_SECTIONS.check_rules,
    sections: PRD_SECTIONS.sections.map((s) => ({
      no: s.no, key: s.key, title: s.title, desc: s.desc,
      checks: s.checks
        .filter((c) => !g || !Array.isArray(c.when_grade) || c.when_grade.includes(g))
        .map((c) => ({ path: c.path, kind: c.kind, ...(c.min !== undefined ? { min: c.min } : {}), ...(c.when_grade ? { when_grade: c.when_grade } : {}) })),
    })),
    patterns: PRD_SECTIONS.patterns,
  };
}

function checkPrd(args) {
  const { missing, sections } = missingSections(args.prd, args.grade);
  const title = new Map(PRD_SECTIONS.sections.map((s) => [s.key, s.title]));
  return {
    version: PRD_SECTIONS.version,
    grade: args.grade,
    prd_eligible: RULES.prd_grades.includes(args.grade),
    complete: missing.length === 0,
    missing_count: missing.length,
    missing_sections: missingSectionTitles(missing),
    missing: missing.map((m) => ({ no: m.no, key: m.key, title: title.get(m.key) ?? '', path: m.path })),
    fill_keys: fillKeysFor(missing),
    sections,
  };
}

// -----------------------------------------------------------------------------
// JSON-RPC
// -----------------------------------------------------------------------------
const rpcError = (id, code, message) => send({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
const rpcResult = (id, result) => send({ jsonrpc: '2.0', id, result });

function callTool(params) {
  const name = params?.name;
  const tool = typeof name === 'string' ? TOOL_MAP.get(name) : undefined;
  if (!tool) return { error: { code: -32602, message: `Unknown tool: ${String(name).slice(0, 80)}` } };
  const args = params.arguments === undefined ? {} : params.arguments;
  try {
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw new ToolInputError('잘못된 인자: arguments 는 객체여야 합니다');
    checkSize(args);
    checkSchema(tool.inputSchema, args);
    const out = tool.run(args);
    return { result: { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }], structuredContent: out, isError: false } };
  } catch (e) {
    const msg = e instanceof ToolInputError ? e.message : '내부 오류(서버 stderr 확인)';
    if (!(e instanceof ToolInputError)) log('tool error', name, e?.stack ?? String(e));
    return { result: { content: [{ type: 'text', text: msg }], isError: true } };
  }
}

function handle(msg) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    // 응답(result/error)만 온 경우는 무시, 그 밖은 Invalid Request
    if (msg && typeof msg === 'object' && !Array.isArray(msg) && msg.jsonrpc === '2.0' && ('result' in msg || 'error' in msg)) return;
    return rpcError(msg?.id, -32600, 'Invalid Request');
  }
  const isNotification = !('id' in msg);
  const { id, method, params } = msg;
  if (isNotification) return; // notifications/initialized·cancelled 등: 응답 없음

  switch (method) {
    case 'initialize': {
      const req = params?.protocolVersion;
      const protocolVersion = PROTOCOL_VERSIONS.includes(req) ? req : PROTOCOL_VERSIONS[0];
      return rpcResult(id, {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: 'AI Agent 전환 적합성 판정 규칙(C1~C8)과 PRD 필수 섹션을 다루는 읽기 전용 도구. 네트워크·외부 서비스 호출 없음.',
      });
    }
    case 'ping':
      return rpcResult(id, {});
    case 'tools/list':
      return rpcResult(id, { tools: TOOLS.map(({ run, ...t }) => t) });
    case 'tools/call': {
      const r = callTool(params);
      return r.error ? rpcError(id, r.error.code, r.error.message) : rpcResult(id, r.result);
    }
    default:
      return rpcError(id, -32601, `Method not found: ${method.slice(0, 80)}`);
  }
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  if (Buffer.byteLength(line, 'utf8') > LIMITS.lineBytes) return rpcError(null, -32600, `Request too large (> ${LIMITS.lineBytes} bytes)`);
  let msg;
  try { msg = JSON.parse(line); } catch { return rpcError(null, -32700, 'Parse error'); }
  try { handle(msg); } catch (e) {
    log('handler error', e?.stack ?? String(e));
    if (msg && typeof msg === 'object' && 'id' in msg) rpcError(msg.id, -32603, 'Internal error');
  }
});
rl.on('close', () => process.exit(0));
process.on('uncaughtException', (e) => log('uncaught', e?.stack ?? String(e)));
log(`ready (${SERVER_INFO.name} ${SERVER_INFO.version}, rules ${RULES.rules_version}, prd ${PRD_SECTIONS.version})`);
