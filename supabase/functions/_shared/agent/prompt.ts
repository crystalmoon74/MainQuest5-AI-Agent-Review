// =============================================================================
// 프롬프트 렌더링 (prompt-engineer 인계 §3 "프롬프트 파일 형식") — 순수 TS
//   - 자리표시자 {{name}} 를 한 번만 치환한다(치환한 값 안의 {{…}} 는 다시 치환하지 않음: String.replace 콜백 1회 통과).
//   - 정의되지 않은 자리표시자가 남으면 오류(PromptRenderError).
//   - 데이터 값(user 템플릿 변수)은 < > 를 전각 ＜ ＞ 로 바꿔 넣는다(</request> 등으로 블록을 닫는 인젝션 방지).
//   - 결과 user 메시지는 toMaskedText() 로 한 번 더 마스킹해 MaskedText 로 만든다(게이트웨이 입력 형태).
// =============================================================================
import { toMaskedText, type MaskedText } from '../pii/mask.ts';
import { PROMPTS, type PromptDef } from '../prompts/index.gen.ts';

export class PromptRenderError extends Error {}

const PLACEHOLDER_RE = /\{\{([A-Za-z_][A-Za-z0-9_]*)\}\}/g;

export function escapeData(value: string): string {
  return value.replace(/</g, '＜').replace(/>/g, '＞');
}

export function renderTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(PLACEHOLDER_RE, (_m, name: string) => {
    if (!Object.prototype.hasOwnProperty.call(vars, name)) throw new PromptRenderError(`missing variable: ${name}`);
    return vars[name];
  });
}

export function getPrompt(version: string): PromptDef {
  const p = PROMPTS[version];
  if (!p) throw new PromptRenderError(`unknown prompt: ${version}`);
  return p;
}

export interface RenderedPrompt {
  version: string;
  system: string;
  user: MaskedText;
}

/** system 변수는 코드가 만든 값(그대로), user 변수는 데이터(꺾쇠 무력화 후) */
export function renderPrompt(version: string, systemVars: Record<string, string>, userVars: Record<string, string>): RenderedPrompt {
  const def = getPrompt(version);
  const system = renderTemplate(def.system, systemVars);
  const escaped: Record<string, string> = {};
  for (const [k, v] of Object.entries(userVars)) escaped[k] = escapeData(v);
  const user = renderTemplate(def.user, escaped);
  return { version, system, user: toMaskedText(user) };
}
