-- =============================================================================
-- SQL Editor 수동 실행용 마무리 블록 (pgTAP 결과 보기 + 자동 롤백)
--
-- SQL Editor 는 마지막 문장의 결과만 보여 주므로, *.test.sql 파일 끝의 두 줄
--     select * from finish();
--     rollback;
-- 을 지우고 그 자리에 아래 블록을 붙여 넣어 실행한다.
-- 블록은 결과 전체를 오류 메시지로 출력한다. 오류가 나면서 트랜잭션 전체가
-- 롤백되므로 테스트 데이터는 남지 않는다 (이 "오류"는 의도된 것).
-- 메시지 첫 줄의 failed=0 이면 전부 통과.
-- 주의: pgTAP 내부 임시 테이블(__tresults__)의 열 이름(numb, ok, descr)에 의존한다. (미실행: 실제 확인 필요)
-- =============================================================================
reset role;
do $$
declare
  v_total  int;
  v_failed int;
  v_lines  text;
begin
  select count(*), count(*) filter (where not ok)
    into v_total, v_failed
    from __tresults__;

  select string_agg(
           format('%s %s - %s', case when ok then 'ok' else 'NOT OK' end, numb, descr),
           E'\n' order by numb)
    into v_lines
    from __tresults__;

  raise exception E'[pgTAP] total=% failed=%  (의도된 오류: 자동 롤백)\n%',
    v_total, v_failed, coalesce(v_lines, '(결과 없음)');
end;
$$;
