// =============================================================================
// 도구 extract_document (PRD §6.2, 권한: 요청자 소유 문서만 — 사용자 토큰으로 조회, RLS) — 순수 TS, 읽기 함수 주입
//   plan args {doc_id} (state.docs 에 있는 id 만 — checkActions 가 먼저 확인). 출력 {doc_id, file_name, type_tag, text, char_count}
//   (extract_document.output.json) 을 검증한 뒤 state.docs[i] 에 text 를 두고 extracted=true, masked=false 로 표시한다.
//   - text 는 documents.masked_text(업로드 때 add_document 가 마스킹한 값, SEC-09)다. 불러온 직후 이 도구가 maskPii 를
//     한 번 더 적용하고(멱등, 규칙이 바뀐 경우 대비) masked=true 로 둔다 — LLM 전송 전 마스킹은 그대로 보장되고
//     plan 이 mask_pii 를 따로 부를 필요가 없다(M3b-2 재작업 1, F2: "mask_pii 필요" 문구가 불필요한 호출을 유도).
//     mask_pii(target doc|all)를 다시 불러도 결과는 같다.
//   - observe 로그에는 char_count·type_tag·file_name 만(본문 없음). runs.state 저장 때 agent-run 이 본문을 빼고 저장한다.
//   - 읽기 실패(없음·삭제·권한): 그 문서를 failed 로 표시하고 비치명 오류(doc_unavailable) — §5 "문서 추출 실패: 건너뛰고 경고".
//     권한 오류(forbidden)는 치명(§5 "권한 오류: 즉시 중단").
// =============================================================================
import { validate, type JsonSchema } from '../schema/validate.ts';
import { maskPii } from '../pii/mask.ts';
import { SCHEMAS } from '../prompts/index.gen.ts';
import type { ToolImpl } from '../agent/loop.ts';

const IN = SCHEMAS['extract_document.input'] as JsonSchema;
const OUT = SCHEMAS['extract_document.output'] as JsonSchema;

export const extractDocumentTool: ToolImpl = async (args, ctx) => {
  if (!validate(IN, args).valid) return { ok: false, error_code: 'invalid_args', message: 'doc_id 형식 오류', fatal: false };
  const docId = String(args.doc_id).toLowerCase();
  const doc = ctx.state.docs.find((d) => d.doc_id === docId);
  if (!doc) return { ok: false, error_code: 'invalid_args', message: 'state 에 없는 doc_id', fatal: false };
  if (doc.extracted && !doc.failed) {
    return { ok: true, summary: `이미 불러온 문서: ${doc.file_name}`, observe: { doc_id: docId, char_count: doc.char_count, type_tag: doc.type_tag, already: true } };
  }
  if (!ctx.readDocument) return { ok: false, error_code: 'internal', message: '문서 읽기 경로 없음', fatal: true };

  const r = await ctx.readDocument(docId);
  if (!r.ok) {
    if (r.code === 'forbidden') {
      return { ok: false, error_code: 'forbidden', message: '문서 읽기 권한 없음', fatal: true, observe: { doc_id: docId, db_code: r.db_code ?? null } };
    }
    doc.failed = true;
    doc.extracted = false;
    return {
      ok: false, error_code: 'doc_unavailable', fatal: false,
      message: `문서를 불러오지 못해 건너뜁니다(${r.code}). 필요하면 STEP 1에서 텍스트를 붙여 넣어 주세요`,
      observe: { doc_id: docId, reason: r.code, db_code: r.db_code ?? null },
    };
  }
  const out = { doc_id: docId, file_name: r.file_name, type_tag: r.type_tag, text: r.text, char_count: r.char_count };
  if (!validate(OUT, out).valid) return { ok: false, error_code: 'internal', message: '문서 출력 형식 오류', fatal: true };

  const m = maskPii(r.text); // 저장본 재확인 마스킹(보통 추가 탐지 0)
  const fileName = maskPii(r.file_name).masked_text; // SEC-F-24: 옛 행의 원문 파일명 대비
  doc.text = m.masked_text;
  const chars = [...m.masked_text].length;
  doc.char_count = chars;
  doc.file_name = fileName;
  doc.type_tag = r.type_tag;
  doc.extracted = true;
  doc.masked = true;
  doc.failed = false;
  return {
    ok: true,
    summary: `문서 불러옴: ${fileName} (${chars.toLocaleString('en-US')}자, 개인정보 마스킹 완료 — mask_pii 를 다시 부르지 않아도 됨)`,
    observe: { doc_id: docId, file_name: fileName, type_tag: r.type_tag, char_count: chars, stored_masked: true, masked: true, findings: m.findings },
  };
};
