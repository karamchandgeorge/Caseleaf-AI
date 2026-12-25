-- =============================================================================
-- Caseleaf AI — Fresh Database Setup (Supabase PostgreSQL + pgvector)
-- =============================================================================
-- Run this entire file once in your Supabase Dashboard -> SQL Editor.
-- It creates:
--   1. Required extensions (pgvector, pgcrypto)
--   2. Core tables for auth profiles, cases, membership, knowledge base,
--      versioning, OCR pages, hybrid search chunks, persistent jobs, chat,
--      verified citations, web snapshots, templates, and audit history
--   3. Full-text search and HNSW vector indexes
--   4. Row Level Security (RLS) policies enforcing strict case membership
--   5. Private storage buckets and storage RLS policies
--   6. Hybrid semantic + keyword retrieval RPC (match_evidence_chunks)
-- =============================================================================

create extension if not exists "pgcrypto";
create extension if not exists "vector";

-- -----------------------------------------------------------------------------
-- 1. User Profiles
-- -----------------------------------------------------------------------------
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  full_name text not null default '',
  role_label text not null default 'Advocate / Student',
  preferred_language text not null default 'en' check (preferred_language in ('en', 'hi', 'hinglish')),
  preferred_model text not null default 'gemini-helium',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Automatically create a profile row on sign-up
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email, full_name)
  values (
    new.id,
    coalesce(new.email, ''),
    coalesce(new.raw_user_meta_data ->> 'full_name', split_part(coalesce(new.email, 'user'), '@', 1))
  )
  on conflict (id) do update
    set email = excluded.email,
        updated_at = now();
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

