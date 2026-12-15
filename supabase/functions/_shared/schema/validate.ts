// =============================================================================
// JSON Schema 부분집합 검증기 (작업표 C18, 계약 "스키마 부분집합") — eval·new Function 없음, 순수 TS.
//
// 지원: type(object·array·string·integer·number·boolean·null, 배열 허용), required, properties,
//       additionalProperties(false 만 의미 있음, true·생략은 허용), items(스키마 하나), enum, const,
//       minLength/maxLength(코드 포인트 수 — Postgres char_length 와 같음), minimum/maximum,
//       minItems/maxItems, pattern(JS 정규식, u 플래그).
// 무시: 주석 키워드 $schema, $id, title, description, $comment 와 'x-' 로 시작하는 모든 키(prompt-engineer 인계 §4-1).
// 그 밖 키워드($ref, oneOf, allOf, anyOf, not, format, if/then/else, patternProperties 등)는 스키마 오류로 본다
// (조용히 무시하면 검사가 빠진 줄 모르고 통과시킨다 — fail closed). assertSupportedSchema() 가 미리 확인한다.
//
// 결과: { valid, missing[], errors[{path, message}] } — validate_schema.output.json 과 같은 모양.
//   path 는 JSON Pointer 형식("/as_is/0/tag"), missing 은 빠진 필수 속성의 경로. 각 목록 최대 50개.
// =============================================================================

export type JsonSchema = Record<string, unknown>;

export interface SchemaError {
  path: string;
  message: string;
}

export interface ValidationResult {
  valid: boolean;
  missing: string[];
  errors: SchemaError[];
}

const ANNOTATION_KEYS = new Set(['$schema', '$id', 'title', 'description', '$comment', 'default', 'examples']);
const SUPPORTED_KEYS = new Set([
  'type', 'required', 'properties', 'additionalProperties', 'items', 'enum', 'const',
  'minLength', 'maxLength', 'minimum', 'maximum', 'minItems', 'maxItems', 'pattern',
]);
const TYPES = new Set(['object', 'array', 'string', 'integer', 'number', 'boolean', 'null']);
const MAX_LIST = 50;
const MAX_PATH = 200;
const MAX_MESSAGE = 300;

export class SchemaDefinitionError extends Error {}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function ignorable(key: string): boolean {
  return ANNOTATION_KEYS.has(key) || key.startsWith('x-');
}

/** 스키마가 부분집합 키워드만 쓰는지 확인. 아니면 SchemaDefinitionError. */
export function assertSupportedSchema(schema: unknown, path = '#'): void {
  if (!isPlainObject(schema)) throw new SchemaDefinitionError(`${path}: schema must be an object`);
  for (const [k, v] of Object.entries(schema)) {
    if (ignorable(k)) continue;
    if (!SUPPORTED_KEYS.has(k)) throw new SchemaDefinitionError(`${path}: unsupported keyword ${k}`);
    if (k === 'type') {
      const list = Array.isArray(v) ? v : [v];
      if (list.length === 0 || !list.every((t) => typeof t === 'string' && TYPES.has(t))) {
        throw new SchemaDefinitionError(`${path}: invalid type`);
      }
    } else if (k === 'properties') {
      if (!isPlainObject(v)) throw new SchemaDefinitionError(`${path}: properties must be an object`);
      for (const [pk, ps] of Object.entries(v)) assertSupportedSchema(ps, `${path}/properties/${pk}`);
    } else if (k === 'items') {
      assertSupportedSchema(v, `${path}/items`);
    } else if (k === 'additionalProperties') {
      if (typeof v !== 'boolean') throw new SchemaDefinitionError(`${path}: additionalProperties must be boolean`);
    } else if (k === 'required' || k === 'enum') {
      if (!Array.isArray(v)) throw new SchemaDefinitionError(`${path}: ${k} must be an array`);
    } else if (k === 'pattern') {
      if (typeof v !== 'string') throw new SchemaDefinitionError(`${path}: pattern must be a string`);
      compilePattern(v);
    } else if (k !== 'const') {
      if (typeof v !== 'number' || !Number.isFinite(v)) throw new SchemaDefinitionError(`${path}: ${k} must be a number`);
    }
  }
}

const PATTERN_CACHE = new Map<string, RegExp>();
function compilePattern(p: string): RegExp {
  let re = PATTERN_CACHE.get(p);
  if (!re) {
    try {
      re = new RegExp(p, 'u');
    } catch {
      throw new SchemaDefinitionError('invalid pattern');
    }
    PATTERN_CACHE.set(p, re);
  }
  return re;
}

