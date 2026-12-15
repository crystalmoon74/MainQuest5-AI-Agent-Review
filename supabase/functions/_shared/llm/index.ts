// =============================================================================
// Provider 레지스트리 (LLM-01): provider 문자열 -> 어댑터
//   DB check 제약이 허용하는 값(gemini/claude/openai)만 등록한다. 그 밖은 null.
// =============================================================================
import type { LlmProvider } from './types.ts';
import { gemini } from './gemini.ts';
import { claude } from './claude.ts';
import { openai } from './openai.ts';

export type {
  GenerateErrorCode, GenerateInput, GenerateResult, LlmErrorCode, LlmMessage, LlmProvider, ProviderId,
  TestConnectionInput, TestConnectionResult,
} from './types.ts';

const REGISTRY: Readonly<Record<string, LlmProvider>> = Object.freeze({ gemini, claude, openai });

export function getProvider(id: unknown): LlmProvider | null {
  if (typeof id !== 'string') return null;
  return Object.prototype.hasOwnProperty.call(REGISTRY, id) ? REGISTRY[id] : null;
}
