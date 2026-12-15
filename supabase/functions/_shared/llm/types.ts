// =============================================================================
// LLM Provider 어댑터 공통 인터페이스 (LLM-01)
//   M3a: testConnection(연결 테스트). M3b-T7: generate()(구조화 생성) 추가 — 게이트웨이(gateway.ts)만 부른다.
// 규칙 (LLM-03, LLM-04, SEC-01)
//   - 어댑터는 키를 헤더로만 보낸다(URL 쿼리 금지). Provider 기본 URL 은 코드에 고정한다(사용자 입력 URL 없음).
//   - Provider 응답 본문·오류 메시지·키를 반환값·로그·예외 메시지에 넣지 않는다. 결과는 아래 오류 코드로만.
// =============================================================================

import type { MaskedText } from '../pii/mask.ts';

export type ProviderId = 'gemini' | 'claude' | 'openai';

/** 계약 #33 error_code. llm_record_test 가 허용하는 값과 같다. */
export type LlmErrorCode =
  | 'invalid_key'
  | 'model_not_found'
  | 'rate_limited'
  | 'provider_error'
  | 'timeout'
  | 'network'
  | 'provider_not_implemented';

export interface TestConnectionInput {
  model: string;
  apiKey: string;
  signal?: AbortSignal;
}

export interface TestConnectionResult {
  ok: boolean;
  /** 요청 시작부터 응답 헤더 수신까지(ms). 호출하지 않은 경우 0 */
  latencyMs: number;
  errorCode?: LlmErrorCode;
  /** Provider HTTP 상태(로그용). 본문은 담지 않는다 */
  httpStatus?: number;
}

// -----------------------------------------------------------------------------
// M3b-T7 generate
//   messages 의 content 는 마스킹 모듈이 만든 MaskedText 만 받는다(강제 지점 ①). 어댑터도 표식을 다시 확인한다.
//   오류는 코드로만 돌려준다(본문·키 없음). 'quota_exhausted' = Provider 일일 쿼터 소진(429, 재시도 무의미),
//   'cancelled' = 호출한 쪽 signal 로 중단, 'pii_unmasked' = 표식 없는 텍스트(호출하지 않음).
// -----------------------------------------------------------------------------
export type GenerateErrorCode =
  | LlmErrorCode
  | 'quota_exhausted'
  | 'cancelled'
  | 'pii_unmasked';

export interface LlmMessage {
  role: 'user' | 'model';
  content: MaskedText;
}

export interface GenerateInput {
  apiKey: string;
  model: string;
  system: string;
  messages: LlmMessage[];
  /** Provider 형식으로 이미 변환된 응답 스키마(Gemini responseSchema). 없으면 자유 텍스트 */
  responseSchema?: Record<string, unknown>;
  /** responseSchema 없이 JSON 출력만 요구(Gemini responseMimeType=application/json). 재작업 1 대체 경로용 */
  jsonMode?: boolean;
  temperature?: number;
  maxTokens: number;
  /** 'low' = 사고 예산 최소(모델별로 매핑), 'default' = Provider 기본값 */
  thinking?: 'low' | 'default';
  timeoutMs: number;
  signal?: AbortSignal;
}

/**
 * Provider 4xx 오류의 정제된 진단(M3b-1 재작업 1). 원문 본문은 담지 않는다.
 *   status: Google error.status 형식(대문자·밑줄)일 때만, 아니면 'UNKNOWN'
 *   message: error.message 를 정제(URL·키 패턴·따옴표 안 값·비ASCII 제거, PII 마스킹)한 앞 200자
 *   schema_suspect: INVALID_ARGUMENT 이고 메시지가 스키마를 가리키거나 다른 필드를 지목하지 않음(대체 경로 판단용)
 */
export interface ProviderDetail {
  status: string;
  message: string;
  schema_suspect: boolean;
}

export type GenerateResult =
  | { ok: true; text: string; tokens: { input: number; output: number }; rawStatus: number; latencyMs: number; finishReason: string | null }
  | { ok: false; errorCode: GenerateErrorCode; httpStatus?: number; latencyMs: number; providerDetail?: ProviderDetail };

export interface LlmProvider {
  readonly id: ProviderId;
  testConnection(input: TestConnectionInput): Promise<TestConnectionResult>;
  generate(input: GenerateInput): Promise<GenerateResult>;
}

/** LLM 호출당 제한 시간(작업표 C13) */
export const GENERATE_TIMEOUT_MS = 60_000;

/** DB check 제약과 같은 모델 이름 형식 (슬래시·URL·공백 불가) */
export const MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

/** 연결 테스트 제한 시간 */
export const TEST_TIMEOUT_MS = 15_000;
