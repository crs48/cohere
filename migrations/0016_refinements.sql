-- The two statements keep their own answers even if a post disappears or the original is taken down.
alter table questions add column if not exists refines text references questions (id) on delete set null
  check (refines <> id);
create index if not exists questions_refines on questions (refines) where refines is not null;
