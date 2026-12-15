-- v267: persistent, private CRM transport v1. Install after migration 010.
-- No catalog contents are changed during migration. Archived catalog rows retain
-- their primary keys so user-state foreign keys never cascade on a CRM removal.
begin;
alter table public.novels add column if not exists crm_active boolean not null default true;
alter table public.chapters add column if not exists crm_active boolean not null default true;
alter table public.novels add column if not exists crm_source_visible boolean;
-- NULL on existing rows means the earlier CRM value is unknown. The first
-- import must not unhide a novel already hidden in the application.

create schema if not exists crm_transport;
revoke all on schema crm_transport from public, anon, authenticated;
grant usage on schema crm_transport to service_role;
create table if not exists crm_transport.state (
  singleton boolean primary key default true check(singleton),
  revision text,
  registry_ready boolean not null default false,
  counts jsonb
);
insert into crm_transport.state(singleton,revision)
values(true,(select case when max(crm_snapshot_id)>0 then 'legacy-'||max(crm_snapshot_id)::text end from public.novels))
on conflict(singleton) do nothing;
create table if not exists crm_transport.registry (
  collection text not null check(collection in ('novels','chapters','fox')),
  id text not null,
  sha text not null check(sha ~ '^[0-9a-f]{64}$'),
  raw_json text not null,
  normal jsonb not null,
  normal_hash text not null,
  primary key(collection,id)
);
create table if not exists crm_transport.sessions (
  id text primary key,
  owner text not null,
  client_run_id text not null,
  start_hash text not null,
  mode text not null check(mode in ('full','delta')),
  base_revision text,
  counts jsonb not null,
  validate_only boolean not null,
  status text not null default 'open' check(status in ('open','sealed','committed','validated','aborted')),
  manifest_page_count integer,
  record_page_count integer,
  commit_hash text,
  result jsonb,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now()+interval '60 minutes',
  unique(owner,client_run_id)
);
create index if not exists crm_transport_sessions_expiry on crm_transport.sessions(expires_at);
create table if not exists crm_transport.pages (
  session_id text not null references crm_transport.sessions(id) on delete cascade,
  kind text not null check(kind in ('manifest','records')),
  page_index integer not null check(page_index>=0),
  page_count integer not null check(page_count>0 and page_index<page_count),
  body_hash text not null,
  response jsonb not null,
  primary key(session_id,kind,page_index)
);
create table if not exists crm_transport.manifest (
  session_id text not null references crm_transport.sessions(id) on delete cascade,
  collection text not null check(collection in ('novels','chapters','fox')),
  id text not null,
  sha text not null check(sha ~ '^[0-9a-f]{64}$'),
  need boolean not null,
  raw_json text,
  normal jsonb,
  normal_hash text,
  primary key(session_id,collection,id)
);
create index if not exists crm_transport_manifest_need on crm_transport.manifest(session_id,need);
revoke all on all tables in schema crm_transport from public, anon, authenticated;
grant select,insert,update,delete on all tables in schema crm_transport to service_role;

create or replace function crm_transport.reject(p_code integer,p_error text)
returns void language plpgsql security invoker set search_path='' as $$
begin
  raise exception using errcode='PT'||p_code::text,message=p_error;
end; $$;

create or replace function crm_transport.counts_for(p_session text)
returns jsonb language sql stable security invoker set search_path='' as $$
  select jsonb_build_object('novels',count(*) filter(where collection='novels'),
     'chapters',count(*) filter(where collection='chapters'),'fox',count(*) filter(where collection='fox'))
  from crm_transport.manifest where session_id=p_session
