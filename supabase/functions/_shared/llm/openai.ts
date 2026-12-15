// =============================================================================
// OpenAI 어댑터 자리 (LLM-01 확장 구조). 확인할 키가 없어 실제 호출은 구현하지 않는다(작업표 판단 5).
// 구현할 때: 기본 URL 고정(https://api.openai.com/v1/...), 키는 Authorization: Bearer 헤더,
//            오류 본문·키를 반환·로그에 넣지 않는다(gemini.ts 와 같은 규칙).
// =============================================================================
import type { GenerateResult, LlmProvider, TestConnectionResult } from './types.ts';

export const openai: LlmProvider = {
  id: 'openai',
  testConnection(): Promise<TestConnectionResult> {
    return Promise.resolve({ ok: false, latencyMs: 0, errorCode: 'provider_not_implemented' });
  },
  // M3b-T7: 같은 인터페이스의 자리. 호출하지 않고 provider_not_implemented(재시도 없음)를 돌려준다.
  generate(): Promise<GenerateResult> {
    return Promise.resolve({ ok: false, latencyMs: 0, errorCode: 'provider_not_implemented' });
  },
};
