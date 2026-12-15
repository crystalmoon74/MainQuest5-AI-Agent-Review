-- M3b 진단(읽기 전용): RUN-01 재실행(재작업 1 후) run 의 로그. payload 는 마스킹·정제 후 값이며 키·원문 PII 없음.
select seq, type, tool, summary,
       payload->>'error_code'      as error_code,
       payload->>'http_status'     as http_status,
       payload->'provider_detail'  as provider_detail,
       payload->>'fallback'        as fallback,
       payload->>'attempt'         as attempt,
       latency_ms, tokens_in, tokens_out
from public.run_logs
where run_id = '5756ed95-a179-4804-9603-4900e6ce5cdf'
order by seq;
