-- Generated from schema/assumed-schema.ts and sample-data/day.json.
-- Load this into a scratch database only. The agent never runs it.
-- Report queries are separate SELECT statements and stay read-only.

begin;

create table if not exists otel_turn_run (
  turn_id text primary key,
  session_id text not null,
  business_id text not null,
  started_at timestamptz not null,
  model text not null,
  input_tokens integer not null,
  output_tokens integer not null,
  cost_usd numeric(14, 6) not null,
  team text not null,
  category text not null,
  feature_key text,
  bugfix_key text,
  ticket_id text,
  ticket_status text,
  outcome text not null,
  tool_calls jsonb not null
);
create table if not exists otel_session_run (
  session_id text primary key,
  business_id text not null,
  started_at timestamptz not null,
  model text not null,
  cost_usd numeric(14, 6) not null,
  team text not null,
  outcome text not null,
  turn_count integer not null,
  ticket_id text,
  ticket_status text
);
create index if not exists otel_turn_run_business_started_idx on otel_turn_run (business_id, started_at);
create index if not exists otel_session_run_business_started_idx on otel_session_run (business_id, started_at);

delete from otel_turn_run
where business_id = 'cursor'
  and started_at >= '2026-11-29T00:00:00.000Z'::timestamptz
  and started_at < '2026-11-30T00:00:00.000Z'::timestamptz;
delete from otel_session_run
where business_id = 'cursor'
  and started_at >= '2026-11-29T00:00:00.000Z'::timestamptz
  and started_at < '2026-11-30T00:00:00.000Z'::timestamptz;

insert into otel_turn_run (turn_id, session_id, business_id, started_at, model, input_tokens, output_tokens, cost_usd, team, category, feature_key, bugfix_key, ticket_id, ticket_status, outcome, tool_calls)
values
  ('turn_0001', 'ses_0001', 'cursor', '2026-11-29T09:00:00.000Z'::timestamptz, 'grok-4.7', 1000, 200, '1.50', 'platform', 'feature', 'canvas', null, 'T-100', 'done', 'success', '[{"name":"Read","cost_usd":"0.02","outcome":"success"},{"name":"Grep","cost_usd":"0.01","outcome":"success"}]'::jsonb),
  ('turn_0002', 'ses_0001', 'cursor', '2026-11-29T09:20:00.000Z'::timestamptz, 'grok-4.7', 2000, 400, '2.50', 'platform', 'feature', 'canvas', null, 'T-100', 'done', 'success', '[{"name":"Shell","cost_usd":"0.05","outcome":"success"}]'::jsonb),
  ('turn_0003', 'ses_0002', 'cursor', '2026-11-29T11:00:00.000Z'::timestamptz, 'grok-4.7', 1500, 300, '3.00', 'agents', 'feature', 'cloud-agent', null, 'T-200', 'in_progress', 'success', '[{"name":"Read","cost_usd":"0.02","outcome":"success"}]'::jsonb),
  ('turn_0004', 'ses_0002', 'cursor', '2026-11-29T11:40:00.000Z'::timestamptz, 'grok-4.7', 8000, 2000, '6.50', 'agents', 'feature', 'cloud-agent', null, 'T-200', 'failed', 'failure', '[{"name":"Shell","cost_usd":"0.20","outcome":"failure"},{"name":"WebSearch","cost_usd":"0.04","outcome":"success"}]'::jsonb),
  ('turn_0005', 'ses_0003', 'cursor', '2026-11-29T13:00:00.000Z'::timestamptz, 'composer-2', 400, 80, '0.75', 'ide', 'bugfix', null, 'tab-flicker', 'T-300', 'in_progress', 'success', '[{"name":"Grep","cost_usd":"0.01","outcome":"success"}]'::jsonb),
  ('turn_0006', 'ses_0003', 'cursor', '2026-11-29T13:25:00.000Z'::timestamptz, 'composer-2', 900, 150, '1.50', 'ide', 'bugfix', null, 'tab-flicker', 'T-300', 'in_progress', 'success', '[{"name":"Shell","cost_usd":"0.03","outcome":"success"}]'::jsonb),
  ('turn_0007', 'ses_0004', 'cursor', '2026-11-29T15:00:00.000Z'::timestamptz, 'gpt-5.3-codex', 1200, 200, '2.00', 'ide', 'bugfix', null, 'login-loop', 'T-400', 'in_progress', 'success', '[{"name":"Read","cost_usd":"0.01","outcome":"success"}]'::jsonb),
  ('turn_0008', 'ses_0004', 'cursor', '2026-11-29T15:30:00.000Z'::timestamptz, 'gpt-5.3-codex', 3000, 700, '4.00', 'ide', 'bugfix', null, 'login-loop', 'T-400', 'failed', 'failure', '[{"name":"Shell","cost_usd":"0.10","outcome":"failure"}]'::jsonb),
  ('turn_0009', 'ses_0005', 'cursor', '2026-11-29T17:10:00.000Z'::timestamptz, 'composer-2', 300, 50, '0.40', 'platform', 'investigation', null, null, null, null, 'success', '[{"name":"Grep","cost_usd":"0.01","outcome":"success"}]'::jsonb);

insert into otel_session_run (session_id, business_id, started_at, model, cost_usd, team, outcome, turn_count, ticket_id, ticket_status)
values
  ('ses_0001', 'cursor', '2026-11-29T09:00:00.000Z'::timestamptz, 'grok-4.7', '4.00', 'platform', 'success', 2, 'T-100', 'done'),
  ('ses_0002', 'cursor', '2026-11-29T11:00:00.000Z'::timestamptz, 'grok-4.7', '9.50', 'agents', 'failure', 2, 'T-200', 'failed'),
  ('ses_0003', 'cursor', '2026-11-29T13:00:00.000Z'::timestamptz, 'composer-2', '2.25', 'ide', 'success', 2, 'T-300', 'in_progress'),
  ('ses_0004', 'cursor', '2026-11-29T15:00:00.000Z'::timestamptz, 'gpt-5.3-codex', '6.00', 'ide', 'failure', 2, 'T-400', 'failed'),
  ('ses_0005', 'cursor', '2026-11-29T17:10:00.000Z'::timestamptz, 'composer-2', '0.40', 'platform', 'success', 1, null, null);

commit;
