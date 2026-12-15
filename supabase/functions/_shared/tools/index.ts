// =============================================================================
// 도구 레지스트리 (PRD §6.2 도구 7종, M3b-2 T33에서 완성). 루프는 이 객체에 있는 도구만 실행한다(단계별 x-stage-tools 와 교집합).
// 웹 접근·파일 삭제·다른 사용자 조회 도구는 두지 않는다(§6.4). DB 접근은 주입된 함수로만:
//   extract_document = 사용자 토큰 읽기(RLS), save_artifact = 서비스 전용 agent_save_artifact(새 version insert 만).
// =============================================================================
import type { ToolImpl } from '../agent/loop.ts';
import { extractDocumentTool } from './extract_document.ts';
import { maskPiiTool } from './mask_pii.ts';
import { analyzeTaskTool } from './analyze_task.ts';
import { scoreSuitabilityTool } from './score_suitability.ts';
import { generatePrdTool } from './generate_prd.ts';
import { validateSchemaTool } from './validate_schema.ts';
import { saveArtifactTool } from './save_artifact.ts';

export const TOOLS: Readonly<Record<string, ToolImpl>> = Object.freeze({
  extract_document: extractDocumentTool,
  mask_pii: maskPiiTool,
  analyze_task: analyzeTaskTool,
  score_suitability: scoreSuitabilityTool,
  generate_prd: generatePrdTool,
  validate_schema: validateSchemaTool,
  save_artifact: saveArtifactTool,
});
