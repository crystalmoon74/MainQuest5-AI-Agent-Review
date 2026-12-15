-- =============================================================================
-- 운영 점검: 사용자별 작업 수·저장량 상위 (SEC-F-12 권장 ④, M3a-T2)
-- 클라우드 SQL Editor 전용, 읽기만 한다(insert/update/delete 없음).
--
-- SQL Editor 는 마지막 문장의 결과만 보여 주므로 두 조회를 하나씩 골라 실행한다(블록 선택 후 Run).
-- 상한(20261214000700_project_limits.sql): 삭제되지 않은 작업 200개, 1분 30건 생성.
-- 결과에는 이메일·업무명이 나오므로 화면 캡처·공유 시 가린다.
-- =============================================================================

-- 1) 사용자별 작업 수 상위 20 (삭제되지 않은 작업 기준, 상한 200 대비 사용률)
select p.email,
       p.role,
       p.status,
       count(pr.id) filter (where pr.deleted_at is null)                           as active_projects,
       round(100.0 * count(pr.id) filter (where pr.deleted_at is null) / 200, 1)  as pct_of_limit,
       count(pr.id) filter (where pr.deleted_at is not null)                       as soft_deleted,
       count(pr.id) filter (where pr.created_at > now() - interval '24 hours')     as created_24h,
       max(pr.created_at)                                                          as last_created_at
  from public.profiles p
  join public.projects pr on pr.owner_id = p.user_id
 group by p.user_id, p.email, p.role, p.status
 order by active_projects desc, soft_deleted desc
 limit 20;

-- 2) 사용자별 artifacts 저장량(payload 바이트) 상위 20
--    pg_column_size: 압축(TOAST) 뒤 실제 저장 크기, octet_length(payload::text): JSON 텍스트 크기
select p.email,
       count(a.id)                                         as artifacts,
       pg_size_pretty(sum(pg_column_size(a.payload))::bigint)   as stored_size,
       pg_size_pretty(sum(octet_length(a.payload::text))::bigint) as text_size,
       pg_size_pretty(max(octet_length(a.payload::text))::bigint) as largest_payload,
       sum(octet_length(a.payload::text))                  as text_bytes
  from public.artifacts a
  join public.projects pr on pr.id = a.project_id
  join public.profiles p  on p.user_id = pr.owner_id
 group by p.user_id, p.email
 order by text_bytes desc
 limit 20;