$$;
create or replace function crm_transport.apply_catalog(
  p_novels jsonb,
  p_chapters jsonb,
  p_fox jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_snapshot bigint := pg_catalog.txid_current();
  v_novels integer := 0;
  v_chapters integer := 0;
  v_fox integer := 0;
  v_deleted_chapters integer := 0;
  v_deleted_current_chapters integer := 0;
  v_deleted_novels integer := 0;
  v_deleted_fox integer := 0;
begin
  if jsonb_typeof(p_novels) <> 'array'
     or jsonb_typeof(p_chapters) <> 'array'
     or jsonb_typeof(p_fox) <> 'array' then
    raise exception 'snapshot arguments must be JSON arrays';
  end if;
  if jsonb_array_length(p_novels) = 0 then
    raise exception 'refusing to apply an empty novels snapshot';
  end if;

  if exists (select 1 from pg_catalog.jsonb_array_elements(p_chapters) as row(j)
     where coalesce(jsonb_typeof(j->'free_access'),'missing') <> 'boolean'
        or coalesce(jsonb_typeof(j->'traveler_access'),'missing') <> 'boolean'
        or coalesce(jsonb_typeof(j->'keeper_access'),'missing') <> 'boolean'
        or coalesce(jsonb_typeof(j->'is_extra'),'missing') <> 'boolean') then
    raise exception 'schema 20 requires explicit boolean access flags';
  end if;

  perform pg_catalog.set_config('lock_timeout', '5s', true);
  perform pg_catalog.set_config('statement_timeout', '60s', true);
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('zefirki:catalog_snapshot', 0)
  );

  create temporary table snapshot_novels on commit drop as
  select * from pg_catalog.jsonb_to_recordset(p_novels) as x(
    novel_id bigint, code text, novel_short text, title_ru text, title_en text,
    title_original text, original_language text, post_icons text, status text,
    access_model text, schedule_mode text, early_access_mode text,
    release_year integer, author_original text, author_latin text,
    author_cyrillic text, author_translated text, cover_url text,
    description text, top_description text, bottom_description text,
    miniapp_tags jsonb, tags_tg_catalog text, tags_app_catalog jsonb,
    miniapp_visible boolean, total_chapters integer, translated_chapters integer,
    free_chapters integer, subscriber_chapters integer, keeper_chapters integer,
    early_access_chapters integer, release_free_count integer,
    premium_lead_weeks integer, premium_count integer,
    keeper_extra_chapters integer, traveler_access_through text,
    keeper_access_through text, progress_percent double precision,
    source_url_novelupdates text, source_url_official text,
    source_chapter_url text, telegram_post_url text, boosty_url text,
    boosty_premium_url text, telegraph_catalog_url text,
    publication_model text, main_chapters integer, free_limit integer, traveler_limit integer,
    keeper_limit integer, free_access_through text, translated_original_chapters integer
  );

  create unique index snapshot_novels_pk on snapshot_novels(novel_id);

  -- Archive, never cascade-delete reading history/bookmarks/progress.
  update public.chapters c set crm_active=false,crm_snapshot_id=0,
    free_access=false,traveler_access=false,keeper_access=false,
    traveler_access_source=null,keeper_access_source=null
  where c.crm_active and not exists (select 1 from snapshot_novels s where s.novel_id=c.novel_id);
  get diagnostics v_deleted_chapters = row_count;
  update public.novels n set crm_active=false,crm_snapshot_id=0,code=null
  where n.crm_active and not exists (select 1 from snapshot_novels s where s.novel_id=n.novel_id);
  get diagnostics v_deleted_novels = row_count;
  -- Clear only changed codes, allowing code swaps and reuse after archival.
  update public.novels n set code=null from snapshot_novels s
  where n.novel_id=s.novel_id and n.code is not null and n.code is distinct from s.code;

  insert into public.novels (
    novel_id, code, novel_short, title_ru, title_en, title_original,
    original_language, post_icons, status, access_model, schedule_mode,
    early_access_mode, release_year, author_original, author_latin,
    author_cyrillic, author_translated, cover_url, description,
    top_description, bottom_description, miniapp_tags, tags_tg_catalog,
    tags_app_catalog, miniapp_visible, total_chapters, translated_chapters,
    free_chapters, subscriber_chapters, keeper_chapters,
    early_access_chapters, release_free_count, premium_lead_weeks,
    premium_count, keeper_extra_chapters, traveler_access_through,
    keeper_access_through, progress_percent, source_url_novelupdates,
    source_url_official, source_chapter_url, telegram_post_url, boosty_url,
    boosty_premium_url, telegraph_catalog_url,
    publication_model, main_chapters, free_limit, traveler_limit, keeper_limit, free_access_through, translated_original_chapters, crm_snapshot_id, crm_active, crm_source_visible
  )
  select
    novel_id, code, novel_short, title_ru, title_en, title_original,
    original_language, post_icons, status, access_model, schedule_mode,
    early_access_mode, release_year, author_original, author_latin,
    author_cyrillic, author_translated, cover_url, description,
    top_description, bottom_description, miniapp_tags, tags_tg_catalog,
    tags_app_catalog, coalesce(miniapp_visible, true),
    coalesce(total_chapters, 0), coalesce(translated_chapters, 0),
    coalesce(free_chapters, 0), coalesce(subscriber_chapters, 0),
    coalesce(keeper_chapters, 0), coalesce(early_access_chapters, 0),
    coalesce(release_free_count, 0), coalesce(premium_lead_weeks, 0),
    coalesce(premium_count, 0), coalesce(keeper_extra_chapters, 0),
    traveler_access_through, keeper_access_through,
    coalesce(progress_percent, 0), source_url_novelupdates,
    source_url_official, source_chapter_url, telegram_post_url, boosty_url,
    boosty_premium_url, telegraph_catalog_url,
    publication_model, main_chapters, free_limit, traveler_limit, keeper_limit, free_access_through, translated_original_chapters, v_snapshot, true, coalesce(miniapp_visible,true)
  from snapshot_novels
  on conflict (novel_id) do update set
    code=excluded.code, novel_short=excluded.novel_short, title_ru=excluded.title_ru,
    title_en=excluded.title_en, title_original=excluded.title_original,
    original_language=excluded.original_language, post_icons=excluded.post_icons,
    status=excluded.status, access_model=excluded.access_model,
    schedule_mode=excluded.schedule_mode, early_access_mode=excluded.early_access_mode,
    release_year=excluded.release_year, author_original=excluded.author_original,
    author_latin=excluded.author_latin, author_cyrillic=excluded.author_cyrillic,
    author_translated=excluded.author_translated, cover_url=excluded.cover_url,
    description=excluded.description, top_description=excluded.top_description,
    bottom_description=excluded.bottom_description, miniapp_tags=excluded.miniapp_tags,
    tags_tg_catalog=excluded.tags_tg_catalog, tags_app_catalog=excluded.tags_app_catalog,
    miniapp_visible=case when public.novels.crm_source_visible is null
      then public.novels.miniapp_visible and excluded.miniapp_visible
      when public.novels.crm_source_visible is distinct from excluded.crm_source_visible
      then excluded.miniapp_visible else public.novels.miniapp_visible end,
    crm_source_visible=excluded.crm_source_visible, crm_active=true, total_chapters=excluded.total_chapters,
    translated_chapters=excluded.translated_chapters, free_chapters=excluded.free_chapters,
    subscriber_chapters=excluded.subscriber_chapters, keeper_chapters=excluded.keeper_chapters,
    early_access_chapters=excluded.early_access_chapters,
    release_free_count=excluded.release_free_count,
    premium_lead_weeks=excluded.premium_lead_weeks, premium_count=excluded.premium_count,
    keeper_extra_chapters=excluded.keeper_extra_chapters,
    traveler_access_through=excluded.traveler_access_through,
    keeper_access_through=excluded.keeper_access_through,
    progress_percent=excluded.progress_percent,
    source_url_novelupdates=excluded.source_url_novelupdates,
    source_url_official=excluded.source_url_official,
    source_chapter_url=excluded.source_chapter_url,
    telegram_post_url=excluded.telegram_post_url, boosty_url=excluded.boosty_url,
    boosty_premium_url=excluded.boosty_premium_url,
    telegraph_catalog_url=excluded.telegraph_catalog_url,
    publication_model=excluded.publication_model,
    main_chapters=excluded.main_chapters,
    free_limit=excluded.free_limit,
    traveler_limit=excluded.traveler_limit,
    keeper_limit=excluded.keeper_limit,
    free_access_through=excluded.free_access_through,
    translated_original_chapters=excluded.translated_original_chapters,
    crm_snapshot_id=excluded.crm_snapshot_id
  where not public.novels.crm_active or public.novels.crm_snapshot_id=0
    or row(public.novels.code,public.novels.novel_short,public.novels.title_ru,public.novels.title_en,public.novels.title_original,public.novels.original_language,public.novels.post_icons,public.novels.status,public.novels.access_model,public.novels.schedule_mode,public.novels.early_access_mode,public.novels.release_year,public.novels.author_original,public.novels.author_latin,public.novels.author_cyrillic,public.novels.author_translated,public.novels.cover_url,public.novels.description,public.novels.top_description,public.novels.bottom_description,public.novels.miniapp_tags,public.novels.tags_tg_catalog,public.novels.tags_app_catalog,public.novels.crm_source_visible,public.novels.total_chapters,public.novels.translated_chapters,public.novels.free_chapters,public.novels.subscriber_chapters,public.novels.keeper_chapters,public.novels.early_access_chapters,public.novels.release_free_count,public.novels.premium_lead_weeks,public.novels.premium_count,public.novels.keeper_extra_chapters,public.novels.traveler_access_through,public.novels.keeper_access_through,public.novels.progress_percent,public.novels.source_url_novelupdates,public.novels.source_url_official,public.novels.source_chapter_url,public.novels.telegram_post_url,public.novels.boosty_url,public.novels.boosty_premium_url,public.novels.telegraph_catalog_url,public.novels.publication_model,public.novels.main_chapters,public.novels.free_limit,public.novels.traveler_limit,public.novels.keeper_limit,public.novels.free_access_through,public.novels.translated_original_chapters)
       is distinct from row(excluded.code,excluded.novel_short,excluded.title_ru,excluded.title_en,excluded.title_original,excluded.original_language,excluded.post_icons,excluded.status,excluded.access_model,excluded.schedule_mode,excluded.early_access_mode,excluded.release_year,excluded.author_original,excluded.author_latin,excluded.author_cyrillic,excluded.author_translated,excluded.cover_url,excluded.description,excluded.top_description,excluded.bottom_description,excluded.miniapp_tags,excluded.tags_tg_catalog,excluded.tags_app_catalog,excluded.crm_source_visible,excluded.total_chapters,excluded.translated_chapters,excluded.free_chapters,excluded.subscriber_chapters,excluded.keeper_chapters,excluded.early_access_chapters,excluded.release_free_count,excluded.premium_lead_weeks,excluded.premium_count,excluded.keeper_extra_chapters,excluded.traveler_access_through,excluded.keeper_access_through,excluded.progress_percent,excluded.source_url_novelupdates,excluded.source_url_official,excluded.source_chapter_url,excluded.telegram_post_url,excluded.boosty_url,excluded.boosty_premium_url,excluded.telegraph_catalog_url,excluded.publication_model,excluded.main_chapters,excluded.free_limit,excluded.traveler_limit,excluded.keeper_limit,excluded.free_access_through,excluded.translated_original_chapters);
  get diagnostics v_novels = row_count;

  create temporary table snapshot_chapters on commit drop as
  select * from pg_catalog.jsonb_to_recordset(p_chapters) as x(
    chapter_id text, novel_id bigint, volume_no integer, volume_title text,
    chapter_no integer, source_chapter_no text, part_no integer,
    chapter_title text, planned_translation_date date, translation_date date,
    free_release_date date, premium_release_date date, is_extra boolean, free_access boolean,
    main_release_date date, early_access_release_date date, prepared_platforms text,
    scheduled_platforms text, publishing_platforms text,
    telegraph_premium_url text, telegraph_premium_code text,
    telegraph_free_url text, telegraph_free_code text,
    traveler_access boolean, traveler_access_source text,
    keeper_access boolean, keeper_access_order integer,
    keeper_access_source text, qa_status boolean
  );
  create unique index snapshot_chapters_pk on snapshot_chapters(chapter_id);

  insert into public.chapters (
    chapter_id, novel_id, volume_no, volume_title, chapter_no,
    source_chapter_no, part_no, chapter_title, planned_translation_date,
    translation_date, free_release_date, premium_release_date,
    prepared_platforms, scheduled_platforms, publishing_platforms,
    telegraph_premium_url, telegraph_premium_code, telegraph_free_url,
    telegraph_free_code, traveler_access, traveler_access_source,
    keeper_access, keeper_access_order, keeper_access_source, qa_status, is_extra,
    free_access, main_release_date, early_access_release_date, crm_snapshot_id, crm_active
  )
  select
    chapter_id, novel_id, volume_no, volume_title, coalesce(chapter_no, 0),
    source_chapter_no, part_no, chapter_title, planned_translation_date,
    translation_date, free_release_date, premium_release_date,
    prepared_platforms, scheduled_platforms, publishing_platforms,
    telegraph_premium_url, telegraph_premium_code, telegraph_free_url,
    telegraph_free_code, traveler_access, traveler_access_source,
    keeper_access, keeper_access_order, keeper_access_source,
    coalesce(qa_status, false),
    is_extra, free_access, main_release_date, early_access_release_date,
    (select n.crm_snapshot_id from public.novels n where n.novel_id=snapshot_chapters.novel_id), true
  from snapshot_chapters
  on conflict (chapter_id) do update set
    novel_id=excluded.novel_id, volume_no=excluded.volume_no,
    volume_title=excluded.volume_title, chapter_no=excluded.chapter_no,
    source_chapter_no=excluded.source_chapter_no, part_no=excluded.part_no,
    chapter_title=excluded.chapter_title,
    planned_translation_date=excluded.planned_translation_date,
    translation_date=excluded.translation_date,
    free_release_date=excluded.free_release_date,
    premium_release_date=excluded.premium_release_date,
    prepared_platforms=excluded.prepared_platforms,
    scheduled_platforms=excluded.scheduled_platforms,
    publishing_platforms=excluded.publishing_platforms,
    telegraph_premium_url=excluded.telegraph_premium_url,
    telegraph_premium_code=excluded.telegraph_premium_code,
    telegraph_free_url=excluded.telegraph_free_url,
    telegraph_free_code=excluded.telegraph_free_code,
    traveler_access=excluded.traveler_access,
    traveler_access_source=excluded.traveler_access_source,
    keeper_access=excluded.keeper_access,
    keeper_access_order=excluded.keeper_access_order,
    keeper_access_source=excluded.keeper_access_source,
    qa_status=excluded.qa_status,
    is_extra=excluded.is_extra,
    free_access=excluded.free_access, main_release_date=excluded.main_release_date,
    early_access_release_date=excluded.early_access_release_date, crm_snapshot_id=excluded.crm_snapshot_id, crm_active=true
  where not public.chapters.crm_active
    or row(public.chapters.novel_id,public.chapters.volume_no,public.chapters.volume_title,public.chapters.chapter_no,public.chapters.source_chapter_no,public.chapters.part_no,public.chapters.chapter_title,public.chapters.planned_translation_date,public.chapters.translation_date,public.chapters.free_release_date,public.chapters.premium_release_date,public.chapters.prepared_platforms,public.chapters.scheduled_platforms,public.chapters.publishing_platforms,public.chapters.telegraph_premium_url,public.chapters.telegraph_premium_code,public.chapters.telegraph_free_url,public.chapters.telegraph_free_code,public.chapters.traveler_access,public.chapters.traveler_access_source,public.chapters.keeper_access,public.chapters.keeper_access_order,public.chapters.keeper_access_source,public.chapters.qa_status,public.chapters.is_extra,public.chapters.free_access,public.chapters.main_release_date,public.chapters.early_access_release_date,public.chapters.crm_snapshot_id)
       is distinct from row(excluded.novel_id,excluded.volume_no,excluded.volume_title,excluded.chapter_no,excluded.source_chapter_no,excluded.part_no,excluded.chapter_title,excluded.planned_translation_date,excluded.translation_date,excluded.free_release_date,excluded.premium_release_date,excluded.prepared_platforms,excluded.scheduled_platforms,excluded.publishing_platforms,excluded.telegraph_premium_url,excluded.telegraph_premium_code,excluded.telegraph_free_url,excluded.telegraph_free_code,excluded.traveler_access,excluded.traveler_access_source,excluded.keeper_access,excluded.keeper_access_order,excluded.keeper_access_source,excluded.qa_status,excluded.is_extra,excluded.free_access,excluded.main_release_date,excluded.early_access_release_date,excluded.crm_snapshot_id);
  get diagnostics v_chapters = row_count;

  update public.chapters c set crm_active=false,crm_snapshot_id=0,
      free_access=false,traveler_access=false,keeper_access=false,
      traveler_access_source=null,keeper_access_source=null
  where c.crm_active and not exists (select 1 from snapshot_chapters s where s.chapter_id=c.chapter_id);
  get diagnostics v_deleted_current_chapters = row_count;
  v_deleted_chapters := v_deleted_chapters + v_deleted_current_chapters;

  create temporary table snapshot_fox on commit drop as
  select * from pg_catalog.jsonb_to_recordset(p_fox) as x(name text, url text);
  create unique index snapshot_fox_pk on snapshot_fox(name);
  insert into public.fox(name, url)
  select name, url from snapshot_fox
  on conflict (name) do update set url=excluded.url where public.fox.url is distinct from excluded.url;
  get diagnostics v_fox = row_count;

  delete from public.fox f
  where not exists (select 1 from snapshot_fox s where s.name = f.name);
  get diagnostics v_deleted_fox = row_count;

  return pg_catalog.jsonb_build_object(
    'novels_upserted', v_novels,
    'chapters_upserted', v_chapters,
    'fox_upserted', v_fox,
    'stale_chapters_deleted', v_deleted_chapters,
    'stale_novels_deleted', v_deleted_novels,
    'stale_fox_deleted', v_deleted_fox
  );
