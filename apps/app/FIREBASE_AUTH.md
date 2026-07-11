# Firebase Auth setup

Firebase Authentication is the app's identity provider: it stores the
credentials and handles email-verification links and password-reset emails.
It is **not** the session — after any Firebase sign-in the app exchanges the
Firebase ID token at `POST /community/oauth/firebase` for a normal Tentacle
session token, and everything downstream (Keychain storage, request auth,
profiles, posts) is unchanged. With no Firebase config present, the app and
server keep using the classic `register`/`login` endpoints, so this can be
rolled out (and back) with env vars alone.

## One-time setup

1. **Create the project** — <https://console.firebase.google.com> → *Add
   project* (no Analytics needed).
2. **Enable providers** — *Authentication → Sign-in method*: enable
   **Email/Password**. If the app offers Google sign-in, also enable
   **Google** (use the existing OAuth client ids from GOOGLE_SIGNIN.md).
3. **Set a password policy** — *Authentication → Settings → Password policy*:
   raise the minimum length (the form nudges toward 10+; Firebase's default
   is a weak 6).
4. **Register a Web app** — *Project settings → General → Your apps → Web
   app*. Copy its config values into `apps/app/.env` and rebuild:

   ```
   VITE_FIREBASE_API_KEY=AIza...
   VITE_FIREBASE_PROJECT_ID=your-project-id
   VITE_FIREBASE_AUTH_DOMAIN=your-project-id.firebaseapp.com   # optional
   VITE_FIREBASE_APP_ID=1:1234567890:web:abc123                # optional
   ```

   (The web "API key" is an identifier, not a secret — access is controlled
   by Firebase Auth itself.)
5. **Point the server at the same project** — in `apps/server/.env`:

   ```
   TENTACLE_FIREBASE_PROJECT_ID=your-project-id
   ```

   The server verifies tokens with the already-installed `google-auth`
   package; firebase-admin is not needed.

## What changes for players

- **Sign-up** asks for the same things (username, email, password, birth
  year, Terms) but the email check is a **tap-the-link** Firebase email, not
  a typed 6-digit code, and no SMTP server is needed.
- **Sign-in** is by **email** + password (previously username + password).
- **Forgot password** exists now — a reset link, from the sign-in form.
- **Google sign-in** runs through Firebase (same button, same native flow;
  the account is linked by verified email, so existing players keep their
  posts and followers).

## Existing accounts

Old password hashes stay in Postgres and classic login keeps working, but
they can't be imported into Firebase (Firebase caps PBKDF2 imports at 120k
rounds; ours use 200k). A pre-Firebase account signs in again by using
**Forgot password** with its account email — the reset creates its Firebase
credential and the first sign-in links to the old account (matched by
verified email), keeping posts/followers/XP.
