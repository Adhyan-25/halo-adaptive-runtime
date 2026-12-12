begin;

alter table public.halo_provider_connections
    drop constraint if exists halo_provider_connections_masked_hint_check;

alter table public.halo_provider_connections
    add constraint halo_provider_connections_masked_hint_check
    check (masked_hint ~ '^[A-Za-z0-9_-]{4}$');

commit;
