-- A change in feed order leaves the question, its publication date and its answers in place.
alter table questions add column if not exists priority text not null default 'medium'
  check (priority in ('high', 'medium', 'low'));
