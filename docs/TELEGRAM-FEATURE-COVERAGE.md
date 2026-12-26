# MUNYAR TELEGRAM — Telegram client coverage

This document is the implementation contract for the MUNYAR-branded Telegram client.
It distinguishes real Telegram protocol capabilities from UI-only placeholders.

## Engine strategy

- **Primary client engine:** official Telegram TDLib through the Node.js `tdl` wrapper and the platform-matched `prebuilt-tdlib` shared library.
- **Current production engine:** GramJS / MTProto remains active until the TDLib adapter passes the acceptance checks below.
- **Bot integrations:** Telegram Bot API is a separate HTTP integration for bot administration and bot-owned workflows. It is not a replacement for user-account MTProto/TDLib.
- **Web interface:** React + TypeScript + Vite with Lucide icons and the MUNYAR visual identity.
- Never load native TDLib binaries in the browser. They belong only in the server process.

## Feature domains to implement against TDLib

| Domain | Scope | Acceptance evidence |
|---|---|---|
| Account and sessions | Phone authorization, login code, 2FA, logout, session list/revoke, account info | Login and restart persistence test with a test account |
| Chats | Private chats, groups, supergroups, channels, folders, archived chats, pinned chats, unread counters | Correct ordered chat lists and live updates |
| Messaging | Text, formatting/entities, reply, edit, delete, forward, pin, scheduled messages, drafts | Send/receive and cross-device synchronization tests |
| Media | Photos, albums, video, round video, voice, audio, files, stickers, GIFs, locations, contacts | Upload/download, MIME correctness, size and retry tests |
| Interaction | Reactions, polls/quizzes, read receipts, typing, mentions, inline buttons | Real server-side actions and update reconciliation |
| Contacts | Contact sync, search, invite, block/unblock, profile details | Permission and privacy behavior tested |
| Communities | Create/manage groups and channels, members, admins, permissions, invite links, topics | Owner/admin/member role tests |
| Discovery | Global search, public users/channels, chat search, hashtags | Pagination and rate-limit handling |
| Stories and profiles | Profile photos, bios, stories where supported by the selected API version | API capability checks; no mock-only controls |
| Bots and Mini Apps | Bot chat interactions, web app launch context, bot commands and inline mode | Bot API integration tested independently |
| Privacy and security | Privacy settings, active sessions, passcode/local encryption, secure storage | Threat review and account-level integration tests |
| Calls and secret chats | Voice/video calls and end-to-end secret chats | Explicit protocol support and device-level tests; never label as complete from UI alone |
| Client experience | Themes, notification preferences, accessibility, language, responsive layout, PWA | Mobile and desktop UI tests |

## TDLib adapter migration gates

1. Install and resolve `tdl` and `prebuilt-tdlib` in the server build.
2. Verify the Render runtime architecture and dynamically load the matching `libtdjson` binary.
3. Implement a provider-neutral gateway interface without changing the existing HTTP routes.
4. Add a TDLib adapter behind a feature flag; keep the current GramJS provider as rollback.
5. Pass authorization, 2FA, dialogs, live updates, message history, media upload/download, and restart persistence tests.
6. Deploy to a non-production preview and validate with a dedicated Telegram test account.
7. Switch production only after all gates pass and a rollback deploy is ready.

## Brand and icon rules

- Use the original MUNYAR mark, palette, and Lucide icon family.
- Do not use Telegram's official paper-plane logo as the MUNYAR app mark.
- Telegram may be named as the connected platform, but the product must not imply official Telegram ownership or endorsement.
- Every visible control must map to a working action or be explicitly marked unavailable; never ship decorative buttons that pretend to work.

## Current status

- Existing GramJS-backed authentication, chats, messages, media, contacts, community creation, search, scheduling, profile update, and blocking routes remain the current implementation baseline.
- TDLib packages are staged as server dependencies only. The TDLib provider is **not yet active** and no feature should be described as migrated until the migration gates pass.
- Voice/video calls, secret chats, stories, advanced privacy controls, and full Bot API / Mini App integration are not certified as complete.
