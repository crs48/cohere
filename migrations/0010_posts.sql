-- What people say about a question on Bluesky, or rather where. What they say stays there.
--
-- This only adds. For a few seconds after it has run, the server from before is still at work. It takes all the tables
-- at once, in the order in which everybody takes them, so that it hardly ever has to begin again.
lock table topics, questions, users, question_stats, votes in access exclusive mode;

create table if not exists posts (
  question_id text not null references questions (id) on delete cascade,
  -- Its address there: at://<who wrote it>/app.bsky.feed.post/<key>
  uri         text not null check (char_length(uri) <= 500),
  author      text not null,
  -- The post at the top of the thread, unless it is this one.
  root        text,
  -- One that several people have reported is held until an owner has looked at it, who can hide it for good.
  status      text not null default 'live' check (status in ('live', 'held', 'hidden')),
  -- An owner has looked at it, and it may stay, whoever else reports it.
  kept        boolean not null default false,
  -- Since when Bluesky has not shown it to everybody. A new one begins like this, and nobody hears of it until then.
  away_since  timestamptz default now(),
  -- When it is to be looked at again.
  look_at     timestamptz not null default now(),
  -- What its author says, and when Bluesky heard of it.
  posted_at   timestamptz not null,
  heard_at    timestamptz not null,
  primary key (question_id, uri),
  -- Whatever has been said below a post goes with it.
  foreign key (question_id, root) references posts (question_id, uri) on delete cascade
);
create index if not exists posts_order on posts (question_id, posted_at desc) where root is null;
create index if not exists posts_thread on posts (question_id, root, posted_at);
create index if not exists posts_uri on posts (uri);
create index if not exists posts_author on posts (author, heard_at);
create index if not exists posts_look on posts (look_at);

create table if not exists reports (
  question_id text not null,
  uri         text not null,
  user_id     bigint not null references users (id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (question_id, uri, user_id),
  foreign key (question_id, uri) references posts (question_id, uri) on delete cascade
);
create index if not exists reports_uri on reports (uri);
create index if not exists reports_user on reports (user_id);

-- Whoever an owner does not want to hear from here any more.
create table if not exists kept_out (
  did        text primary key,
  created_at timestamptz not null default now()
);

-- Up to when everything that was posted on Bluesky has been looked through. A server that starts goes on from there.
create table if not exists heard (
  id    boolean primary key default true check (id),
  until timestamptz not null
);

-- ---------------------------------------------------------------- how many there are

-- Those that everybody can see. It goes along with the tallies, so browsers hear at once that there is a new one.
alter table question_stats
  add column if not exists posts integer not null default 0 check (posts >= 0);

-- They are counted anew each time. If two of them come in at once, the second one waits here for the first, and only
-- then counts, because every statement in here looks at the tables as they are by then.
create or replace function recount_posts(question text) returns void language plpgsql as $$
declare
  there integer;
begin
  perform from question_stats where question_id = question for update;
  select count(*) into there
  from posts p left join posts top on top.question_id = p.question_id and top.uri = p.root
  where p.question_id = question and p.status = 'live' and p.away_since is null
    and (p.root is null or top.status = 'live' and top.away_since is null);
  update question_stats set posts = there where question_id = question and posts <> there;
end $$;

-- A long thread can go all at once, so this counts once for each statement and not for each post.
create or replace function count_posts() returns trigger language plpgsql as $$
declare
  touched text[];
  question text;
begin
  if tg_op = 'UPDATE' then
    select array_agg(distinct now.question_id) into touched
    from changed now join earlier before using (question_id, uri)
    where now.status <> before.status or (now.away_since is null) <> (before.away_since is null);
  else
    select array_agg(distinct question_id) into touched from changed where status = 'live' and away_since is null;
  end if;
  for question in select unnest(touched) order by 1 loop
    perform recount_posts(question);
  end loop;
  return null;
end $$;
create or replace trigger count_new_posts after insert on posts
  referencing new table as changed for each statement execute function count_posts();
create or replace trigger count_changed_posts after update on posts
  referencing old table as earlier new table as changed for each statement execute function count_posts();
create or replace trigger count_gone_posts after delete on posts
  referencing old table as changed for each statement execute function count_posts();

-- Emptying the whole table fires none of those.
create or replace function no_posts() returns trigger language plpgsql as $$
begin
  update question_stats set posts = 0 where posts > 0;
  return null;
end $$;
create or replace trigger no_posts after truncate on posts
  for each statement execute function no_posts();

create or replace function stamp_stats_change() returns trigger language plpgsql as $$
begin
  -- Nobody hears that somebody cares more than before, as long as the share that they get to see stays what it is.
  if (new.agree_care, new.disagree_care) is distinct from (old.agree_care, old.disagree_care)
    and (new.agree, new.pass, new.disagree, new.posts) = (old.agree, old.pass, old.disagree, old.posts)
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
