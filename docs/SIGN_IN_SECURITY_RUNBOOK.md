# Sign-in security: lockout, two-step sign-in and getting someone back in

Covers office accounts (the CareFlow website) and, for the lockout only, temporary inspector logins. The Care app and the family portal are not covered.

## Settings (Settings › General › Critical Information › Sign-in security)

| Setting | Starts at |
| --- | --- |
| Lock an account after too many failed sign-ins | On: 5 failed sign-ins, locked for 15 minutes |
| Email the person when their account is locked | On |
| Two-step sign-in | Off. Can be for admins and managers, or for everyone |
| Codes by email | On (an authenticator app always works) |
| Remember a trusted device | 14 days (0 = always ask) |

"Admins and managers" are the built-in roles Super Admin, Admin, Branch Admin, Registered Manager and Manager.

Every change to these settings is in the audit log. Wrong two-step codes are always limited, even with the lockout off (10 in 15 minutes).

## Someone is locked out

1. Wait. The sign-in page says when the account unlocks.
2. Or another office user unlocks it: Settings › Roles & permissions › Office users › the person › **Unlock account**. A temporary inspector: Employee › Temporary Inspector Login › **Unlock**.
   - It needs permission to edit office users (for an inspector, to edit employees).
   - Only a Super Admin can unlock a Super Admin.
   - Nobody can unlock themselves.
3. Or they use **Forgot password**. Choosing a new password ends the lock.

## Someone lost their phone

1. If codes by email are on, they choose **Email me a code**.
2. Or they use one of their recovery codes (shown once when they set up the app; each works once).
3. Or another office user resets it: Office users › the person › **Reset two-step sign-in**. The person is emailed. Nobody can reset their own, and only a Super Admin can reset a Super Admin's.

## The only Super Admin is locked out or lost their phone

Use these in order:

1. **Email code**, if codes by email are on.
2. **Recovery code.**
3. **The server command** below.

Best is to avoid it: have two Super Admins, and keep recovery codes somewhere safe.

## The server command (last resort)

For someone with access to the API server. Check who is asking first, by phone or in person: a message or email is not enough.

Open a shell in the running API container (Azure: the API container app › Console, or `az containerapp exec`), then:

```
npm run unlock-account -- person@example.co.uk --by "Your name"
```

It takes the lock off that one account. It never sets or shows a password, and changes nothing else.

When the **only** Super Admin has also lost their phone and their recovery codes:

```
npm run unlock-account -- person@example.co.uk --by "Your name" --lost-phone
```

This also removes their authenticator app, recovery codes and trusted devices. They still need their password, and are asked to set up two-step sign-in again. It is refused for anyone else, and when there is another active Super Admin, because the office can do it.

Both are recorded in the audit log with the name given in `--by` ("Office account unlocked from the server", "Two-step sign-in of the only Super Admin reset from the server"). Afterwards, check that entry and tell the person.

If they have also forgotten their password, they use **Forgot password**.

## Good to know

- Authenticator secrets are encrypted with `FIELD_ENCRYPTION_KEY`, and codes are hashed with it. If that key is changed or lost, every authenticator app and recovery code stops working: switch two-step sign-in to codes by email, or reset each person.
- Two-step sign-in can't be switched on when the key is missing, or when codes by email are on and the server can't send email.
- If email stops working while two-step sign-in is on, people with an authenticator app or a trusted device can still sign in.
- A lock or a two-step change does not end sign-ins that are already open.
- Codes, secrets and recovery codes are never written to the server log or the audit log.