end;
$$;

-- Legacy writer participates in the same revision lock. It cannot create a
-- misleading delta registry; any successful legacy write invalidates it.
create or replace function public.apply_catalog_snapshot_v20(p_novels jsonb,p_chapters jsonb,p_fox jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare answer jsonb;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('zefirki:catalog_snapshot',0));
  answer:=crm_transport.apply_catalog(p_novels,p_chapters,p_fox);
  update crm_transport.state set revision='legacy-'||pg_catalog.txid_current()::text,
    registry_ready=false,counts=null where singleton;
  delete from crm_transport.registry;
  return answer;
end; $$;
revoke execute on function public.apply_catalog_snapshot_v20(jsonb,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.apply_catalog_snapshot_v20(jsonb,jsonb,jsonb) to service_role;

create or replace function public.crm_sync_transport_v1(p_action text,p_owner text,p_payload jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  s crm_transport.sessions%rowtype;
  st crm_transport.state%rowtype;
  prior crm_transport.pages%rowtype;
  sid text:=p_payload->>'session_id';
  fingerprint text:=p_payload->>'_body_hash';
  pc integer; pi integer; accepted integer; requested integer; uploaded integer;
  needed jsonb; reply jsonb; mode_value text; revision_value text;
  entries jsonb; actual_counts jsonb; v_novels jsonb; v_chapters jsonb; v_fox jsonb;
  prune_limit double precision; existing_n bigint; existing_c bigint; removed_n bigint; removed_c bigint;
  input_total bigint; stored_total bigint; stage_count bigint;
begin
  if p_owner is null or p_owner !~ '^[0-9a-f]{64}$' then perform crm_transport.reject(403,'invalid_owner'); end if;
  -- Short transaction on each batch, and same lock as legacy catalog writer.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('zefirki:catalog_snapshot',0));
  select * into st from crm_transport.state where singleton;
  if p_action='start' then
    delete from crm_transport.sessions where expires_at<now();
    select * into s from crm_transport.sessions where owner=p_owner and client_run_id=p_payload->>'client_run_id';
    if found then
      if s.start_hash is distinct from fingerprint then perform crm_transport.reject(409,'start_body_conflict'); end if;
      return jsonb_build_object('ok',true,'session_id',s.id,'mode',s.mode,'base_revision',s.base_revision);
    end if;
    if p_payload->>'source'<>'Translation CRM' or p_payload->>'protocol_version'<>'1'
       or p_payload->>'schema_version'<>'20' or (p_payload->>'full_snapshot')::boolean is not true
       or (p_payload->'counts'->>'novels')::integer<1 then perform crm_transport.reject(422,'invalid_start'); end if;
    mode_value:='full';
    if p_payload->>'mode'='auto' and st.registry_ready and st.revision is not null then
      select count(*) into stored_total from crm_transport.registry;
      input_total:=coalesce((st.counts->>'novels')::bigint,0)+coalesce((st.counts->>'chapters')::bigint,0)+coalesce((st.counts->>'fox')::bigint,0);
      if stored_total=input_total and input_total>0 and
         st.counts=jsonb_build_object('novels',(select count(*) from crm_transport.registry where collection='novels'),
         'chapters',(select count(*) from crm_transport.registry where collection='chapters'),
         'fox',(select count(*) from crm_transport.registry where collection='fox')) then mode_value:='delta'; end if;
    end if;
    sid:=pg_catalog.gen_random_uuid()::text;
    insert into crm_transport.sessions(id,owner,client_run_id,start_hash,mode,base_revision,counts,validate_only)
    values(sid,p_owner,p_payload->>'client_run_id',fingerprint,mode_value,st.revision,p_payload->'counts',(p_payload->>'validate_only')::boolean);
    return jsonb_build_object('ok',true,'session_id',sid,'mode',mode_value,'base_revision',st.revision);
  end if;

  select * into s from crm_transport.sessions where id=sid and owner=p_owner for update;
  if not found then perform crm_transport.reject(404,'session_not_found'); end if;
  if s.expires_at<now() then perform crm_transport.reject(410,'session_expired'); end if;
  if p_action='abort' then
    if s.status in ('open','sealed') then
      update crm_transport.sessions set status='aborted',expires_at=now()+interval '7 days' where id=sid;
      delete from crm_transport.manifest where session_id=sid;
    end if;
    return jsonb_build_object('ok',true);
  end if;
  if p_action in ('manifest','records') then
    pc:=(p_payload->>'page_count')::integer; pi:=(p_payload->>'page_index')::integer;
    select * into prior from crm_transport.pages where session_id=sid and kind=p_action and page_index=pi;
    if found then
      if prior.body_hash is distinct from fingerprint then perform crm_transport.reject(409,'page_body_conflict'); end if;
      return prior.response;
    end if;
  end if;
  if p_action in ('prepare','finish') and s.status in ('committed','validated') then
    if s.commit_hash is distinct from fingerprint then perform crm_transport.reject(409,'commit_body_conflict'); end if;
    return s.result;
  end if;
  if s.status='aborted' then perform crm_transport.reject(409,'session_aborted'); end if;
  if st.revision is distinct from s.base_revision then perform crm_transport.reject(409,'base_revision_conflict'); end if;
  if p_action in ('manifest','records') then
    if s.status<>'open' then perform crm_transport.reject(409,'session_sealed'); end if;
    if pc<1 or pi<0 or pi>=pc or jsonb_typeof(p_payload->'entries')<>'array' then perform crm_transport.reject(422,'invalid_page'); end if;
    entries:=p_payload->'entries'; accepted:=jsonb_array_length(entries);
    if accepted<1 then perform crm_transport.reject(422,'empty_page'); end if;
    if p_action='manifest' then
      if s.manifest_page_count is not null and s.manifest_page_count<>pc then perform crm_transport.reject(409,'manifest_page_count_conflict'); end if;
      if exists(select 1 from jsonb_array_elements(entries) e join crm_transport.manifest m
         on m.session_id=sid and m.collection=e->>'collection' and m.id=e->>'id')
        or (select count(distinct (e->>'collection',e->>'id')) from jsonb_array_elements(entries) e)<>accepted
      then perform crm_transport.reject(422,'duplicate_manifest_key'); end if;
      with incoming as (
        select e->>'collection' as collection,e->>'id' as id,e->>'sha256' as sha,(ord-1)::integer as idx
        from jsonb_array_elements(entries) with ordinality as x(e,ord)
      ), chosen as (
        select i.*,
          (s.mode='full' or r.id is null or r.sha<>i.sha or r.raw_json is null or r.normal is null
           or pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(r.raw_json,'UTF8')),'hex')<>r.sha
           or case i.collection
             when 'novels' then not exists(select 1 from public.novels n where n.novel_id::text=i.id and n.crm_active and n.crm_snapshot_id>0)
             when 'chapters' then not exists(select 1 from public.chapters c where c.chapter_id=i.id and c.crm_active and c.crm_snapshot_id>0)
             when 'fox' then not exists(select 1 from public.fox f where f.name=r.normal->>'name')
             else true end) as need
        from incoming i left join crm_transport.registry r on r.collection=i.collection and r.id=i.id
      ), inserted as (
        insert into crm_transport.manifest(session_id,collection,id,sha,need)
        select sid,collection,id,sha,need from chosen returning collection,id,need
      )
      select coalesce(jsonb_agg(c.idx order by c.idx) filter(where i.need),'[]'::jsonb) into needed
      from inserted i join chosen c using(collection,id);
      actual_counts:=crm_transport.counts_for(sid);
      if exists(select 1 from jsonb_each_text(actual_counts) as x(k,v) where v::bigint>(s.counts->>k)::bigint)
        then perform crm_transport.reject(422,'manifest_counts_exceeded'); end if;
      update crm_transport.sessions set manifest_page_count=pc where id=sid;
      reply:=jsonb_build_object('ok',true,'session_id',sid,'page_index',pi,'accepted',accepted,'need_indices',needed);
    else
      if s.manifest_page_count is null or
         (select count(*) from crm_transport.pages where session_id=sid and kind='manifest')<>s.manifest_page_count
         or crm_transport.counts_for(sid)<>s.counts then perform crm_transport.reject(422,'manifest_incomplete'); end if;
      if s.record_page_count is not null and s.record_page_count<>pc then perform crm_transport.reject(409,'record_page_count_conflict'); end if;
      if (select count(distinct (e->>'collection',e->>'id')) from jsonb_array_elements(entries) e)<>accepted
        or exists(select 1 from jsonb_array_elements(entries) e left join crm_transport.manifest m
         on m.session_id=sid and m.collection=e->>'collection' and m.id=e->>'id'
         where m.id is null or not m.need or m.raw_json is not null or m.sha<>e->>'sha256'
         or pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(e->>'json','UTF8')),'hex')<>m.sha)
        then perform crm_transport.reject(422,'record_not_requested_or_hash_mismatch'); end if;
      update crm_transport.manifest m set raw_json=e->>'json'
       from jsonb_array_elements(entries) e where m.session_id=sid and m.collection=e->>'collection' and m.id=e->>'id';
      update crm_transport.sessions set record_page_count=pc where id=sid;
      reply:=jsonb_build_object('ok',true,'session_id',sid,'page_index',pi,'accepted',accepted);
    end if;
    insert into crm_transport.pages(session_id,kind,page_index,page_count,body_hash,response)
       values(sid,p_action,pi,pc,fingerprint,reply);
    update crm_transport.sessions set expires_at=now()+interval '60 minutes' where id=sid;
    return reply;
  end if;

  if p_action='prepare' then
    if s.status='sealed' then
      if s.commit_hash is distinct from fingerprint then perform crm_transport.reject(409,'commit_body_conflict'); end if;
      return jsonb_build_object('ok',true,'status','sealed','session_id',sid);
    end if;
    if s.status<>'open' then perform crm_transport.reject(409,'session_not_open'); end if;
    if p_payload->>'base_revision' is distinct from s.base_revision then perform crm_transport.reject(409,'base_revision_conflict'); end if;
    if s.counts<>p_payload->'counts' or crm_transport.counts_for(sid)<>s.counts
       or s.manifest_page_count is distinct from (p_payload->>'manifest_pages')::integer
       or (select count(*) from crm_transport.pages where session_id=sid and kind='manifest')<>s.manifest_page_count
       or coalesce(s.record_page_count,0)<>(p_payload->>'record_pages')::integer
       or (select count(*) from crm_transport.pages where session_id=sid and kind='records')<>coalesce(s.record_page_count,0)
      then perform crm_transport.reject(422,'incomplete_pages_or_counts'); end if;
    select count(*) filter(where need),count(*) filter(where raw_json is not null) into requested,uploaded
      from crm_transport.manifest where session_id=sid;
    if requested<>uploaded or uploaded<>(p_payload->>'uploaded_records')::integer
        or exists(select 1 from crm_transport.manifest m left join crm_transport.registry r
           on r.collection=m.collection and r.id=m.id
           where m.session_id=sid and not m.need and (r.id is null or r.sha<>m.sha))
      then perform crm_transport.reject(422,'missing_requested_records'); end if;
    update crm_transport.sessions set status='sealed',commit_hash=fingerprint,expires_at=now()+interval '60 minutes' where id=sid;
    return jsonb_build_object('ok',true,'status','sealed','session_id',sid);
  end if;

  if s.status<>'sealed' or s.commit_hash is distinct from fingerprint then perform crm_transport.reject(409,'commit_not_prepared'); end if;
  if p_action='read' then
    -- Limit every database read by encoded byte budget as well as row count.
    with batch as (
       select m.collection,m.id,m.sha,m.need,
         case when m.need then m.raw_json else r.raw_json end as raw_json,
         case when m.need then null else r.normal_hash end as normal_hash
       from crm_transport.manifest m left join crm_transport.registry r on r.collection=m.collection and r.id=m.id
       where m.session_id=sid order by m.collection,m.id
       offset (p_payload->>'offset')::integer limit 128
    ), limited as (
       select *,row_number() over(order by collection,id) as pos,
       sum(octet_length(raw_json)+256) over(order by collection,id) as running_bytes from batch
    )
    select coalesce(jsonb_agg(jsonb_build_object('collection',collection,'id',id,'sha256',sha,'json',raw_json,'normal_hash',normal_hash) order by collection,id),'[]'::jsonb)
      into entries from limited where running_bytes<=524288 or pos=1;
    return jsonb_build_object('ok',true,'entries',entries);
  elsif p_action='stage_normal' then
    entries:=p_payload->'entries';
    if exists(select 1 from jsonb_array_elements(entries) e left join crm_transport.manifest m
       on m.session_id=sid and m.collection=e->>'collection' and m.id=e->>'id'
       where m.id is null or (m.normal is not null and (m.normal_hash<>e->>'normal_hash' or m.normal<>e->'normal')))
       then perform crm_transport.reject(409,'normalized_record_conflict'); end if;
    update crm_transport.manifest m set normal=e->'normal',normal_hash=e->>'normal_hash'
      from jsonb_array_elements(entries) e where m.session_id=sid and m.collection=e->>'collection' and m.id=e->>'id';
    return jsonb_build_object('ok',true);
  elsif p_action='finish' then
    if exists(select 1 from crm_transport.manifest m left join crm_transport.registry r
       on r.collection=m.collection and r.id=m.id where m.session_id=sid
       and ((m.need and (m.normal is null or m.raw_json is null)) or
       (not m.need and (r.id is null or r.sha<>m.sha or r.normal is null)))) then
       perform crm_transport.reject(422,'normalization_incomplete');
    end if;
    -- Guard accidental mass deletion under the same lock as publication.
    prune_limit:=greatest(0,least(.95,(p_payload->>'prune_limit')::double precision));
    select count(*),count(*) filter(where not exists(select 1 from crm_transport.manifest m
      where m.session_id=sid and m.collection='novels' and m.id=n.novel_id::text))
      into existing_n,removed_n from public.novels n where n.crm_active;
    select count(*),count(*) filter(where not exists(select 1 from crm_transport.manifest m
      where m.session_id=sid and m.collection='chapters' and m.id=c.chapter_id))
      into existing_c,removed_c from public.chapters c where c.crm_active;
    if (existing_n>=5 and removed_n::double precision/existing_n>prune_limit)
       or (existing_c>=20 and removed_c::double precision/existing_c>prune_limit) then
      perform crm_transport.reject(409,'suspicious_full_snapshot_prune'); end if;
    if s.validate_only then
       reply:=jsonb_build_object('ok',true,'session_id',sid,'status','validated','revision',null,'counts',s.counts);
       update crm_transport.sessions set status='validated',result=reply,expires_at=now()+interval '7 days' where id=sid;
       delete from crm_transport.manifest where session_id=sid;
       return reply;
    end if;
    select coalesce(jsonb_agg(coalesce(m.normal,r.normal)) filter(where m.collection='novels'),'[]'::jsonb),
       coalesce(jsonb_agg(coalesce(m.normal,r.normal)) filter(where m.collection='chapters'),'[]'::jsonb),
       coalesce(jsonb_agg(coalesce(m.normal,r.normal)) filter(where m.collection='fox'),'[]'::jsonb)
       into v_novels,v_chapters,v_fox
    from crm_transport.manifest m left join crm_transport.registry r on r.collection=m.collection and r.id=m.id where m.session_id=sid;
    perform crm_transport.apply_catalog(v_novels,v_chapters,v_fox);
    insert into crm_transport.registry(collection,id,sha,raw_json,normal,normal_hash)
      select m.collection,m.id,m.sha,coalesce(m.raw_json,r.raw_json),coalesce(m.normal,r.normal),coalesce(m.normal_hash,r.normal_hash)
      from crm_transport.manifest m left join crm_transport.registry r on r.collection=m.collection and r.id=m.id
      where m.session_id=sid
      on conflict(collection,id) do update set sha=excluded.sha,raw_json=excluded.raw_json,normal=excluded.normal,normal_hash=excluded.normal_hash
      where row(crm_transport.registry.sha,crm_transport.registry.raw_json,crm_transport.registry.normal_hash)
         is distinct from row(excluded.sha,excluded.raw_json,excluded.normal_hash);
    delete from crm_transport.registry r where not exists(select 1 from crm_transport.manifest m
      where m.session_id=sid and m.collection=r.collection and m.id=r.id);
    revision_value:='r-'||pg_catalog.txid_current()::text;
    update crm_transport.state set revision=revision_value,registry_ready=true,counts=s.counts where singleton;
    reply:=jsonb_build_object('ok',true,'session_id',sid,'status','committed','revision',revision_value,'counts',s.counts);
    update crm_transport.sessions set status='committed',result=reply,expires_at=now()+interval '7 days' where id=sid;
    insert into public.sync_runs(source,schema_version,status,started_at,finished_at,novels_count,chapters_count,fox_count)
      values('Translation CRM',20,'ok',s.created_at,now(),(s.counts->>'novels')::integer,(s.counts->>'chapters')::integer,(s.counts->>'fox')::integer);
    delete from crm_transport.manifest where session_id=sid;
    return reply;
  end if;
  perform crm_transport.reject(404,'unknown_action');
  return null;
exception when others then
  -- Exception block rolls back ALL writes made by this RPC before returning
  -- a safe error envelope. Never expose database diagnostic values to CRM.
  if sqlstate ~ '^PT[0-9]{3}$' then
    return jsonb_build_object('ok',false,'status_code',substring(sqlstate from 3)::integer,'error',sqlerrm);
  end if;
  return jsonb_build_object('ok',false,'status_code',500,'error','transport_transaction_failed');
end; $$;

create or replace function public.crm_sync_transport_status_v1()
returns jsonb language sql stable security invoker set search_path='' as $$
  select jsonb_build_object('protocol_version',1,'ready',
    exists(select 1 from crm_transport.state where singleton)
    and pg_catalog.to_regprocedure('public.crm_sync_transport_v1(text,text,jsonb)') is not null)
$$;
revoke execute on all functions in schema crm_transport from public,anon,authenticated;
grant execute on all functions in schema crm_transport to service_role;
revoke execute on function public.crm_sync_transport_v1(text,text,jsonb),public.crm_sync_transport_status_v1() from public,anon,authenticated;
grant execute on function public.crm_sync_transport_v1(text,text,jsonb),public.crm_sync_transport_status_v1() to service_role;
commit;
notify pgrst,'reload schema';
