begin;
create schema schnauzer_private;
revoke all on schema schnauzer_private from public, anon, authenticated;
grant usage on schema schnauzer_private to authenticated;

create table public.dogs (
 id uuid primary key default gen_random_uuid(),
 owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
 name text not null default 'Мой шнауцер' check(length(name) between 1 and 60),
 breed text not null default 'Цвергшнауцер' check(length(breed)<=60),
 birthday date,
 photo text not null default '' check(length(photo)<=750000 and (photo='' or photo like 'data:image/jpeg;base64,%')),
 currency text not null default 'BYN' check(currency in ('BYN','EUR','PLN','USD','RUB')),
 version bigint not null default 1,
 created_by uuid default auth.uid(),
 updated_by uuid default auth.uid(),
 updated_at timestamptz not null default now()
);
create index dogs_owner_id_idx on public.dogs(owner_id);
create table public.dog_members (
 dog_id uuid not null references public.dogs(id) on delete cascade,
 user_id uuid not null references auth.users(id) on delete cascade,
 joined_at timestamptz not null default now(),
 primary key(dog_id,user_id)
);
create index dog_members_user_id_idx on public.dog_members(user_id,dog_id);
create table schnauzer_private.invites (
 token_hash bytea primary key,
 dog_id uuid not null references public.dogs(id) on delete cascade,
 expires_at timestamptz not null,
 created_by uuid not null,
 used_at timestamptz
);
create index invites_dog_id_idx on schnauzer_private.invites(dog_id);
alter table schnauzer_private.invites enable row level security;

create function schnauzer_private.can_access(p_dog uuid) returns boolean language sql stable security definer set search_path='' as $$
 select auth.uid() is not null and (exists(select 1 from public.dogs where id=p_dog and owner_id=auth.uid()) or exists(select 1 from public.dog_members where dog_id=p_dog and user_id=auth.uid()))
$$;
create function schnauzer_private.is_owner(p_dog uuid) returns boolean language sql stable security definer set search_path='' as $$
 select auth.uid() is not null and exists(select 1 from public.dogs where id=p_dog and owner_id=auth.uid())
$$;
revoke all on function schnauzer_private.can_access(uuid), schnauzer_private.is_owner(uuid) from public,anon,authenticated;
grant execute on function schnauzer_private.can_access(uuid), schnauzer_private.is_owner(uuid) to authenticated;

alter table public.dogs enable row level security;
alter table public.dog_members enable row level security;
revoke all on public.dogs,public.dog_members from public,anon,authenticated;
grant select on public.dogs,public.dog_members to authenticated;
grant insert(name,breed,birthday,photo,currency) on public.dogs to authenticated;
grant update(name,breed,birthday,photo,currency) on public.dogs to authenticated;
grant delete on public.dog_members to authenticated;
create policy dogs_select on public.dogs for select to authenticated using (owner_id=(select auth.uid()) or schnauzer_private.can_access(id));
create policy dogs_insert on public.dogs for insert to authenticated with check(owner_id=(select auth.uid()));
create policy dogs_update on public.dogs for update to authenticated using (schnauzer_private.can_access(id)) with check(schnauzer_private.can_access(id));
create policy members_select on public.dog_members for select to authenticated using(schnauzer_private.can_access(dog_id));
create policy members_remove on public.dog_members for delete to authenticated using(schnauzer_private.is_owner(dog_id) or user_id=(select auth.uid()));

create function schnauzer_private.issue_invite(p_dog uuid) returns text language plpgsql security definer set search_path='' as $$
declare token text;
begin
 if auth.uid() is null or not schnauzer_private.is_owner(p_dog) then raise exception 'Owner required' using errcode='42501'; end if;
 token:=replace(gen_random_uuid()::text,'-','')||replace(gen_random_uuid()::text,'-','');
 update schnauzer_private.invites set used_at=now() where dog_id=p_dog and used_at is null;
 insert into schnauzer_private.invites(token_hash,dog_id,expires_at,created_by) values(sha256(convert_to(token,'UTF8')),p_dog,now()+interval '24 hours',auth.uid());
 return token;
end $$;
create function schnauzer_private.use_invite(p_token text) returns uuid language plpgsql security definer set search_path='' as $$
declare target uuid;
begin
 if auth.uid() is null then raise exception 'Sign in required' using errcode='42501'; end if;
 if p_token !~ '^[a-f0-9]{64}$' then raise exception 'Invalid invitation'; end if;
 update schnauzer_private.invites set used_at=now() where token_hash=sha256(convert_to(p_token,'UTF8')) and expires_at>now() and used_at is null returning dog_id into target;
 if target is null then raise exception 'Invalid or expired invitation'; end if;
 if schnauzer_private.is_owner(target) then raise exception 'Already owner'; end if;
 insert into public.dog_members(dog_id,user_id) values(target,auth.uid()) on conflict do nothing;
 return target;
