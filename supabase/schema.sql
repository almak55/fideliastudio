-- FideliA Studio : comptes clients et crédits.
-- À exécuter en entier dans Supabase > SQL Editor. Peut être relancé sans danger.
-- Tout est préfixé « fs_ » : aucun conflit avec les tables d'une autre application.
-- 100 crédits = 1 $ de coût réel. Seul le serveur (clé secrète) lit et écrit ces données.

create table if not exists public.fs_accounts (
  user_id      uuid primary key references auth.users (id) on delete cascade,
  email        text not null default '',
  role         text not null default 'client' check (role in ('client', 'admin')),
  pack_credits integer not null default 0 check (pack_credits >= 0), -- achetés ou offerts : sans expiration
  sub_credits  integer not null default 0 check (sub_credits >= 0),  -- abonnement : report plafonné
  sub_plan     text,
  sub_until    timestamptz,
  created_at   timestamptz not null default now()
);

-- journal de tous les mouvements ; « ref » unique : un paiement ou une création n'est compté qu'une fois
create table if not exists public.fs_moves (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references public.fs_accounts (user_id) on delete cascade,
  kind       text not null check (kind in ('bienvenue', 'achat', 'abonnement', 'depense', 'remboursement', 'ajustement')),
  pack_delta integer not null default 0,
  sub_delta  integer not null default 0,
  label      text not null default '',
  ref        text not null unique,
  created_at timestamptz not null default now()
);
create index if not exists fs_moves_user on public.fs_moves (user_id, created_at desc);

alter table public.fs_accounts enable row level security;
alter table public.fs_moves enable row level security;
revoke all on public.fs_accounts, public.fs_moves from anon, authenticated;
grant all on public.fs_accounts, public.fs_moves to service_role;

-- ouvre le compte à la première connexion, avec les crédits de bienvenue une seule fois
create or replace function public.fs_open_account(p_user uuid, p_email text, p_welcome integer)
returns public.fs_accounts language plpgsql security definer set search_path = public as $$
declare a public.fs_accounts;
begin
  insert into fs_accounts (user_id, email) values (p_user, coalesce(p_email, '')) on conflict (user_id) do nothing;
  if found and p_welcome > 0 then
    update fs_accounts set pack_credits = pack_credits + p_welcome where user_id = p_user;
    insert into fs_moves (user_id, kind, pack_delta, label, ref)
    values (p_user, 'bienvenue', p_welcome, 'Crédits de bienvenue', 'bienvenue:' || p_user);
  end if;
  select * into a from fs_accounts where user_id = p_user;
  return a;
end $$;

-- débite une création : crédits d'abonnement d'abord, puis crédits achetés
create or replace function public.fs_spend(p_user uuid, p_amount integer, p_ref text, p_label text)
returns integer language plpgsql security definer set search_path = public as $$
declare a public.fs_accounts; from_sub integer;
begin
  if p_amount is null or p_amount <= 0 then raise exception 'montant_invalide'; end if;
  select * into a from fs_accounts where user_id = p_user for update;
  if not found then raise exception 'compte_inconnu'; end if;
  if exists (select 1 from fs_moves where ref = p_ref) then raise exception 'deja_debite'; end if;
  if a.sub_credits + a.pack_credits < p_amount then raise exception 'credits_insuffisants'; end if;
  from_sub := least(a.sub_credits, p_amount);
  update fs_accounts set sub_credits = sub_credits - from_sub, pack_credits = pack_credits - (p_amount - from_sub) where user_id = p_user;
  insert into fs_moves (user_id, kind, pack_delta, sub_delta, label, ref)
  values (p_user, 'depense', -(p_amount - from_sub), -from_sub, coalesce(p_label, ''), p_ref);
  return a.sub_credits + a.pack_credits - p_amount;
end $$;

-- rend les crédits d'une création échouée (tout), ou le trop-perçu quand le coût réel est plus bas
create or replace function public.fs_refund(p_ref text, p_amount integer default null)
returns integer language plpgsql security definer set search_path = public as $$
declare m public.fs_moves; total integer; back integer; to_pack integer;
begin
  select * into m from fs_moves where ref = p_ref and kind = 'depense';
  if not found then return 0; end if;
  perform 1 from fs_accounts where user_id = m.user_id for update;
  if exists (select 1 from fs_moves where ref = 'remboursement:' || p_ref) then return 0; end if;
  total := -(m.pack_delta + m.sub_delta);
  back := least(coalesce(p_amount, total), total);
  if back <= 0 then return 0; end if;
  to_pack := least(back, -m.pack_delta); -- les crédits achetés reviennent en premier
  update fs_accounts set pack_credits = pack_credits + to_pack, sub_credits = sub_credits + (back - to_pack) where user_id = m.user_id;
  insert into fs_moves (user_id, kind, pack_delta, sub_delta, label, ref)
  values (m.user_id, 'remboursement', to_pack, back - to_pack, m.label, 'remboursement:' || p_ref);
  return back;
end $$;

-- pack payé (ou ajustement manuel) : « p_ref » = identifiant du paiement
create or replace function public.fs_add_pack(p_user uuid, p_amount integer, p_ref text, p_label text)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if p_amount is null or p_amount <= 0 then raise exception 'montant_invalide'; end if;
  perform 1 from fs_accounts where user_id = p_user for update;
  if not found then raise exception 'compte_inconnu'; end if;
  if exists (select 1 from fs_moves where ref = p_ref) then return false; end if;
  update fs_accounts set pack_credits = pack_credits + p_amount where user_id = p_user;
  insert into fs_moves (user_id, kind, pack_delta, label, ref) values (p_user, 'achat', p_amount, coalesce(p_label, ''), p_ref);
  return true;
end $$;

-- mensualité payée : ajoute les crédits, le solde d'abonnement ne dépasse jamais « p_cap »
create or replace function public.fs_add_sub(p_user uuid, p_amount integer, p_cap integer, p_plan text, p_until timestamptz, p_ref text)
returns boolean language plpgsql security definer set search_path = public as $$
declare a public.fs_accounts; added integer;
begin
  if p_amount is null or p_amount <= 0 then raise exception 'montant_invalide'; end if;
  select * into a from fs_accounts where user_id = p_user for update;
  if not found then raise exception 'compte_inconnu'; end if;
  if exists (select 1 from fs_moves where ref = p_ref) then return false; end if;
  added := greatest(least(p_amount, p_cap - a.sub_credits), 0);
  update fs_accounts set sub_credits = sub_credits + added, sub_plan = p_plan, sub_until = p_until where user_id = p_user;
  insert into fs_moves (user_id, kind, sub_delta, label, ref) values (p_user, 'abonnement', added, coalesce(p_plan, ''), p_ref);
  return true;
end $$;

revoke execute on function public.fs_open_account(uuid, text, integer), public.fs_spend(uuid, integer, text, text),
  public.fs_refund(text, integer), public.fs_add_pack(uuid, integer, text, text),
  public.fs_add_sub(uuid, integer, integer, text, timestamptz, text) from public, anon, authenticated;
grant execute on function public.fs_open_account(uuid, text, integer), public.fs_spend(uuid, integer, text, text),
  public.fs_refund(text, integer), public.fs_add_pack(uuid, integer, text, text),
  public.fs_add_sub(uuid, integer, integer, text, timestamptz, text) to service_role;
