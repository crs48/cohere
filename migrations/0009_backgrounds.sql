-- What there is to know about a question: what it is about, where the idea comes from, what speaks for either side,
-- and where to read more (see shared/background.ts).
--
-- It has a table of its own, because it is ten times as long as the question, and browsers fetch it later.

create table if not exists backgrounds (
  question_id text primary key references questions (id) on delete cascade,
  -- None if there is no background any more. The row has to stay, so that browsers hear of it.
  body        jsonb,
  changed_xid xid8 not null default pg_current_xact_id()
);
create index if not exists backgrounds_changes on backgrounds (changed_xid);

create or replace trigger stamp before insert or update on backgrounds
  for each row execute function stamp_change();
