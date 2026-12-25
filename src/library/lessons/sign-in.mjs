import { e, erd, n, source, table } from "./shared.mjs";

export default {
  id: "sign-in",
  title: "Sign-in: sessions or tokens",
  tagline: "Two ways to remember who you are. Start with the boring one.",
  idea: `HTTP forgets you after every request. So after sign-in, the server gives you something to show each time. There are two kinds:

- **Session**: a random number in a cookie, like a **coat-check ticket**. It means nothing by itself. The server looks it up in a table. To throw you out, it deletes the row.
- **Token**: a signed note that says "this is customer 7, until 10:15", like a **stamped day pass**. Any server that can check the stamp can read it, with no lookup. But a pass that is out there stays good until it expires.

For a website, take sessions. Take tokens when a phone app or several separate services need to know who is calling.`,

  board: {
    nodes: [
      n("sessions", "group", "Sessions", [0, 0, 220, 420]),
      n("tokens", "group", "Tokens", [240, 0, 220, 420]),
      n("browser", "client", "Browser", [30, 40, 160, 60], "", "sessions"),
      n("web", "service", "The shop", [30, 180, 160, 70], "", "sessions"),
      n("rows", "database", "Sessions table", [30, 320, 160, 80], "", "sessions"),
      n("phone", "client", "Phone app", [30, 40, 150, 60], "", "tokens"),
      n("auth", "service", "Sign-in service", [15, 180, 90, 70], "", "tokens"),
      n("api", "service", "Shop API", [75, 330, 105, 70], "", "tokens"),
      n("users", "database", "Users", [150, 500, 160, 80], "password hashes"),
    ],
    edges: [
      e("cookie", "browser>web", "bt", "cookie"),
      e("lookup", "web>rows", "bt", "look up"),
      e("login", "phone>auth", "bt", "sign in"),
      e("call", "phone>api", "rr", "token"),
      e("check1", "web>users", "lt"),
      e("check2", "auth>users", "bt"),
    ],
  },
  parts: {
    browser: "Keeps the cookie and sends it along by itself. Marked `HttpOnly`, the cookie can't be read by scripts on the page.",
    web: "Looks the session up on every request. That is one small, fast query.",
    rows: "One row per signed-in browser. Delete the row and that browser is out, at once.",
    phone: "Keeps the tokens in the phone's secure storage.",
    auth: "The only one that sees passwords and hands out tokens. Don't write this yourself: use a proven product or library.",
    api: "Checks the signature, who issued the token, who it is for, and the expiry time. It asks nobody.",
    users: "Holds a slow **hash** of each password, never the password. Argon2id is the current first choice.",
  },

  walks: [
    {
      title: "Sessions: sign in, visit, sign out",
      steps: [
        { at: ["browser", "cookie", "web"], text: "The customer sends their email and password, over HTTPS." },
        { at: ["web", "check1", "users"], text: "The shop hashes the password the same way and compares. If it is wrong, the answer is “email or password is wrong”. Never say which one." },
        { at: ["web", "lookup", "rows"], text: "It makes a **new** random session id and saves it with the customer's id. New is important: an id from before the sign-in may be known to an attacker." },
        { at: ["web", "cookie", "browser"], text: "The id goes back in a cookie marked `HttpOnly`, `Secure` and `SameSite`." },
        { at: ["browser", "cookie", "web", "lookup", "rows"], text: "On every visit: cookie in, row found, not expired. Hello again, customer 7." },
        { at: ["web", "lookup", "rows"], text: "Sign out **deletes the row**. Only clearing the cookie is not enough, because a stolen copy would still work." },
      ],
    },
    {
      title: "Tokens: the phone app",
      steps: [
        { at: ["phone", "login", "auth", "check2", "users"], text: "The customer signs in on the sign-in service's own page. The app itself never sees the password." },
        { at: ["auth", "login", "phone"], text: "The app gets two things: an **access token** that lives for minutes, and a **refresh token** that lives longer and is good for one thing only, getting a new pair." },
        { at: ["phone", "call", "api"], text: "The app shows the access token with every call." },
        { at: ["api"], text: "The API checks the signature, the issuer, the audience and the expiry time. All four. No database needed." },
        { at: ["phone", "login", "auth"], text: "When the access token runs out, the app trades in the refresh token. It gets a new pair, and the old refresh token is dead. This is called **rotation**." },
      ],
    },
    {
      title: "A token gets stolen",
      trouble: true,
      steps: [
        { at: ["phone", "call", "api"], text: "A thief copies the access token. The API can't tell the difference: the stamp is real." },
        { at: ["api"], text: "You can't call it back. You can only wait until it expires, or keep a list of blocked tokens, and then you are doing lookups again. This is why access tokens must be **short-lived**." },
        { at: ["phone", "login", "auth"], text: "A stolen **refresh** token is worse. But with rotation each one works once. Sooner or later the thief and the real app both use the same one." },
        { at: ["auth"], text: "The second use is the alarm. The service can't know who is who, so it cancels the whole chain, and the customer signs in again." },
        { at: ["browser", "web", "rows"], text: "With sessions this story is shorter: delete the row. That is why the boring way is the default." },
      ],
    },
  ],

  flow: {
    title: "May this request go through?",
    nodes: [
      n("start", "actor", "Request", [90, 0, 160, 50]),
      n("known", "decision", "Valid session or token?", [80, 100, 180, 120]),
      n("who", "box", "401: sign in first", [320, 125, 140, 70]),
      n("allowed", "decision", "May this customer do this?", [80, 270, 180, 130]),
      n("no", "box", "403: not allowed", [320, 300, 140, 70]),
      n("own", "decision", "Is it their own order?", [80, 450, 180, 130]),
      n("hide", "box", "404: nothing here", [320, 480, 140, 70]),
      n("go", "actor", "Go ahead", [90, 630, 160, 50]),
    ],
    edges: [
      e("f1", "start>known", "bt"), e("f2", "known>who", "rl", "no"), e("f3", "known>allowed", "bt", "yes"), e("f4", "allowed>no", "rl", "no"),
      e("f5", "allowed>own", "bt", "yes"), e("f6", "own>hide", "rl", "no"), e("f7", "own>go", "bt", "yes"),
    ],
  },

  code: {
    title: "Sign in and sign out with sessions",
    text: `// Prefer your framework's own sign-in. This shows what it does.
app.post('/login', async (req, res) => {
  const user = await users.byEmail(req.body.email)
  // Check a dummy hash too, so a wrong email takes as long as a wrong password.
  const ok = await argon2.verify(user?.passwordHash ?? DUMMY_HASH, req.body.password)
  if (!user || !ok) return res.status(401).send('Email or password is wrong')

  const id = crypto.randomBytes(32).toString('hex')   // new, and unguessable
  await sessions.insert({ idHash: sha256(id), userId: user.id, expiresAt: inHours(8) })
  res.cookie('__Host-session', id,
    { httpOnly: true, secure: true, sameSite: 'lax', path: '/' })
  res.redirect('/')
})

app.post('/logout', async (req, res) => {
  await sessions.delete(sha256(req.cookies['__Host-session']))  // the row, first
  res.clearCookie('__Host-session', { secure: true, path: '/' })
  res.redirect('/')
})`,
  },

  erd: erd("Sign-in tables", [
    table("users", [0, 0], ["id bigint pk", "email varchar(255) unique", "password_hash varchar(255) | Argon2id. Never the password, and never a fast hash like SHA-256."]),
    table("sessions", [290, 0], ["id_hash char(64) pk | A hash of the session id. Whoever steals this table can't sign in with it.", "user_id bigint -> users", "last_seen_at datetime", "expires_at datetime"]),
    table("refresh_tokens", [290, 200], ["token_hash char(64) pk", "user_id bigint -> users", "chain_id bigint | All tokens from one sign-in. A reused token cancels the whole chain.", "used_at datetime null", "expires_at datetime"]),
  ]),

  use: ["**Sessions**: a website with its own server. This is most apps.", "**Tokens**: a phone app, a public API, or several services that each need to know who is calling.", "**Neither by hand**: your framework, or a sign-in product, already does this well."],
  avoid: ["You want tokens in a website's `localStorage`. Any script on the page can read them there.", "You choose tokens only because they sound modern. You would give up the easy sign-out and get nothing back."],
  breaks: [
    { what: "Signed in, but not allowed.", fix: "The most common hole is not the sign-in. It is `/orders/43` showing somebody else's order. Check the owner on every request." },
    { what: "Other sites press your buttons.", fix: "Browsers may send cookies along from other sites too. That attack is called CSRF. `SameSite` helps, and your framework's CSRF protection does the rest." },
    { what: "Somebody tries a million passwords.", fix: "Limit the attempts per account and per address, and offer a second factor or passkeys." },
  ],
  check: [
    { q: "A customer's laptop is stolen. How do you lock it out with sessions? With tokens?", a: "Sessions: delete that customer's rows, done. Tokens: cancel the refresh tokens, then wait a few minutes until the last access token expires." },
    { q: "What is the difference between 401 and 403?", a: "401: I don't know who you are. 403: I know who you are, and the answer is no." },
  ],
  sources: [
    source("Session Management Cheat Sheet", "OWASP", "https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html", "Cookies, new ids after sign-in, timeouts, sign-out. The checklist to follow."),
    source("Password Storage Cheat Sheet", "OWASP", "https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html", "Which hash, with which settings."),
    source("RFC 9700: Best Current Practice for OAuth 2.0 Security", "IETF", "https://www.rfc-editor.org/info/rfc9700", "The rules for tokens, with rotation of refresh tokens. Hard reading, but this is the standard."),
    source("Access token pattern", "Chris Richardson, microservices.io", "https://microservices.io/patterns/security/access-token.html", "How several services learn who is calling."),
  ],
};