end $$;
revoke all on function schnauzer_private.issue_invite(uuid),schnauzer_private.use_invite(text) from public,anon,authenticated;
grant execute on function schnauzer_private.issue_invite(uuid),schnauzer_private.use_invite(text) to authenticated;
create function public.create_dog_invite(dog uuid) returns text language sql security invoker set search_path='' as $$select schnauzer_private.issue_invite(dog)$$;
create function public.join_dog(invite text) returns uuid language sql security invoker set search_path='' as $$select schnauzer_private.use_invite(invite)$$;
revoke all on function public.create_dog_invite(uuid),public.join_dog(text) from public,anon,authenticated;
grant execute on function public.create_dog_invite(uuid),public.join_dog(text) to authenticated;

create function schnauzer_private.touch_record() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if tg_op='INSERT' then new.version:=1; new.created_by:=auth.uid();
 else new.version:=old.version+1; new.created_by:=old.created_by; end if;
 new.updated_by:=auth.uid(); new.updated_at:=now();
 return new;
end $$;
revoke all on function schnauzer_private.touch_record() from public,anon,authenticated;
create trigger dogs_touch before insert or update on public.dogs for each row execute function schnauzer_private.touch_record();


create table public.care_events (
 dog_id uuid not null references public.dogs(id) on delete cascade,
 id text not null check(length(id) between 1 and 100),
 title text not null, category text not null, date date not null, repeat_days integer check(repeat_days>0), notes text not null default '', done boolean not null default false,
 version bigint not null default 1,
 created_by uuid default auth.uid(),
 updated_by uuid default auth.uid(),
 updated_at timestamptz not null default now(),
 primary key(dog_id,id)
);
alter table public.care_events enable row level security;
revoke all on public.care_events from public,anon,authenticated;
grant select,delete on public.care_events to authenticated;
grant insert(dog_id,id,title, category, date, repeat_days, notes, done) on public.care_events to authenticated;
grant update(title, category, date, repeat_days, notes, done) on public.care_events to authenticated;
create policy care_events_select on public.care_events for select to authenticated using(schnauzer_private.can_access(dog_id));
create policy care_events_insert on public.care_events for insert to authenticated with check(schnauzer_private.can_access(dog_id));
create policy care_events_update on public.care_events for update to authenticated using(schnauzer_private.can_access(dog_id)) with check(schnauzer_private.can_access(dog_id));
create policy care_events_delete on public.care_events for delete to authenticated using(schnauzer_private.can_access(dog_id));
create trigger care_events_touch before insert or update on public.care_events for each row execute function schnauzer_private.touch_record();
create index care_events_dog_date_idx on public.care_events(dog_id,date desc);

create table public.expenses (
 dog_id uuid not null references public.dogs(id) on delete cascade,
 id text not null check(length(id) between 1 and 100),
 title text not null, category text not null, amount numeric(14,2) not null check(amount>0), date date not null,
 version bigint not null default 1,
 created_by uuid default auth.uid(),
 updated_by uuid default auth.uid(),
 updated_at timestamptz not null default now(),
 primary key(dog_id,id)
);
alter table public.expenses enable row level security;
revoke all on public.expenses from public,anon,authenticated;
grant select,delete on public.expenses to authenticated;
grant insert(dog_id,id,title, category, amount, date) on public.expenses to authenticated;
grant update(title, category, amount, date) on public.expenses to authenticated;
create policy expenses_select on public.expenses for select to authenticated using(schnauzer_private.can_access(dog_id));
create policy expenses_insert on public.expenses for insert to authenticated with check(schnauzer_private.can_access(dog_id));
create policy expenses_update on public.expenses for update to authenticated using(schnauzer_private.can_access(dog_id)) with check(schnauzer_private.can_access(dog_id));
create policy expenses_delete on public.expenses for delete to authenticated using(schnauzer_private.can_access(dog_id));
create trigger expenses_touch before insert or update on public.expenses for each row execute function schnauzer_private.touch_record();
create index expenses_dog_date_idx on public.expenses(dog_id,date desc);

