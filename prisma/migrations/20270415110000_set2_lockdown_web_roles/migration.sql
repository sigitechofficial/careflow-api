-- SET-2: General settings › Emergency lockdown › Roles that can sign in during a lockdown.
-- Built-in role keys (identity."Role"."systemKey"). Default Super Admin and Admin, as before this setting.
ALTER TABLE "identity"."OrganisationGeneralSettings"
  ADD COLUMN "criticalLockdownWebRoles" TEXT[] NOT NULL DEFAULT ARRAY['SUPER_ADMIN', 'ADMIN']::TEXT[];
