#!/usr/bin/env node
// =============================================================================
// 프롬프트·스키마 번들 생성 (작업표 C17, M3b-T7)
//   입력: supabase/functions/_shared/prompts/*.md, prompts/active.json, schemas/*.json  (prompt-engineer 소유, 읽기만)
//   출력: supabase/functions/_shared/prompts/index.gen.ts  (문자열·객체 상수, 커밋한다)
//   Edge Function 은 .md/.json 을 실행 중에 읽지 않고 이 생성 파일만 import 한다
//   (`--use-api` 번들에 정적 파일이 포함되는지 검증하지 않아도 되게).
//
// 프롬프트 파일 형식(prompt-engineer 인계 §3):
//   --- (머리말 key: value 줄) ---
//   <<<SYSTEM>>> 줄 다음부터 <<<USER>>> 줄 전까지 = system, <<<USER>>> 다음 = user 템플릿. 자리표시자 {{name}}.
//
// 사용:
//   node supabase/scripts/build_prompts.mjs          # 생성(덮어쓰기)
//   node supabase/scripts/build_prompts.mjs --check  # 생성 결과가 커밋본과 같은지 확인(다르면 종료 코드 1, 파일 안 씀)
// 외부 호출·의존성 없음. 결과는 입력이 같으면 바이트 단위로 같다(정렬된 키, 고정 머리말, 시각 없음).
// =============================================================================
import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const FN = resolve(HERE, '..', 'functions', '_shared');
const PROMPTS_DIR = resolve(FN, 'prompts');
const SCHEMAS_DIR = resolve(FN, 'schemas');
const OUT = resolve(PROMPTS_DIR, 'index.gen.ts');

export function parsePromptFile(text, name) {
  const src = text.replace(/^﻿/, '').replace(/\r\n/g, '\n');
  const fm = /^---\n([\s\S]*?)\n---\n/.exec(src);
  if (!fm) throw new Error(`${name}: 머리말(---) 없음`);
  const meta = {};
  for (const line of fm[1].split('\n')) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/.exec(line);
    if (m) meta[m[1]] = m[2].trim();
  }
  const body = src.slice(fm[0].length);
  const sysMark = body.indexOf('<<<SYSTEM>>>\n');
  const userMark = body.indexOf('\n<<<USER>>>\n');
  if (sysMark < 0 || userMark < 0 || userMark < sysMark) throw new Error(`${name}: <<<SYSTEM>>>/<<<USER>>> 표시 없음`);
  const system = body.slice(sysMark + '<<<SYSTEM>>>\n'.length, userMark).replace(/\s+$/, '');
  const user = body.slice(userMark + '\n<<<USER>>>\n'.length).replace(/\s+$/, '');
  if (!meta.version) throw new Error(`${name}: version 없음`);
  if (`${meta.version}.md` !== name) throw new Error(`${name}: 파일 이름과 version(${meta.version}) 불일치`);
  return { id: meta.id ?? '', version: meta.version, changed: meta.changed ?? '', system, user };
}

function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v).sort()) o[k] = sortKeys(v[k]);
    return o;
  }
  return v;
}

export function buildSource() {
  const prompts = {};
  for (const f of readdirSync(PROMPTS_DIR).filter((x) => x.endsWith('.md')).sort()) {
    const p = parsePromptFile(readFileSync(resolve(PROMPTS_DIR, f), 'utf8'), f);
    prompts[p.version] = p;
  }
  const active = JSON.parse(readFileSync(resolve(PROMPTS_DIR, 'active.json'), 'utf8'));
  for (const [stage, s] of Object.entries(active.stages ?? {})) {
    for (const k of ['plan', 'worker']) {
      if (s[k] && !prompts[s[k]]) throw new Error(`active.json stages.${stage}.${k} = ${s[k]} 인데 ${s[k]}.md 가 없음`);
    }
  }
  const schemas = {};
  for (const f of readdirSync(SCHEMAS_DIR).filter((x) => x.endsWith('.json')).sort()) {
    schemas[basename(f, '.json')] = JSON.parse(readFileSync(resolve(SCHEMAS_DIR, f), 'utf8'));
  }
  const header = [
    '// =============================================================================',
    '// 자동 생성 파일 — 직접 고치지 않는다. 원본: _shared/prompts/*.md, prompts/active.json, _shared/schemas/*.json',
    '// 생성: node supabase/scripts/build_prompts.mjs   확인: node supabase/scripts/build_prompts.mjs --check',
    '// =============================================================================',
    '/* eslint-disable */',
    '',
    'export interface PromptDef { id: string; version: string; changed: string; system: string; user: string }',
    '',
  ].join('\n');
  const body = [
    `export const PROMPTS: Record<string, PromptDef> = ${JSON.stringify(sortKeys(prompts), null, 2)};`,
    '',
    `export const ACTIVE: Record<string, any> = ${JSON.stringify(active, null, 2)};`,
    '',
    `export const SCHEMAS: Record<string, Record<string, any>> = ${JSON.stringify(schemas, null, 2)};`,
    '',
  ].join('\n');
  return header + body;
}

function main() {
  const check = process.argv.includes('--check');
  const src = buildSource();
  if (check) {
    const cur = existsSync(OUT) ? readFileSync(OUT, 'utf8').replace(/\r\n/g, '\n') : '';
    if (cur !== src) {
      console.error('index.gen.ts 가 원본과 다릅니다. node supabase/scripts/build_prompts.mjs 로 다시 생성하세요.');
      return 1;
    }
    console.log('index.gen.ts 최신 (원본과 같음)');
    return 0;
  }
  writeFileSync(OUT, src, 'utf8');
  console.log(`생성: ${OUT} (${Buffer.byteLength(src)} bytes)`);
  return 0;
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (invokedDirectly) process.exit(main());
