-- Mira on Supabase Postgres with pgvector.
-- NOT wired into the running prototype: the app stores the same rows and the same
-- 1536-dimension vectors in one JSON file and runs the same cosine top-5 query in
-- Node (server/brain.js). This file is the schema that query maps onto.
create extension if not exists vector;

create table if not exists people (
  id text primary key,
  name text not null,
  aliases text[] not null default '{}'
);

create table if not exists memories (
  id text primary key,
  type text not null check (type in ('conversation', 'idea', 'commitment', 'moment')),
  text_original text not null,
  text_en text,
  people text[] not null default '{}',
  places text[] not null default '{}',
  topics text[] not null default '{}',
  event_date timestamptz,
  deadline timestamptz,
  owner text,
  recipient text,
  status text,
  needs_check boolean not null default false,
  uncertain_words text[] not null default '{}',
  created_at timestamptz not null default now(),
  embedding vector(1536)
);

create index if not exists memories_embedding_idx on memories using hnsw (embedding vector_cosine_ops);

create table if not exists reminders (
  id text primary key,
  memory_id text references memories (id) on delete cascade,
  remind_at timestamptz not null,
  delivered boolean not null default false
);

-- Recall: cosine top 5 on query_en versus text_en, filtered by person and date.
create or replace function match_memories(query vector(1536), person text default null, from_ts timestamptz default null, to_ts timestamptz default null)
returns table (id text, text_original text, text_en text, created_at timestamptz, similarity float)
language sql stable as $$
  select m.id, m.text_original, m.text_en, m.created_at, 1 - (m.embedding <=> query) as similarity
  from memories m
  where m.embedding is not null
    and (person is null or person = any (m.people))
    and (from_ts is null or coalesce(m.event_date, m.created_at) >= from_ts)
    and (to_ts is null or coalesce(m.event_date, m.created_at) < to_ts)
  order by m.embedding <=> query
  limit 5;
$$;
