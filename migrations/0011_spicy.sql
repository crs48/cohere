-- A question can be spicy without making the rest of its topic spicy.
alter table questions add column if not exists spicy boolean not null default false;
