---
id: doc-test01
title: Sign-in test plan
type: test-plan
status: draft
tags: [auth, testing]
---
# Sign-in test plan

## Cases

| # | Scenario | Expected | Status |
| --- | --- | --- | --- |
| 1 | Valid credentials | 200 and session cookie set | pass |
| 2 | Wrong password | 422 with a generic message | pass |
| 3 | Six attempts in a minute | 429 | not run |
| 4 | Sign out | Session removed; next request is 401 | not run |