function typeOf(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number';
  return typeof v;
}

function typeMatches(v: unknown, t: string): boolean {
  const actual = typeOf(v);
  if (t === 'number') return (actual === 'number' || actual === 'integer') && Number.isFinite(v as number);
  return actual === t;
}

function codePoints(s: string): number {
  let n = 0;
  for (const _ of s) n++;
  return n;
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const bb = b as unknown[];
    return a.length === bb.length && a.every((x, i) => deepEqual(x, bb[i]));
  }
  const ka = Object.keys(a as object).sort();
  const kb = Object.keys(b as object).sort();
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] &&
    deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

function escapePointer(k: string): string {
  return k.replace(/~/g, '~0').replace(/\//g, '~1');
}

function clip(s: string, n: number): string {
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

function preview(v: unknown): string {
  try {
    return clip(JSON.stringify(v) ?? String(v), 40);
  } catch {
    return '?';
  }
}

interface Ctx {
  missing: string[];
  errors: SchemaError[];
}

function addError(ctx: Ctx, path: string, message: string): void {
  if (ctx.errors.length < MAX_LIST) ctx.errors.push({ path: clip(path || '/', MAX_PATH), message: clip(message, MAX_MESSAGE) });
}

function walk(schema: JsonSchema, value: unknown, path: string, ctx: Ctx): void {
  if (ctx.errors.length >= MAX_LIST) return;

  if ('type' in schema) {
    const types = (Array.isArray(schema.type) ? schema.type : [schema.type]) as string[];
    if (!types.some((t) => typeMatches(value, t))) {
      addError(ctx, path, `type: expected ${types.join('|')}, got ${typeOf(value)}`);
      return; // 형이 다르면 하위 검사는 의미가 없다
    }
  }
  if ('const' in schema && !deepEqual(value, schema.const)) {
    addError(ctx, path, `const: expected ${preview(schema.const)}`);
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((e) => deepEqual(e, value))) {
    addError(ctx, path, `enum: ${preview(value)} not allowed`);
  }

  if (typeof value === 'string') {
    const n = (typeof schema.minLength === 'number' || typeof schema.maxLength === 'number') ? codePoints(value) : 0;
    if (typeof schema.minLength === 'number' && n < schema.minLength) addError(ctx, path, `minLength ${schema.minLength}`);
    if (typeof schema.maxLength === 'number' && n > schema.maxLength) addError(ctx, path, `maxLength ${schema.maxLength}`);
    if (typeof schema.pattern === 'string' && !compilePattern(schema.pattern).test(value)) {
      addError(ctx, path, 'pattern mismatch');
    }
  }

  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) addError(ctx, path, `minimum ${schema.minimum}`);
    if (typeof schema.maximum === 'number' && value > schema.maximum) addError(ctx, path, `maximum ${schema.maximum}`);
  }

  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) addError(ctx, path, `minItems ${schema.minItems}`);
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) addError(ctx, path, `maxItems ${schema.maxItems}`);
    if (isPlainObject(schema.items)) {
      const lim = Math.min(value.length, 1000);
      for (let i = 0; i < lim; i++) walk(schema.items as JsonSchema, value[i], `${path}/${i}`, ctx);
    }
  }

  if (isPlainObject(value)) {
    const props = isPlainObject(schema.properties) ? (schema.properties as Record<string, JsonSchema>) : {};
    if (Array.isArray(schema.required)) {
      for (const r of schema.required) {
        if (typeof r === 'string' && !Object.prototype.hasOwnProperty.call(value, r)) {
          const p = `${path}/${escapePointer(r)}`;
          if (ctx.missing.length < MAX_LIST) ctx.missing.push(clip(p, MAX_PATH));
          addError(ctx, p, 'required');
        }
      }
    }
    for (const [k, v] of Object.entries(value)) {
      const p = `${path}/${escapePointer(k)}`;
      if (Object.prototype.hasOwnProperty.call(props, k)) {
        walk(props[k], v, p, ctx);
      } else if (schema.additionalProperties === false) {
        addError(ctx, p, 'additionalProperties: not allowed');
      }
    }
  }
}

/** 값 검증. 스키마가 부분집합을 벗어나면 SchemaDefinitionError(코드 버그로 취급). */
export function validate(schema: JsonSchema, value: unknown): ValidationResult {
  assertSupportedSchema(schema);
  const ctx: Ctx = { missing: [], errors: [] };
  walk(schema, value, '', ctx);
  return { valid: ctx.errors.length === 0, missing: ctx.missing, errors: ctx.errors };
}

