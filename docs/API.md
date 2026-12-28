# PushPress member API

This page describes the undocumented API behind PushPress member apps, including white-label apps such as CF Super7. Everything here comes from PushPress's own web client, `https://members.pushpress.com/main.dart.js`, or from calls with a real CF Super7 member account on 2026-12-28. Those calls were reads, plus one class booked and cancelled. Waitlist, check-in and score logging have not been run against the live API. PushPress can change it without notice.

A white-label app is the standard backend with one gym preselected. The CF Super7 login returns a single gym with `subdomain: "cfsuper7"`.

## Endpoints

| Call | Purpose |
| --- | --- |
| `POST https://api.pushpress.com/v2/auth/login` | Body `{"username": email, "password": password}`. Returns `clients[]`, one entry per gym. A wrong login returns 401 with a plain-text body. |
| `GET https://api.pushpress.com/v2/client/client/{clientUuid}` | Gym details, including `timezone`. |
| `POST https://api.pushpress.com/v2/graph/graphql` | Everything else. |

Each `clients[]` entry has `clientUuid`, `userUuid`, `company`, `subdomain` and its own `accessToken`. The token is a JWT that is valid for 60 days. Send it as `Authorization: Bearer <token>`. The web client never refreshes a token, so log in again when it expires.

GraphQL errors arrive with HTTP 200 and an `errors` array. A missing or bad token gives `extensions.code` `FORBIDDEN` and the message `You need to provide a valid Token.`

`operations.graphql` holds all 58 documents the web client contains. `scripts/extract-operations.mjs` regenerates it from the live bundle. `scripts/check-schema.mjs` validates it against the live schema without logging in and without running anything.

## Times

Class and reservation times look like UTC but are not. `2026-12-29T07:00:00.000Z` means 07:00 on the clock at the gym. Ignore the `Z` and read the digits in the gym's `timezone`. `registrationTimestamp` is a real Unix time in seconds.

## Booking rules in the web client

Offsets are minutes added to the class start, so they are zero or negative.

- Booking opens at start + `registrationStartOffset`. An offset of 0 means it is always open. CF Super7 uses -20160, which is 14 days.
- Booking closes at start + `registrationEndOffset`.
- A cancellation is late after start + `registrationLateCancelOffset`. The app warns that a late cancellation "may result in a fee or loss of session credit".
- Check-in is possible only on the day of the class, until class end + max(30, `registrationEndOffset` - class length) minutes.
- `spotsAvailable` of `null` means no limit. At 0 or below, the app offers the waitlist instead.
- A plan (subscription) can book a class when its `status` is not `paused`, `planObject.allowCheckins` is true, and `planObject.acceptedTypeUuids` is empty or contains the class `type.uuid`. If every plan has status `alert`, the app refuses to book. If several plans qualify, the app asks the member to choose. This server first prefers a plan that lists the class type over one with an empty list, and asks only if that leaves a tie.
- The app refuses to book while `GetDocuments` returns a document with `signed: false`.
- `createReservation` takes `clientUserUuid` from the profile and `subscriptionUuid` from the chosen plan. `source` is optional.
- `waitlistExpirationMins` is chosen in the app from 0 to 9 hours plus 0, 15, 30 or 45 minutes.

`GetClass.registrations` lists everyone who ever registered. Its `status` values include `reserved`, `checkedin`, `waitlisted`, `cancelled` and `late cancel`. Drop the last two to get the attendee list. `waitlistPriority` 0 is first in line. Cancelled rows can have an empty `userUuid`.

## Score encoding

`sets[]` entries hold `primaryScore` and `secondaryScore`.

| `scoreType` | `primaryScore` | `secondaryScore` |
| --- | --- | --- |
| Weight | reps | weight |
| Time | minutes | seconds, below 60 |
| Rounds/Reps | rounds | reps |
| Completion | 1 for done, 0 for not done | not used |
| Reps, Calories and other counts | count | not used |

`unit` is `METRIC` or `IMPERIAL`. PushPress also sends it for Reps, where it means nothing. Weight and Reps are confirmed against live scores. The rest comes from reading the web client.
