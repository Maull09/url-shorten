create table click_events (
  event_id uuid primary key,
  code text not null,
  occurred_at timestamptz not null
);

create index click_events_code_time on click_events (code, occurred_at desc);
