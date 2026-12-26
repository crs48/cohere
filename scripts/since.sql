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
  $$insert into questions (id, topic_id, body, author_id, created_at)
    values (%L, %L, %L, (select id from users where id = %L), %L)
    on conflict (id) do update set status = 'live', topic_id = excluded.topic_id, body = excluded.body,
      created_at = excluded.created_at where questions.status = 'review';$$,
  id, topic_id, body, author_id, created_at)
from questions where status = 'live' and created_at > timestamptz :'since' - interval '1 minute';

-- No browser keeps the comments. So those that somebody has written since then are only here, and those that they have
-- taken back, or that an owner has taken away, must not return.
select format('delete from comments where id <> all(%L::text[]);', coalesce(array_agg(id), '{}')) from comments;
select format(
  $$insert into comments (id, question_id, author_id, body, status, kept, created_at)
    select %L, q.id, u.id, %L, %L, %L, %L from questions q, users u where q.id = %L and u.id = %L
    on conflict (id) do update set status = excluded.status, kept = excluded.kept;$$,
  id, body, status, kept, created_at, question_id, author_id)
from comments
where created_at > timestamptz :'since' - interval '1 minute' or status <> 'live' or kept;
select format(
  $$insert into reports (comment_id, user_id, created_at)
    select c.id, u.id, %L from comments c, users u where c.id = %L and u.id = %L on conflict do nothing;$$,
  created_at, comment_id, user_id)
from reports where created_at > timestamptz :'since' - interval '1 minute';

\o
