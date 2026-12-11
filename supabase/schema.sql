-- Run once in the Supabase SQL editor. The app stores everything in one table.
create table if not exists docs (
  collection text not null,
  id         text not null,
  date       text,
  data       jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (collection, id)
);
create index if not exists docs_collection_date on docs (collection, date);
-- Only the server (service role key) reads/writes; no public access.
alter table docs enable row level security;