/** 루트 properties 에서 일부 속성을 뺀 사본(x-llm-omit: LLM 출력 검증·responseSchema 용) */
export function omitProperties(schema: JsonSchema, keys: readonly string[]): JsonSchema {
  const copy: JsonSchema = JSON.parse(JSON.stringify(schema));
  if (isPlainObject(copy.properties)) {
    for (const k of keys) delete (copy.properties as Record<string, unknown>)[k];
  }
  if (Array.isArray(copy.required)) copy.required = (copy.required as unknown[]).filter((r) => !keys.includes(r as string));
  return copy;
}

/** 검증 오류를 사람이·LLM 이 읽을 짧은 문장 목록으로(재요청 메시지·state.errors 용). 값 원문은 넣지 않는다. */
export function summarizeErrors(result: ValidationResult, max = 10): string[] {
  return result.errors.slice(0, max).map((e) => `${e.path || '/'} ${e.message}`);
}

// -----------------------------------------------------------------------------
// Gemini responseSchema 변환 (prompt-engineer 인계 §2 "x-gemini")
//   허용 목록 방식: 아래 GEMINI_ALLOWED_KEYS 만 내보낸다(그 밖 키는 전부 버림).
//   - 주석·x-*·$schema·$id·title·description 제거, additionalProperties·pattern·minLength·maxLength 제거
//   - type 배열 [T, "null"] -> type T + nullable true (null 외 형이 2개 이상이면 변환 불가 -> 오류)
//   - const v -> enum [v] (문자열만)
//   - type 은 대문자(OpenAPI Schema 객체 표기: STRING, OBJECT …), properties 마다 propertyOrdering
//   M3b-1 재작업 1 옵션(lite): 상태 수를 키우는 제약을 뺀다 — 서버 검증기가 최종 검사하므로 의미는 잃지 않는다.
//   - numericBounds:false -> minimum/maximum 제거
//   - arrayBounds:'min'   -> maxItems 제거, minItems 는 1 이상일 때만 유지
// -----------------------------------------------------------------------------
export interface GeminiSchemaOptions {
  numericBounds?: boolean;
  arrayBounds?: 'all' | 'min';
}

/** 변환 결과에 나올 수 있는 키 전체(단위 테스트가 이 목록 밖 키 0개를 확인한다) */
export const GEMINI_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  'type', 'nullable', 'enum', 'properties', 'propertyOrdering', 'required', 'items',
  'minimum', 'maximum', 'minItems', 'maxItems',
]);

export function toGeminiSchema(schema: JsonSchema, opts: GeminiSchemaOptions = {}): JsonSchema {
  assertSupportedSchema(schema);
  return convertGemini(schema, { numericBounds: opts.numericBounds !== false, arrayBounds: opts.arrayBounds ?? 'all' });
}

function convertGemini(schema: JsonSchema, o: Required<GeminiSchemaOptions>): JsonSchema {
  const out: JsonSchema = {};
  for (const [k, v] of Object.entries(schema)) {
    if (ignorable(k)) continue;
    switch (k) {
      case 'type': {
        const list = (Array.isArray(v) ? v : [v]) as string[];
        const nonNull = list.filter((t) => t !== 'null');
        if (nonNull.length !== 1) throw new SchemaDefinitionError('gemini: union type not convertible');
        out.type = nonNull[0].toUpperCase();
        if (list.includes('null')) out.nullable = true;
        break;
      }
      case 'const':
        if (typeof v !== 'string') throw new SchemaDefinitionError('gemini: non-string const not convertible');
        out.enum = [v];
        break;
      case 'properties': {
        const props: Record<string, unknown> = {};
        for (const [pk, ps] of Object.entries(v as Record<string, JsonSchema>)) props[pk] = convertGemini(ps, o);
        out.properties = props;
        out.propertyOrdering = Object.keys(props);
        break;
      }
      case 'items':
        out.items = convertGemini(v as JsonSchema, o);
        break;
      case 'enum':
        if (!(v as unknown[]).every((e) => typeof e === 'string')) throw new SchemaDefinitionError('gemini: non-string enum');
        out.enum = v;
        break;
      case 'required':
        out[k] = v;
        break;
      case 'minimum':
      case 'maximum':
        if (o.numericBounds) out[k] = v;
        break;
      case 'minItems':
        if (o.arrayBounds === 'all' || (typeof v === 'number' && v >= 1)) out[k] = v;
        break;
      case 'maxItems':
        if (o.arrayBounds === 'all') out[k] = v;
        break;
      default:
        // additionalProperties, pattern, minLength, maxLength: 보내지 않음
        break;
    }
  }
  return out;
}
