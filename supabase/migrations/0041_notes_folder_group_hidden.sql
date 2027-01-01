-- A reader can hide a whole group from their sidebar; its folders stay in it.
-- Covered by the own-rows policies of 0037. Apply before deploying the app
-- version that reads the column. (0040 belongs to the VPS generator branch.)

alter table public.notes_folder_groups
  add column hidden boolean not null default false;
