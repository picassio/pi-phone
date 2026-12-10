# The network recorder: evidence (PP-635)

`browser_network` and the Browser panel's Network view, behind the setting `browser.network` (off by default).
Measured 2026-12-10 on devbox-01 (Google Chrome 157.0.8103.78), a shop page on 127.0.0.1 (no other network):
`node test/perf/network-recorder.ts`.

## Before and after, per engine

What Pi is told when asked which API the page calls.

| Engine | Before (setting off, as on master) | After (setting on) |
| --- | --- | --- |
| Machine Chrome (`MachineEngine`, the launch script's Chrome) | `browser_network` refuses, naming the setting; the snapshot has no Network line. Pi guessed from the page or `browser_eval` on `performance` entries (no method, status or POST) | Snapshot: `Network: 5 requests since the last snapshot`. `list api:true`: `4 \| GET \| /api/items?page=2&q=shoes&access_token=[masked] \| 200 \| 2 \| 267 B \| application/json` and `5 \| POST \| /api/cart \| 201 \| 2 \| 257 B \| application/json`; `get 5 body:true` gives header names (authorization, x-api-key: names only) and `{"cart":"c-1","items":1,"access_token":"[masked]"}` |
| Attached Chrome (`AttachedEngine`, a Chrome started with `--remote-debugging-port=0`, its page a session on the browser connection) | Same as above | Same 5 requests, same 2 API calls and bodies (3 ms each) |
| Phone WebView (`PhoneEngine`, DevTools over the app's socket) | Same refusal | Not measured: on the owner's phone Pi's browser refuses stealth tabs now (the WebView lacks REQUESTED_WITH_HEADER_ALLOW_LIST), and this code runs on the phone only once released. The recorder uses the same page connection (`Cdp`) as the other two |

In every answer of both runs: no token, cookie, Set-Cookie, x-api-key value or request body (the script checks).
About 0.9 s per engine with Network on, 3.8 KB of memory for 5 entries.

## What Pi does (prompt-eval, claude-opus-5-5, account han-acc)

| Run | Scenarios | Requests (planned / made) | Result |
| --- | --- | --- | --- |
| 1 | 11 browser scenarios × 3 runs × 2 trees, the prompt naming browser_network always | 66 / 95 | 27/33 → 29/33; two drops (browser-size-machine-phone, browser-size-attached) |
| 2 | the two drops and the two network scenarios × 10 runs × 2 trees | 80 / 126 | drops cleared (10/10 and 8/10 → 10/10); `browser-network-api` 0/10 → 10/10 (before: `browser_eval` on `performance.getEntriesByType('resource')`; after: `tool_search` → `browser_network`) |
| 3 | final prompt (named only while the setting is on), the two network scenarios × 5 runs × 2 trees | 20 / 39 | 5/5 and 5/5 on both trees: with the setting's default prompt, the snapshot's Network line leads to `browser_network` |

## The panel

Page / Network switch while the setting is on; the newest request first, API calls only, Clear.

![The Network view at 390 px](panel-390.jpg)

![The Network view at 1280 px](panel-1280.jpg)

Layout check (Network view open): 390 px: 2 cut texts (a long address cut with … on purpose; the whole one is its
title) and 1 contrast finding in the panel's title (`.pb-url`, as before). 1280 and 1920 px: 7 each, all outside
the panel (the session list's count, time and folder; the message box's height), the same as the Page view.
