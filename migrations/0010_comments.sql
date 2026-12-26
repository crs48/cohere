-- What people have to say about a question, besides agreeing and disagreeing.
--
-- This only adds. For a few seconds after it has run, the server from before is still at work. It takes all the tables
-- at once, in the order in which everybody takes them, so that it hardly ever has to begin again.
lock table topics, questions, users, question_stats, votes in access exclusive mode;

create table if not exists comments (
  -- The browser makes it up, so that one that is sent twice is only there once.
  id          text primary key check (id ~ '^[A-Za-z0-9]{12,32}$'),
  question_id text not null references questions (id) on delete cascade,
  -- Whoever deletes everything takes their comments along.
  author_id   bigint not null references users (id) on delete cascade,
  body        text not null check (char_length(body) between 1 and 500),
  -- One that several people have reported is held until an owner has looked at it, who can hide it for good.
  status      text not null default 'live' check (status in ('live', 'held', 'hidden')),
  -- An owner has looked at it, and it may stay, whoever else reports it.
  kept        boolean not null default false,
  created_at  timestamptz not null default now()
);
create index if not exists comments_question on comments (question_id, created_at desc);
create index if not exists comments_author on comments (author_id);

create table if not exists reports (
  comment_id text not null references comments (id) on delete cascade,
  user_id    bigint not null references users (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (comment_id, user_id)
);
create index if not exists reports_user on reports (user_id);

-- ---------------------------------------------------------------- how many there are

-- Those that everybody can see. It goes along with the tallies, so browsers hear at once that there is a new one.
alter table question_stats
  add column if not exists comments integer not null default 0 check (comments >= 0);

-- They are counted anew each time. If two people write at once, the second one waits here for the first, and only then
-- counts, because every statement in here looks at the tables as they are by then.
create or replace function recount_comments(question text) returns void language plpgsql as $$
declare
  there integer;
begin
  perform from question_stats where question_id = question for update;
  select count(*) into there
  from comments c join users u on u.id = c.author_id
  where c.question_id = question and c.status = 'live' and u.gone_at is null;
  update question_stats set comments = there where question_id = question and comments <> there;
end $$;

create or replace function count_comment() returns trigger language plpgsql as $$
begin
  perform recount_comments(case when tg_op = 'DELETE' then old.question_id else new.question_id end);
  return null;
end $$;
create or replace trigger count_comment after insert or update of status or delete on comments
  for each row execute function count_comment();

-- Emptying the whole table fires none of those.
create or replace function no_comments() returns trigger language plpgsql as $$
begin
  update question_stats set comments = 0 where comments > 0;
  return null;
end $$;
create or replace trigger no_comments after truncate on comments
  for each statement execute function no_comments();

-- Whoever is gone from Bluesky is gone here as well, with what they have written, until they come back.
create or replace function recount_theirs() returns trigger language plpgsql as $$
declare
  question text;
begin
  for question in
    select distinct question_id from comments where author_id = new.id and status = 'live' order by question_id
  loop
    perform recount_comments(question);
  end loop;
  return null;
end $$;
create or replace trigger recount_theirs after update of gone_at on users
  for each row when ((old.gone_at is null) <> (new.gone_at is null)) execute function recount_theirs();

create or replace function stamp_stats_change() returns trigger language plpgsql as $$
begin
  -- Nobody hears that somebody cares more than before, as long as the share that they get to see stays what it is.
  if (new.agree_care, new.disagree_care) is distinct from (old.agree_care, old.disagree_care)
    and (new.agree, new.pass, new.disagree, new.comments) = (old.agree, old.pass, old.disagree, old.comments)
    and care_share(new.agree_care, new.agree) is not distinct from care_share(old.agree_care, old.agree)
    and care_share(new.disagree_care, new.disagree) is not distinct from care_share(old.disagree_care, old.disagree)
  then
    return new;
  end if;
  new.changed_xid := pg_current_xact_id();
  new.rev := new.rev + 1;
  -- Once the last answer to a question is gone, it is no longer trending either.
  if new.agree + new.pass + new.disagree = 0 then
    new.heat := null;
  end if;
  return new;
end $$;
