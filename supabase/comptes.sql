-- FideliA Studio AI : comptes et crédits.
-- À exécuter une seule fois dans Supabase : « SQL Editor », coller tout, « Run ».

create table if not exists public.profils (
  id uuid primary key references auth.users on delete cascade,
  email text not null default '',
  credits integer not null default 0,
  role text not null default 'client' check (role in ('client', 'admin')),
  bloque boolean not null default false,
  jeton integer not null default 1,
  nouveautes boolean not null default false,  -- accord pour recevoir les nouveautés par e-mail
  vu_le timestamptz,
  pro_jusquau timestamptz,
  credits_pro integer not null default 0,      -- part du solde venue de l'abonnement et pas encore utilisée
  cree_le timestamptz not null default now()
);

create table if not exists public.mouvements (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profils on delete cascade,
  montant integer not null,
  motif text not null,
  reference text not null unique,
  cree_le timestamptz not null default now()
);
create index if not exists mouvements_par_compte on public.mouvements (user_id, id desc);

create table if not exists public.ventes (
  id bigint generated always as identity primary key,
  user_id uuid references public.profils on delete set null,
  montant numeric(12, 2) not null,
  devise text not null default 'EUR',
  moyen text not null,
  credits integer not null,
  note text not null default '',
  reference text not null unique,
  cree_le timestamptz not null default now()
);

-- aucun accès direct depuis un navigateur : seul le serveur (clé secrète) lit et écrit
alter table public.ventes enable row level security;
alter table public.profils enable row level security;
alter table public.mouvements enable row level security;
revoke all on public.profils, public.mouvements, public.ventes from anon, authenticated;
grant select, insert, update, delete on public.profils, public.mouvements, public.ventes to service_role;

-- un profil est créé avec chaque nouveau compte
create or replace function public.nouveau_profil() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profils (id, email, nouveautes)
    values (new.id, coalesce(new.email, ''), coalesce(new.raw_user_meta_data ->> 'nouveautes', '') = 'oui')
    on conflict (id) do nothing;
  return new;
end $$;
drop trigger if exists nouveau_profil on auth.users;
create trigger nouveau_profil after insert on auth.users for each row execute function public.nouveau_profil();

-- tout changement de solde passe par ici : une opération déjà enregistrée n'est pas comptée deux fois
create or replace function public.mouvement(p_user uuid, p_montant integer, p_motif text, p_reference text)
returns integer language plpgsql set search_path = '' as $$
declare solde integer;
begin
  insert into public.mouvements (user_id, montant, motif, reference)
    values (p_user, p_montant, p_motif, p_reference) on conflict (reference) do nothing;
  if found then
    -- une dépense puise d'abord dans les crédits de l'abonnement
    update public.profils set credits = credits + p_montant, credits_pro = greatest(0, credits_pro + least(p_montant, 0)) where id = p_user;
  end if;
  select credits into solde from public.profils where id = p_user;
  return solde;
end $$;
revoke execute on function public.mouvement(uuid, integer, text, text) from public, anon, authenticated;
grant execute on function public.mouvement(uuid, integer, text, text) to service_role;

-- un mois d'abonnement : les crédits non utilisés sont reportés, dans la limite du plafond
create or replace function public.abonnement(p_user uuid, p_credits integer, p_plafond integer, p_jours integer, p_reference text)
returns integer language plpgsql set search_path = '' as $$
declare ajout integer; solde integer;
begin
  select least(p_credits, greatest(0, p_plafond - credits_pro)) into ajout from public.profils where id = p_user for update;
  if ajout is null then return null; end if;
  insert into public.mouvements (user_id, montant, motif, reference)
    values (p_user, ajout, 'Abonnement Pro', p_reference) on conflict (reference) do nothing;
  if found then
    update public.profils set credits = credits + ajout, credits_pro = credits_pro + ajout,
      pro_jusquau = greatest(coalesce(pro_jusquau, now()), now()) + make_interval(days => p_jours) where id = p_user;
  end if;
  select credits into solde from public.profils where id = p_user;
  return solde;
end $$;

-- un paiement reçu hors ligne : la vente et les crédits sont enregistrés ensemble
create or replace function public.vente(p_user uuid, p_montant numeric, p_devise text, p_moyen text, p_credits integer, p_note text, p_reference text)
returns integer language plpgsql set search_path = '' as $$
declare solde integer;
begin
  insert into public.ventes (user_id, montant, devise, moyen, credits, note, reference)
    values (p_user, p_montant, p_devise, p_moyen, p_credits, p_note, p_reference) on conflict (reference) do nothing;
  if found and p_credits <> 0 then
    perform public.mouvement(p_user, p_credits, 'Achat de crédits (' || p_moyen || ')', p_reference);
  end if;
  select credits into solde from public.profils where id = p_user;
  return solde;
end $$;

revoke execute on function public.abonnement(uuid, integer, integer, integer, text) from public, anon, authenticated;
revoke execute on function public.vente(uuid, numeric, text, text, integer, text, text) from public, anon, authenticated;
grant execute on function public.abonnement(uuid, integer, integer, integer, text) to service_role;
grant execute on function public.vente(uuid, numeric, text, text, integer, text, text) to service_role;
