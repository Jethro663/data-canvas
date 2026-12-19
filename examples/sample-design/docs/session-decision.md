---
id: doc-session01
title: "Decision: cookie sessions for the web app"
type: decision
status: approved
tags: [auth]
---
# Decision: cookie sessions for the web app

## Context

The web app and the API run on sibling subdomains of one site. We need sign-in that resists token theft through XSS.

## Options

| Option | Pros | Cons |
| --- | --- | --- |
| HttpOnly cookie session | Token unreadable by scripts; server can revoke | Needs CSRF protection and CORS with credentials |
| Bearer token in localStorage | Simple for multiple clients | Any XSS can steal it |

## Decision

Use HttpOnly, SameSite=Lax session cookies with a CSRF token handshake.

## Consequences

- The app calls a CSRF endpoint once before the first state-changing request.
- Mobile clients, if any, will need a separate token flow.
