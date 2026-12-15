-- 로컬 전용: supabase db reset 이 seed.sql 바로 앞에서 실행한다 (config.toml [db.seed] sql_paths).
-- 같은 연결(세션)에서 seed.sql 의 실행 방지 가드(SEC-F-07)를 통과시키는 플래그다.
-- 클라우드 SQL Editor 에서 실행하지 않는다. 이 파일만으로는 데이터가 바뀌지 않는다.
-- 로컬 seed 계정으로 로그인하려면 아래 줄의 주석을 풀지 말고, 로컬 셸에서
--   psql "<로컬 DB URL>" -c "set mq5.allow_local_seed = 'on'" -c "set mq5.local_seed_password = '<로컬 전용 값>'" -f supabase/seed.sql
-- 로 다시 실행한다(비밀번호를 저장소에 남기지 않기 위함).
select set_config('mq5.allow_local_seed', 'on', false);
