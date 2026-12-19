---
id: doc-signin01
title: Sign-in requirement
type: requirement
status: approved
tags: [auth, sign-in]
---
# Sign-in requirement

## Summary

Students and teachers sign in with an email and password, or with Google. A signed-in browser keeps a server-side session; the single-page app never stores tokens in JavaScript.

## Acceptance criteria

- [x] Given a valid email and password, when the person signs in, then they reach their home screen.
- [x] Given a wrong password, the error does not reveal whether the email exists.
- [ ] Given five failed attempts in a minute, further attempts are rate limited.
- [ ] Given a Google account linked to a user, Google sign-in creates the same session.

## Related

- Flow and components: [Sign-in system](../boards/sign-in-system.board.json)
- Data model: [[erd-identity01]]
- Endpoint: [Sign-in API](sign-in-api.md)
- Decision: [[doc-session01]]
