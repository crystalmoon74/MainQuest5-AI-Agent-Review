-- =============================================================================
-- 부서 초기 데이터 (클라우드·로컬 공용, 가상 예시 부서 — 작업표 C6)
-- 적용: 마이그레이션 3개 적용 후 SQL Editor 에서 1회 실행. 여러 번 실행해도 중복되지 않는다.
-- 실제 부서 목록을 받으면 이 목록을 바꾸거나 Table Editor 에서 departments.csv 를 가져온다.
-- 값은 supabase/seed/departments.csv, supabase/seed.sql 과 같게 유지한다.
-- =============================================================================
insert into public.departments (name, active) values
  ('경영지원팀', true),
  ('인사팀', true),
  ('재무회계팀', true),
  ('영업팀', true),
  ('마케팅팀', true),
  ('고객지원팀', true),
  ('IT운영팀', true),
  ('품질관리팀', true)
on conflict (name) do nothing;

select id, name, active from public.departments order by name;
