// 인증 화면 공통 입력 검사 (화면 1차 안내용 — 서버 트리거·Auth 설정이 최종 검증한다)

export const PASSWORD_MIN = 8;
export const NAME_MAX = 50;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** @returns {string|null} 오류 문구 또는 null */
export function checkEmail(value) {
  const v = String(value ?? '').trim();
  if (!v) return '이메일을 입력해 주세요';
  if (v.length > 254 || !EMAIL_RE.test(v)) return '올바른 이메일 주소를 입력해 주세요';
  return null;
}

/** 새 비밀번호 규칙: 8자 이상, 영문과 숫자 포함 */
export function checkNewPassword(value) {
  const v = String(value ?? '');
  if (!v) return '비밀번호를 입력해 주세요';
  if (v.length < PASSWORD_MIN) return `비밀번호는 ${PASSWORD_MIN}자 이상이어야 합니다`;
  if (!/[A-Za-z]/.test(v) || !/[0-9]/.test(v)) return '비밀번호에 영문과 숫자를 모두 포함해 주세요';
  if (v.length > 72) return '비밀번호는 72자 이하로 입력해 주세요';
  return null;
}

export function checkPasswordConfirm(password, confirm) {
  if (!confirm) return '비밀번호를 한 번 더 입력해 주세요';
  if (password !== confirm) return '비밀번호가 일치하지 않습니다';
  return null;
}

export const PASSWORD_HINT = `${PASSWORD_MIN}자 이상, 영문과 숫자를 섞어 입력해 주세요`;
