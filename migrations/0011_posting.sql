-- Writing posts on Bluesky from here, for whoever has said yes to that over there.
--
-- This only adds. For a few seconds after it has run, the server from before is still at work, and it knows nothing of
-- these tables. It takes the others in the order in which everybody takes them, so that it hardly ever has to begin again.
lock table topics, questions, users, question_stats, votes in access exclusive mode;

-- The yes that somebody has given at Bluesky: one for each person, whichever browser they use. What it takes to use it
-- is sealed with a key that is not in the database (POSTING_KEY), so a copy of this table alone lets nobody post.
--
-- It does not go away by itself when its person does: it has to be given back to Bluesky first. Whoever deletes their
-- account, takes it back or signs out everywhere does that, and the server looks for those that nobody has a session
-- for any more.
create table if not exists posting (
  did        text primary key check (char_length(did) <= 2048),
  sealed     bytea not null,
  -- One server at a time writes for somebody: which one, and until when at most. Another one waits for it.
  busy       text,
  busy_until timestamptz,
  kept_at    timestamptz not null default now()
);

-- Who is on their way to Bluesky to say yes, sealed in the same way. What they come back with fits one of these, once.
-- It says in the open whose it is, so that it can go when they do.
create table if not exists posting_asks (
  state      text primary key check (char_length(state) <= 500),
  did        text check (char_length(did) <= 2048),
  sealed     bytea not null,
  created_at timestamptz not null default now()
);
create index if not exists posting_asks_age on posting_asks (created_at);

-- What has been written from here. The browser makes up a key for each post, and here is which post on Bluesky belongs
-- to it. That is written down before the post is, so that whatever is sent a second time can never become a second
-- post. It also says how many somebody has written lately, on every server and after a restart. What a post says is
-- not in here: like any other, that comes from Bluesky, and is gone when its author deletes it there.
create table if not exists written (
  did        text not null references users (did) on delete cascade,
  key        text not null check (char_length(key) between 16 and 64),
  -- The last part of the post's address, chosen here.
  rkey       text not null check (char_length(rkey) <= 20),
  -- Bluesky's name for what it says. Null until its author's server has said that it is there.
  cid        text,
  -- The post that its thread here begins with, if it is an answer.
  root       text,
  created_at timestamptz not null default now(),
  primary key (did, key)
);
create index if not exists written_age on written (created_at);
