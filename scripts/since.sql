-- What a copy of the database from an earlier moment has to hear of before the site uses it (see "Backups" in the
-- README). Run this in the old one with psql, and it writes a file for the copy. It begins a minute earlier, because
-- something can have been on its way just then.
\pset tuples_only
\pset format unaligned
\o since-then.sql

-- Whoever has deleted everything is back in the copy, with their name.
select format(
  $$delete from users where coalesce(key_hash, encode(sha256(convert_to(did || '#' || id, 'UTF8')), 'hex')) = any(%L);$$,
  array_agg(key_hash))
from forgotten;

-- Whoever has signed in for the first time would be somebody new to it. Their browser would then throw away what
-- they have answered. The rest about them comes from Bluesky.
select format(
  $$insert into users (id, did, agreed_at, agreed_to, private) overriding system value
    values (%L, %L, %L, %L, true) on conflict do nothing;$$,
  id, did, agreed_at, agreed_to)
from users where did is not null and created_at > timestamptz :'since' - interval '1 minute';

-- Questions that everybody has got to see since then are missing, or still wait. Browsers would send the answers to
-- them, hear that there is no such question, and forget them as well. The topic can be a new one, too, and the server
-- adds what else there is to say about it.
select format('insert into topics (id, name) values (%L, %L) on conflict do nothing;', id, name) from topics;
select format(
  $$insert into questions (id, topic_id, body, author_id, created_at, spicy, priority)
    values (%L, %L, %L, (select id from users where id = %L), %L, %L, %L)
    on conflict (id) do update set status = 'live', topic_id = excluded.topic_id, body = excluded.body,
      spicy = excluded.spicy, priority = excluded.priority, created_at = excluded.created_at
      where questions.status = 'review';$$,
  id, topic_id, body, author_id, created_at, spicy, priority)
from questions where status = 'live' and created_at > timestamptz :'since' - interval '1 minute';

-- The original may itself have been restored just now, or it may have been taken down.
select format(
  $$update questions set refines = (select id from questions where id = %L) where id = %L;$$,
  refines, id)
from questions where status = 'live' and refines is not null and created_at > timestamptz :'since' - interval '1 minute';

-- The server finds by itself what people have said on Bluesky, but it can only go back a day and a half. So whatever it
-- has found since then goes along, and it goes on from there. What they have deleted, or what an owner has taken away,
-- must not return, and neither must whoever an owner has kept out.
select format(
  $$delete from posts where question_id || ' ' || uri <> all(%L::text[]);$$,
  coalesce(array_agg(question_id || ' ' || uri), '{}'))
from posts;
select format(
  $$insert into posts (question_id, uri, author, root, status, kept, away_since, posted_at, heard_at)
    select q.id, %L, %L, %L, %L, %L, %L, %L, %L from questions q
    where q.id = %L and (%L is null or exists (select from posts where question_id = q.id and uri = %L))
    on conflict (question_id, uri) do update set status = excluded.status, kept = excluded.kept;$$,
  uri, author, root, status, kept, away_since, posted_at, heard_at, question_id, root, root)
from posts
where heard_at > timestamptz :'since' - interval '1 minute' or status <> 'live' or kept
order by root is not null, heard_at;
select format(
  $$insert into reports (question_id, uri, user_id, created_at)
    select p.question_id, p.uri, u.id, %L from posts p, users u
    where p.question_id = %L and p.uri = %L and u.id = %L on conflict do nothing;$$,
  created_at, question_id, uri, user_id)
from reports where created_at > timestamptz :'since' - interval '1 minute';
select format('insert into kept_out (did, created_at) values (%L, %L) on conflict do nothing;', did, created_at)
from kept_out;
select format(
  'insert into heard (until) values (%L) on conflict (id) do update set until = excluded.until;', until)
from heard;

\o
