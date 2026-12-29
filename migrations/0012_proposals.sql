-- A proposal is a post on Bluesky. Like other posts, its words are only read from Bluesky.
-- A discussion may have many levels, but it always has one proposal at the top.
create table if not exists proposals (
  position     bigint generated always as identity,
  uri          text primary key check (char_length(uri) <= 500),
  author       text not null,
  cid          text,
  root         text references proposals(uri) on delete cascade,
  -- A quote starts another thread on Bluesky even though the proposal stays the same here.
  thread       text references proposals(uri) on delete cascade,
  parent       text,
  question_id  text references questions(id) on delete set null,
  status       text not null default 'live' check (status in ('live', 'held', 'hidden')),
  kept         boolean not null default false,
  posted_at    timestamptz not null,
  heard_at     timestamptz not null,
  away_since   timestamptz default now(),
  look_at      timestamptz not null default now(),
  likes        integer not null default 0,
  replies      integer not null default 0,
  check (root is null or (uri <> root and question_id is null))
);
create index if not exists proposals_by_author on proposals (author, heard_at);
create index if not exists proposals_by_thread on proposals (root, posted_at, uri);
create index if not exists proposals_by_quote on proposals (thread) where thread is not null;
create index if not exists proposals_by_question on proposals (question_id) where question_id is not null;
create index if not exists proposals_by_likes on proposals (likes desc, posted_at desc, position desc) where root is null;
create index if not exists proposals_by_replies on proposals (replies desc, posted_at desc, position desc) where root is null;
create index if not exists proposals_to_check on proposals (look_at);

create table if not exists proposal_reports (
  uri        text references proposals(uri) on delete cascade,
  user_id    bigint references users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (uri, user_id)
);
create index if not exists proposal_reports_by_user on proposal_reports (user_id);
