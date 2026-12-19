---
id: doc-api01
title: Sign-in API
type: api
status: proposed
tags: [auth, api]
---
# Sign-in API

`POST /api/login`

## Purpose

Starts a session for a person with an email and password.

## Request

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| email | string | yes | Case-insensitive |
| password | string | yes | Never logged |
| remember | boolean | no | Longer session lifetime |

## Responses

| Status | Meaning | Body |
| --- | --- | --- |
| 200 | Signed in | The user and their roles |
| 422 | Wrong credentials or invalid input | `{ "message": "...", "errors": {} }` |
| 429 | Too many attempts | Retry-After header |

## Example

```json
{ "user": { "id": 7, "name": "Ana", "roles": ["student"] } }
```