create table public.weight_history (
 dog_id uuid not null references public.dogs(id) on delete cascade,
 id text not null check(length(id) between 1 and 100),
 value numeric(7,2) not null check(value>0), date date not null,
 version bigint not null default 1,
 created_by uuid default auth.uid(),
 updated_by uuid default auth.uid(),
 updated_at timestamptz not null default now(),
 primary key(dog_id,id)
);
alter table public.weight_history enable row level security;
revoke all on public.weight_history from public,anon,authenticated;
grant select,delete on public.weight_history to authenticated;
grant insert(dog_id,id,value, date) on public.weight_history to authenticated;
grant update(value, date) on public.weight_history to authenticated;
create policy weight_history_select on public.weight_history for select to authenticated using(schnauzer_private.can_access(dog_id));
create policy weight_history_insert on public.weight_history for insert to authenticated with check(schnauzer_private.can_access(dog_id));
create policy weight_history_update on public.weight_history for update to authenticated using(schnauzer_private.can_access(dog_id)) with check(schnauzer_private.can_access(dog_id));
create policy weight_history_delete on public.weight_history for delete to authenticated using(schnauzer_private.can_access(dog_id));
create trigger weight_history_touch before insert or update on public.weight_history for each row execute function schnauzer_private.touch_record();
create index weight_history_dog_date_idx on public.weight_history(dog_id,date desc);

create table public.walks (
 dog_id uuid not null references public.dogs(id) on delete cascade,
 id text not null check(length(id) between 1 and 100),
 date date not null, minutes integer not null check(minutes>0), dogs integer not null check(dogs>=0), calm integer not null check(calm between 0 and dogs), reaction integer not null check(reaction between 0 and 4), recovery numeric check(recovery>=0), distance numeric check(distance>=0), notes text not null default '',
 version bigint not null default 1,
 created_by uuid default auth.uid(),
 updated_by uuid default auth.uid(),
 updated_at timestamptz not null default now(),
 primary key(dog_id,id)
);
alter table public.walks enable row level security;
revoke all on public.walks from public,anon,authenticated;
grant select,delete on public.walks to authenticated;
grant insert(dog_id,id,date, minutes, dogs, calm, reaction, recovery, distance, notes) on public.walks to authenticated;
grant update(date, minutes, dogs, calm, reaction, recovery, distance, notes) on public.walks to authenticated;
create policy walks_select on public.walks for select to authenticated using(schnauzer_private.can_access(dog_id));
create policy walks_insert on public.walks for insert to authenticated with check(schnauzer_private.can_access(dog_id));
create policy walks_update on public.walks for update to authenticated using(schnauzer_private.can_access(dog_id)) with check(schnauzer_private.can_access(dog_id));
create policy walks_delete on public.walks for delete to authenticated using(schnauzer_private.can_access(dog_id));
create trigger walks_touch before insert or update on public.walks for each row execute function schnauzer_private.touch_record();
create index walks_dog_date_idx on public.walks(dog_id,date desc);

create table public.encounters (
 dog_id uuid not null references public.dogs(id) on delete cascade,
 id text not null check(length(id) between 1 and 100),
 date date not null, type text not null, distance text not null, reaction integer not null check(reaction between 0 and 4), notes text not null default '',
 version bigint not null default 1,
 created_by uuid default auth.uid(),
 updated_by uuid default auth.uid(),
 updated_at timestamptz not null default now(),
 primary key(dog_id,id)
);
alter table public.encounters enable row level security;
revoke all on public.encounters from public,anon,authenticated;
grant select,delete on public.encounters to authenticated;
grant insert(dog_id,id,date, type, distance, reaction, notes) on public.encounters to authenticated;
grant update(date, type, distance, reaction, notes) on public.encounters to authenticated;
create policy encounters_select on public.encounters for select to authenticated using(schnauzer_private.can_access(dog_id));
create policy encounters_insert on public.encounters for insert to authenticated with check(schnauzer_private.can_access(dog_id));
create policy encounters_update on public.encounters for update to authenticated using(schnauzer_private.can_access(dog_id)) with check(schnauzer_private.can_access(dog_id));
create policy encounters_delete on public.encounters for delete to authenticated using(schnauzer_private.can_access(dog_id));
create trigger encounters_touch before insert or update on public.encounters for each row execute function schnauzer_private.touch_record();
create index encounters_dog_date_idx on public.encounters(dog_id,date desc);

