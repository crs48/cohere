-- A retry after a lost reply must find the same post. Only the request number and its Bluesky key are needed.
create table if not exists proposal_requests (
  user_id bigint not null references users (id) on delete cascade,
  request_id uuid not null,
  rkey text not null,
  created_at timestamptz not null default now(),
  primary key (user_id, request_id)
);
create index if not exists proposal_requests_age on proposal_requests (created_at);

-- Each source gets at most one acknowledgement about a particular decision. Publication never waits for Bluesky.
create table if not exists proposal_notices (
  uri text primary key references proposals (uri) on delete cascade,
  cid text not null,
  question_id text not null references questions (id) on delete cascade,
  rkey text not null unique,
  created_at timestamptz not null default now(),
  attempts integer not null default 0,
  due timestamptz default now()
);
create index if not exists proposal_notices_due on proposal_notices (due) where due is not null;