-- -----------------------------------------------------------------------------
-- 2. Cases (Matters) & Strict Membership
-- -----------------------------------------------------------------------------
create table if not exists public.cases (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  matter_number text not null default '',
  jurisdiction text not null default 'India',
  court_or_forum text not null default '',
  summary text not null default '',
  status text not null default 'active' check (status in ('active', 'archived')),
  is_sample boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.case_members (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.cases(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  member_role text not null default 'member' check (member_role in ('owner', 'editor', 'viewer')),
  created_at timestamptz not null default now(),
  unique (case_id, user_id)
);

-- Helper: check case membership safely inside RLS policies
create or replace function public.is_case_member(target_case_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.case_members cm
    where cm.case_id = target_case_id
      and cm.user_id = auth.uid()
  );
$$;

create or replace function public.is_case_editor(target_case_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.case_members cm
    where cm.case_id = target_case_id
      and cm.user_id = auth.uid()
      and cm.member_role in ('owner', 'editor')
  );
$$;

-- Automatically register the case creator as owner in case_members
create or replace function public.handle_new_case_owner()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.case_members (case_id, user_id, member_role)
  values (new.id, new.owner_id, 'owner')
  on conflict (case_id, user_id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_case_created on public.cases;
create trigger on_case_created
  after insert on public.cases
  for each row execute procedure public.handle_new_case_owner();

-- -----------------------------------------------------------------------------
-- 3. Knowledge Base Collections, Sources & Versions
-- -----------------------------------------------------------------------------
create table if not exists public.collections (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.cases(id) on delete cascade,
  name text not null,
  description text not null default '',
  created_at timestamptz not null default now()
);

create table if not exists public.sources (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.cases(id) on delete cascade,
  collection_id uuid references public.collections(id) on delete set null,
  uploaded_by uuid not null references auth.users(id) on delete restrict,
  title text not null,
  original_filename text not null default '',
  storage_path text not null default '',
  source_kind text not null check (source_kind in (
    'pdf', 'scanned_pdf', 'docx', 'txt', 'md', 'spreadsheet',
    'image', 'pasted_text', 'web_page', 'audio', 'video'
  )),
  document_category text not null default 'case_record' check (document_category in (
    'agreement', 'legislation', 'judgment', 'case_record', 'correspondence', 'evidence'
  )),
  jurisdiction text not null default 'India',
  relevant_date date,
  mime_type text not null default 'application/octet-stream',
  byte_size bigint not null default 0,
  sha256_hash text not null default '',
  tags text[] not null default '{}',
  current_version int not null default 1,
  status text not null default 'queued' check (status in (
    'queued', 'processing', 'ocr_review', 'ready', 'failed', 'disabled'
  )),
  error_message text not null default '',
  page_count int not null default 0,
  has_uncertain_fields boolean not null default false,
  is_signed boolean, -- NULL = unknown/not verified; never inferred without proof
  is_deleted boolean not null default false,
  approved_for_answers boolean not null default true,
  source_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_sources_case_active on public.sources(case_id) where is_deleted = false;
create index if not exists idx_sources_sha256 on public.sources(case_id, sha256_hash);

create table if not exists public.source_versions (
  id uuid primary key default gen_random_uuid(),
  source_id uuid not null references public.sources(id) on delete cascade,
  case_id uuid not null references public.cases(id) on delete cascade,
  version_number int not null,
  storage_path text not null default '',
  sha256_hash text not null default '',
  change_note text not null default 'Initial upload',
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  unique (source_id, version_number)
);

-- -----------------------------------------------------------------------------
-- 4. Pages (Raw vs Cleaned Text, Offsets, Coordinates, OCR Review Flags)
-- -----------------------------------------------------------------------------
create table if not exists public.document_pages (
  id uuid primary key default gen_random_uuid(),
  source_id uuid not null references public.sources(id) on delete cascade,
  case_id uuid not null references public.cases(id) on delete cascade,
  version_number int not null default 1,
  page_number int not null,
  raw_text text not null default '',
  cleaned_text text not null default '',
  extraction_method text not null default 'native' check (extraction_method in (
    'native', 'gemini_vision', 'manual_correction', 'transcript', 'web_snapshot'
  )),
  quality_score numeric(4,3) not null default 1.0,
  suppressed_noise text[] not null default '{}',
  uncertain_flags jsonb not null default '[]'::jsonb,
  text_blocks jsonb not null default '[]'::jsonb, -- coordinates / offsets / timestamps
  needs_review boolean not null default false,
  created_at timestamptz not null default now(),
  unique (source_id, version_number, page_number)
);

-- -----------------------------------------------------------------------------
-- 5. Evidence Chunks (Hybrid Full-Text + Gemini Embeddings)
-- -----------------------------------------------------------------------------
create table if not exists public.evidence_chunks (
  id uuid primary key default gen_random_uuid(),
  source_id uuid not null references public.sources(id) on delete cascade,
  case_id uuid not null references public.cases(id) on delete cascade,
  page_id uuid references public.document_pages(id) on delete cascade,
  version_number int not null default 1,
  chunk_index int not null,
  page_number int not null default 1,
  section_heading text not null default '',
  clause_ref text not null default '',
  document_category text not null default 'case_record',
  jurisdiction text not null default 'India',
  relevant_date date,
  content text not null,
  raw_content text not null default '',
  start_offset int not null default 0,
  end_offset int not null default 0,
  timestamp_start_sec int,
  timestamp_end_sec int,
  bbox jsonb, -- optional normalized {x,y,w,h} for scanned PDF highlights
  fts tsvector generated always as (
    to_tsvector('english', coalesce(section_heading, '') || ' ' || coalesce(clause_ref, '') || ' ' || coalesce(content, ''))
  ) stored,
  -- Gemini embedding dimension (gemini-embedding-2 configurable; 768 default)
  embedding vector(768),
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create index if not exists idx_chunks_case_source on public.evidence_chunks(case_id, source_id) where is_active = true;
create index if not exists idx_chunks_fts on public.evidence_chunks using gin (fts);
create index if not exists idx_chunks_embedding_hnsw on public.evidence_chunks
  using hnsw (embedding vector_cosine_ops) with (m = 16, ef_construction = 64);

-- -----------------------------------------------------------------------------
-- 6. Persistent Resumable Ingestion Jobs
-- -----------------------------------------------------------------------------
create table if not exists public.ingestion_jobs (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.cases(id) on delete cascade,
  source_id uuid not null references public.sources(id) on delete cascade,
  stage text not null default 'queued' check (stage in (
    'queued', 'extracting', 'vision_ocr', 'chunking', 'embedding', 'ready', 'failed', 'cancelled'
  )),
  progress_pct int not null default 0 check (progress_pct between 0 and 100),
  batch_cursor int not null default 0,
  total_items int not null default 0,
  attempts int not null default 0,
  max_attempts int not null default 3,
  last_error text not null default '',
  locked_until timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- -----------------------------------------------------------------------------
-- 7. Conversations, Messages, Verified Citations & Saved Answers
-- -----------------------------------------------------------------------------
create table if not exists public.conversations (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.cases(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null default 'New Research',
  selected_source_ids uuid[] not null default '{}',
  language text not null default 'en' check (language in ('en', 'hi', 'hinglish')),
  mode text not null default 'gemini' check (mode in ('gemini', 'local_search')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  case_id uuid not null references public.cases(id) on delete cascade,
  role text not null check (role in ('user', 'assistant', 'system')),
  content text not null,
  model_used text not null default '',
  retrieval_mode text not null default 'gemini',
  tool_preset text not null default 'chat',
  gaps jsonb not null default '[]'::jsonb,
  contrary_notes jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.citations (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null references public.messages(id) on delete cascade,
  case_id uuid not null references public.cases(id) on delete cascade,
  evidence_chunk_id uuid references public.evidence_chunks(id) on delete set null,
  source_id uuid references public.sources(id) on delete set null,
  source_version int not null default 1,
  citation_index int not null,
  claim_text text not null,
  claim_category text not null default 'finding' check (claim_category in (
    'allegation', 'finding', 'obligation', 'optional_service', 'target', 'proposal', 'uncertain'
  )),
  exact_quote text not null,
  page_number int not null default 1,
  timestamp_start_sec int,
  bbox jsonb,
  precision_level text not null default 'exact_text' check (precision_level in (
    'exact_text', 'normalized_match', 'region_only', 'page_only', 'timestamp'
  )),
  verified boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.saved_answers (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.cases(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  message_id uuid references public.messages(id) on delete set null,
  title text not null,
  content text not null,
  citations jsonb not null default '[]'::jsonb,
  tags text[] not null default '{}',
  created_at timestamptz not null default now()
);

-- -----------------------------------------------------------------------------
-- 8. Authorised Website Sources & Snapshots
-- -----------------------------------------------------------------------------
create table if not exists public.web_sources (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.cases(id) on delete cascade,
  source_id uuid references public.sources(id) on delete set null,
  url text not null,
  title text not null default '',
  refresh_interval_hours int not null default 168,
  last_fetched_at timestamptz,
  approval_status text not null default 'pending' check (approval_status in ('pending', 'approved', 'rejected')),
  content_hash text not null default '',
  created_at timestamptz not null default now()
);

create table if not exists public.web_snapshots (
  id uuid primary key default gen_random_uuid(),
  web_source_id uuid not null references public.web_sources(id) on delete cascade,
  case_id uuid not null references public.cases(id) on delete cascade,
  content_text text not null,
  content_hash text not null,
  diff_summary text not null default '',
  fetched_at timestamptz not null default now()
);

-- -----------------------------------------------------------------------------
-- 9. Custom Templates & Minimal Audit Trail (Never stores secrets or full docs)
-- -----------------------------------------------------------------------------
create table if not exists public.custom_templates (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  case_id uuid references public.cases(id) on delete cascade,
  title text not null,
  description text not null default '',
  prompt_body text not null,
  category text not null default 'review',
  created_at timestamptz not null default now()
);

create table if not exists public.audit_events (
  id uuid primary key default gen_random_uuid(),
  case_id uuid references public.cases(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  action text not null,
  entity_type text not null,
  entity_id text not null default '',
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

-- -----------------------------------------------------------------------------
-- 10. Hybrid Retrieval Function (Vector + Full-Text with Permission Pre-Filter)
-- -----------------------------------------------------------------------------
create or replace function public.match_evidence_chunks(
  query_case_id uuid,
  query_text text,
  query_embedding vector(768) default null,
  filter_source_ids uuid[] default null,
  filter_jurisdiction text default null,
  filter_date_from date default null,
  filter_date_to date default null,
  match_count int default 14
)
returns table (
  id uuid,
  source_id uuid,
  source_title text,
  version_number int,
  page_number int,
  section_heading text,
  clause_ref text,
  document_category text,
  content text,
  start_offset int,
  end_offset int,
  timestamp_start_sec int,
  bbox jsonb,
  semantic_score float,
  keyword_score float,
  combined_score float
)
language sql
stable
security invoker
as $$
  with allowed_chunks as (
    select
      c.id,
      c.source_id,
      s.title as source_title,
      c.version_number,
      c.page_number,
      c.section_heading,
      c.clause_ref,
      c.document_category,
      c.content,
      c.start_offset,
      c.end_offset,
      c.timestamp_start_sec,
      c.bbox,
      c.embedding,
      c.fts
    from public.evidence_chunks c
    join public.sources s on s.id = c.source_id
    where c.case_id = query_case_id
      and public.is_case_member(query_case_id)
      and c.is_active = true
      and s.is_deleted = false
      and s.approved_for_answers = true
      and s.status in ('ready', 'ocr_review')
      and (filter_source_ids is null or array_length(filter_source_ids, 1) is null or c.source_id = any(filter_source_ids))
      and (filter_jurisdiction is null or filter_jurisdiction = '' or lower(c.jurisdiction) = lower(filter_jurisdiction))
      and (filter_date_from is null or c.relevant_date is null or c.relevant_date >= filter_date_from)
      and (filter_date_to is null or c.relevant_date is null or c.relevant_date <= filter_date_to)
  ),
  scored as (
    select
      ac.id,
      ac.source_id,
      ac.source_title,
      ac.version_number,
      ac.page_number,
      ac.section_heading,
      ac.clause_ref,
      ac.document_category,
      ac.content,
      ac.start_offset,
      ac.end_offset,
      ac.timestamp_start_sec,
      ac.bbox,
      case
        when query_embedding is not null and ac.embedding is not null
          then 1 - (ac.embedding <=> query_embedding)
        else 0.0
      end::float as semantic_score,
      case
        when coalesce(trim(query_text), '') <> ''
          then ts_rank_cd(ac.fts, plainto_tsquery('english', query_text))
        else 0.0
      end::float as keyword_score
    from allowed_chunks ac
  )
  select
    id, source_id, source_title, version_number, page_number,
    section_heading, clause_ref, document_category, content,
    start_offset, end_offset, timestamp_start_sec, bbox,
    semantic_score, keyword_score,
    (semantic_score * 0.65 + least(keyword_score, 1.0) * 0.35)::float as combined_score
  from scored
  order by combined_score desc
  limit least(greatest(match_count, 1), 40);
$$;

-- -----------------------------------------------------------------------------
-- 11. Row Level Security (RLS) on Every Table
-- -----------------------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.cases enable row level security;
alter table public.case_members enable row level security;
alter table public.collections enable row level security;
alter table public.sources enable row level security;
alter table public.source_versions enable row level security;
alter table public.document_pages enable row level security;
alter table public.evidence_chunks enable row level security;
alter table public.ingestion_jobs enable row level security;
alter table public.conversations enable row level security;
alter table public.messages enable row level security;
alter table public.citations enable row level security;
alter table public.saved_answers enable row level security;
alter table public.web_sources enable row level security;
alter table public.web_snapshots enable row level security;
alter table public.custom_templates enable row level security;
alter table public.audit_events enable row level security;

-- Profiles
create policy "profiles_select_own" on public.profiles for select using (id = auth.uid());
create policy "profiles_update_own" on public.profiles for update using (id = auth.uid());

-- Cases
create policy "cases_select_member" on public.cases for select using (public.is_case_member(id));
create policy "cases_insert_owner" on public.cases for insert with check (owner_id = auth.uid());
create policy "cases_update_editor" on public.cases for update using (public.is_case_editor(id));
create policy "cases_delete_owner" on public.cases for delete using (owner_id = auth.uid());

-- Case members
create policy "case_members_select_member" on public.case_members for select using (public.is_case_member(case_id));
create policy "case_members_manage_owner" on public.case_members for all using (
  exists (select 1 from public.cases c where c.id = case_id and c.owner_id = auth.uid())
);

-- Collections, Sources, Versions, Pages, Chunks, Jobs
create policy "collections_all_member" on public.collections for all using (public.is_case_member(case_id)) with check (public.is_case_editor(case_id));
create policy "sources_select_member" on public.sources for select using (public.is_case_member(case_id));
create policy "sources_insert_editor" on public.sources for insert with check (public.is_case_editor(case_id) and uploaded_by = auth.uid());
create policy "sources_update_editor" on public.sources for update using (public.is_case_editor(case_id));
create policy "sources_delete_editor" on public.sources for delete using (public.is_case_editor(case_id));

create policy "source_versions_all_member" on public.source_versions for all using (public.is_case_member(case_id)) with check (public.is_case_editor(case_id));
create policy "document_pages_all_member" on public.document_pages for all using (public.is_case_member(case_id)) with check (public.is_case_editor(case_id));
create policy "evidence_chunks_all_member" on public.evidence_chunks for all using (public.is_case_member(case_id)) with check (public.is_case_editor(case_id));
create policy "ingestion_jobs_all_member" on public.ingestion_jobs for all using (public.is_case_member(case_id)) with check (public.is_case_editor(case_id));

-- Conversations, Messages, Citations, Saved Answers
create policy "conversations_member" on public.conversations for all using (public.is_case_member(case_id) and user_id = auth.uid()) with check (public.is_case_member(case_id) and user_id = auth.uid());
create policy "messages_member" on public.messages for all using (public.is_case_member(case_id)) with check (public.is_case_member(case_id));
create policy "citations_member" on public.citations for all using (public.is_case_member(case_id)) with check (public.is_case_member(case_id));
create policy "saved_answers_member" on public.saved_answers for all using (public.is_case_member(case_id) and user_id = auth.uid()) with check (public.is_case_member(case_id) and user_id = auth.uid());

-- Web sources & snapshots
create policy "web_sources_member" on public.web_sources for all using (public.is_case_member(case_id)) with check (public.is_case_editor(case_id));
create policy "web_snapshots_member" on public.web_snapshots for all using (public.is_case_member(case_id)) with check (public.is_case_editor(case_id));

-- Templates & Audit
create policy "custom_templates_own" on public.custom_templates for all using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "audit_events_select_member" on public.audit_events for select using (user_id = auth.uid() or (case_id is not null and public.is_case_member(case_id)));
create policy "audit_events_insert_own" on public.audit_events for insert with check (user_id = auth.uid());

-- -----------------------------------------------------------------------------
-- 12. Private Storage Buckets & Membership Policies
-- -----------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit)
values
  ('case-documents', 'case-documents', false, 52428800),
  ('web-snapshots', 'web-snapshots', false, 10485760),
  ('exports', 'exports', false, 26214400)
on conflict (id) do update set public = false;

-- Path convention: {case_id}/{source_id}/{filename}
create policy "storage_case_docs_select" on storage.objects
  for select using (
    bucket_id in ('case-documents', 'web-snapshots', 'exports')
    and (storage.foldername(name))[1] is not null
    and public.is_case_member(((storage.foldername(name))[1])::uuid)
  );

create policy "storage_case_docs_insert" on storage.objects
  for insert with check (
    bucket_id in ('case-documents', 'web-snapshots', 'exports')
    and (storage.foldername(name))[1] is not null
    and public.is_case_editor(((storage.foldername(name))[1])::uuid)
  );

create policy "storage_case_docs_delete" on storage.objects
  for delete using (
    bucket_id in ('case-documents', 'web-snapshots', 'exports')
    and (storage.foldername(name))[1] is not null
    and public.is_case_editor(((storage.foldername(name))[1])::uuid)
  );