create table public.training_sessions (
 dog_id uuid not null references public.dogs(id) on delete cascade,
 id text not null check(length(id) between 1 and 100),
 exercise text not null, date date not null, context text not null default 'unknown', ok integer not null default 0 check(ok>=0), fail integer not null default 0 check(fail>=0), seconds numeric check(seconds>=0), duration numeric check(duration>=0), count integer check(count>=0), minutes numeric check(minutes>0), mood_before integer check(mood_before between 0 and 4), mood_after integer check(mood_after between 0 and 4), notes text not null default '',
 version bigint not null default 1,
 created_by uuid default auth.uid(),
 updated_by uuid default auth.uid(),
 updated_at timestamptz not null default now(),
 primary key(dog_id,id)
);
alter table public.training_sessions enable row level security;
revoke all on public.training_sessions from public,anon,authenticated;
grant select,delete on public.training_sessions to authenticated;
grant insert(dog_id,id,exercise, date, context, ok, fail, seconds, duration, count, minutes, mood_before, mood_after, notes) on public.training_sessions to authenticated;
grant update(exercise, date, context, ok, fail, seconds, duration, count, minutes, mood_before, mood_after, notes) on public.training_sessions to authenticated;
create policy training_sessions_select on public.training_sessions for select to authenticated using(schnauzer_private.can_access(dog_id));
create policy training_sessions_insert on public.training_sessions for insert to authenticated with check(schnauzer_private.can_access(dog_id));
create policy training_sessions_update on public.training_sessions for update to authenticated using(schnauzer_private.can_access(dog_id)) with check(schnauzer_private.can_access(dog_id));
create policy training_sessions_delete on public.training_sessions for delete to authenticated using(schnauzer_private.can_access(dog_id));
create trigger training_sessions_touch before insert or update on public.training_sessions for each row execute function schnauzer_private.touch_record();
create index training_sessions_dog_date_idx on public.training_sessions(dog_id,date desc);

create table public.custom_exercises (
 dog_id uuid not null references public.dogs(id) on delete cascade,
 id text not null check(length(id) between 1 and 100),
 title text not null, description text not null, unit text not null check(unit in ('rate','time','duration','count','mood')), metric text not null, icon text not null default '⭐', archived boolean not null default false,
 version bigint not null default 1,
 created_by uuid default auth.uid(),
 updated_by uuid default auth.uid(),
 updated_at timestamptz not null default now(),
 primary key(dog_id,id)
);
alter table public.custom_exercises enable row level security;
revoke all on public.custom_exercises from public,anon,authenticated;
grant select,delete on public.custom_exercises to authenticated;
grant insert(dog_id,id,title, description, unit, metric, icon, archived) on public.custom_exercises to authenticated;
grant update(title, description, unit, metric, icon, archived) on public.custom_exercises to authenticated;
create policy custom_exercises_select on public.custom_exercises for select to authenticated using(schnauzer_private.can_access(dog_id));
create policy custom_exercises_insert on public.custom_exercises for insert to authenticated with check(schnauzer_private.can_access(dog_id));
create policy custom_exercises_update on public.custom_exercises for update to authenticated using(schnauzer_private.can_access(dog_id)) with check(schnauzer_private.can_access(dog_id));
create policy custom_exercises_delete on public.custom_exercises for delete to authenticated using(schnauzer_private.can_access(dog_id));
create trigger custom_exercises_touch before insert or update on public.custom_exercises for each row execute function schnauzer_private.touch_record();

create table public.dog_food (
 dog_id uuid not null references public.dogs(id) on delete cascade,
 id text not null check(length(id) between 1 and 100),
 name text not null default '', stock numeric check(stock>=0), daily numeric check(daily>0),
 version bigint not null default 1,
 created_by uuid default auth.uid(),
 updated_by uuid default auth.uid(),
 updated_at timestamptz not null default now(),
 primary key(dog_id,id)
);
alter table public.dog_food enable row level security;
revoke all on public.dog_food from public,anon,authenticated;
grant select,delete on public.dog_food to authenticated;
grant insert(dog_id,id,name, stock, daily) on public.dog_food to authenticated;
grant update(name, stock, daily) on public.dog_food to authenticated;
create policy dog_food_select on public.dog_food for select to authenticated using(schnauzer_private.can_access(dog_id));
create policy dog_food_insert on public.dog_food for insert to authenticated with check(schnauzer_private.can_access(dog_id));
create policy dog_food_update on public.dog_food for update to authenticated using(schnauzer_private.can_access(dog_id)) with check(schnauzer_private.can_access(dog_id));
create policy dog_food_delete on public.dog_food for delete to authenticated using(schnauzer_private.can_access(dog_id));
create trigger dog_food_touch before insert or update on public.dog_food for each row execute function schnauzer_private.touch_record();
commit;
