-- Goes back from 20270331000001_main_role.sql (Home, part 3) to 20270330000001.
-- NOT a migration: run by hand, in one transaction, only to undo that release. Tested by tests/db/gate-upgrade.test.ts.
-- The main roles chosen meanwhile stay in their column and still order Home; they can no longer be changed until the migration is run
-- again, which keeps them.
begin;
drop function if exists public.set_member_main_role(uuid, uuid, text, text);
commit;
