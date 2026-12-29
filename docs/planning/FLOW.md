# Screens and flows

Checked against `86240ce` on 2026-12-23.

This file owns the screens and the steps people take, on both surfaces: the Traveller's SMS and voice conversation, and the web Console. Exact SMS wording is in `src/server/domain/messages.ts`. State tables are in [`docs/BACKEND.md`](../BACKEND.md).

## How people arrive

| Person                                 | Way in                                                                                       |
| -------------------------------------- | -------------------------------------------------------------------------------------------- |
| Invited Traveller, Monitor or Approver | A link by text, email or both to `/enrol/<token>`, valid for 7 days                          |
| Enrolled Traveller                     | Texts `JOURNEY` to the Company's number, then opens the temporary link to `/journey/<token>` |
| Monitor or Approver                    | A text or call from Waycheck, or the Console after sign-in                                   |
| Admin                                  | `/`, which redirects to `/console/live-board`, then to `/sign-in` when signed out            |
| Unknown phone number                   | That a text came is recorded, without its words. No reply is sent                            |

## Screens

From the `app/` directory. "Console roles" means Admin, Monitor and Approver.

| Route                 | Screen              | Purpose                                                                                  | Who                                                 |
| --------------------- | ------------------- | ---------------------------------------------------------------------------------------- | --------------------------------------------------- |
| `/`                   | None                | Redirects to `/console/live-board`                                                       | Everyone                                            |
| `/sign-in`            | Sign in to Waycheck | Ask for a sign-in link by email                                                          | Everyone                                            |
| `/sign-in/confirm`    | Sign in to Waycheck | Names the account of a sign-in link opened in a browser that did not ask for it          | Anyone with the link                                |
| `/enrol/[token]`      | Enrolment form      | Details and consent; emergency contact for a Traveller; duties for a Monitor or Approver | Anyone with the link                                |
| `/journey/[token]`    | Declaration form    | Places and departure, then the Route and every other answer                              | Anyone with the link, while the declaration is open |
| `/console/live-board` | Live Board          | Journeys underway, health, actions                                                       | Console roles; Approver reads only                  |
| `/console/reports`    | Reports             | Finished Journeys by period, timeline, workbook                                          | Console roles                                       |
| `/console/travellers` | Travellers          | Admin: invite, review, edit, remove. Others: read-only list                              | Console roles                                       |
| `/console/settings`   | Settings            | Credentials, services, contact lists, timers                                             | Admin                                               |
| `/dev/unlock`         | Development tools   | Enter the development token                                                              | Developer; 404 when tools are off                   |
| `/dev`                | Development console | Simulate texts; see messages, Journeys and jobs                                          | Developer; 404 when tools are off                   |

Dialogs, not routes: Timeline, Risk evaluation, Add time, Close Journey, Resolve Incident, Edit Traveller, confirmations for reject, remove and cancel, and Report a bug.

Every Console page has the same header: Live Board, Reports, Travellers, Settings (Admin only), Sign out, and the theme choice. Below 768 px the four pages sit in a fixed tab bar on the bottom edge and Theme/Sign out sit in one menu (`src/components/console-header.tsx`).

There is no Approvals screen, no screen for Journeys that have not started, and no Traveller login.

## Main path

A Journey from declaration to Arrival.

### 1. Declare

The Traveller texts `JOURNEY`. Waycheck answers with one text: a temporary link to `/journey/[token]`.

On the web form (`src/server/inbound/declaration-web.ts`) the Traveller enters the two places and the departure, sees the Routes, picks one and answers the rest. Nothing is texted until the summary. The link works for one declaration and stops working when it is used, aborted or idle for `DECLARATION_IDLE_MIN`. The form is the only way to declare: any other text while it is open gets the link again.

| Step | The form asks                                                                                | Accepted answer                                                                           |
| ---- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| 1    | Where are you starting from?                                                                 | 2 to 100 characters                                                                       |
| 2    | Where are you going?                                                                         | 2 to 100 characters                                                                       |
| 3    | What time are you leaving today?                                                             | `14:30`, `1430`, `3pm` or `3:00 pm`; today, at most 15 minutes ago                        |
| 4    | A numbered list of up to three Routes, each with driving time, time with breaks, and arrival | One number from the list                                                                  |
| 5    | How many hours did you sleep last night?                                                     | 0 to 24, decimals allowed                                                                 |
| 6    | How do you feel physically?                                                                  | 1 well rested, 2 tired, 3 unwell                                                          |
| 7    | How do you feel mentally?                                                                    | 1 calm and focused, 2 a little stressed, 3 very stressed                                  |
| 8    | Weather along the route, at its worst                                                        | 1 clear, 2 rain, 3 snow, 4 fog or smoke, 5 ice, 6 strong wind, 7 other plus a few words   |
| 9    | Roads along the route, at their worst                                                        | 1 dry, 2 wet, 3 snow or slush, 4 icy, 5 closure or construction, 6 other plus a few words |
| 10   | Any part in the dark?                                                                        | YES, NO or UNSURE                                                                         |
| 11   | Phone coverage for the whole Journey?                                                        | YES, NO or UNSURE                                                                         |
| 12   | Will you use a hands-free device?                                                            | YES. NO cancels the Journey                                                               |

The expected arrival is the departure plus the Route's driving time plus 10 minutes of Break Allowance per driving hour. Waycheck replies with a summary: "Reply START when you set off, or ABORT to call it off."

### 2. Checks before START

When the declaration completes, the `sources.check` job reads weather, sun times and road events, stores them, and opens an Approval if one is needed ("Other paths").

### 3. Start

The Traveller texts `START`. Waycheck checks, in order: no open outage, the Company's messaging check is not failing, any Approval is granted, and sun times are stored. It then texts the Check-in times and the Monitor's name and number.

Check-ins fall every 60 minutes, strictly before arrival. A Journey under 2 hours has one, at the midpoint. A late START keeps the declared duration.

### 4. Check-in

At each due time: "Waycheck check-in 1 of 2: reply OK if you are safe. No reply in 5 minutes and we will call you." `OK`, `OKAY`, `K` or a thumbs-up confirms. Waycheck sends no reply to a confirmation, because the Traveller is on the road.

### 5. Arrival

At the expected time: "Have you arrived at {destination}? Reply YES or NO." `YES`, or `ARRIVED` at any time while underway, closes the Journey. The Traveller is thanked and the Monitor is told.

## Other paths

### The declaration goes wrong

| Case                                                 | Result                                                                                        |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Answer not accepted                                  | The form says which one; nothing is saved                                                     |
| Any text but `ABORT` while the form is open          | The link again                                                                                |
| No Google key, or Google Maps fails                  | The form says it could not get Routes; the declaration stays open                             |
| Every Route is over 14 hours or arrives the next day | The form says the drive does not fit in one day                                               |
| No text or Route lookup for 30 minutes               | Expired, and the Traveller is told                                                            |
| `ABORT` before START                                 | Cancelled, and the Traveller is told. `CANCEL` is not used: Twilio reads it as an unsubscribe |
| No `START` by 60 minutes after the planned departure | Expired: "nobody is watching for you". The Monitor is not alerted                             |

### START is refused

The Journey stays ready in every case, so `START` can be sent again.

| Case                                                     | Reply                                         |
| -------------------------------------------------------- | --------------------------------------------- |
| Outage open, or messaging check failing                  | Journeys cannot start while messaging is down |
| Approval pending                                         | Your Journey is waiting for Approval          |
| Sun times not stored yet                                 | Text START again in a minute                  |
| A late START moves the drive outside the Daylight Window | An Approval opens, and the Traveller is told  |

A Company whose messaging check has never run can start Journeys (`src/server/inbound/journey-flow.ts`).

### Approval

1. Needed when the Risk Score is above 5, phone coverage is no or unsure, part of the drive is outside the Daylight Window, or sun times could not be confirmed.
2. The top Approver gets a text with the reasons and a number, and answers YES or NO with that number. The number can be left out while one Approval is waiting, unless another that Approver was asked about ended in the last 24 hours without their answer; then a reminder asks for it. An unclear answer gets a reminder, and an answer without a number while several are waiting gets the list.
3. After 15 minutes of silence, or at once if the Approver is removed from the list, the next Approver who has not been asked is asked. When nobody is left, it is denied.
4. With no Approver on the list, it is denied at once.
5. Approved: the Traveller is told to text START. The Approval covers a START within 60 minutes of the approved departure, for the reasons given. Any other START that needs Approval asks again. Denied: the Journey is cancelled and the Traveller is told, with the Monitor's name and number, and the Approver's when there is one. The Monitor is not texted. The text saying an Approver has been asked gives that Approver's name and number.

### A missed Check-in

| Time                                                              | What happens                                                                            |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Due time                                                          | Check-in text. Every unclear reply earns a re-prompt, and none confirms                 |
| Plus 5 minutes, or at once if the text is known to be undelivered | Voice Confirmation: a call asks the Traveller to press 1. It waits 15 seconds for a key |
| Plus 10 minutes after the call is placed                          | The Check-in is flagged and the Monitor is alerted                                      |
| Any time later                                                    | A late `OK` still confirms the Check-in                                                 |

Only the key 1 confirms. Another key says "Sorry, I did not get that" and ends the call.

### A Monitor alert

Sent for a missed Check-in, a missed Arrival, an Incident, or an Arrival Extension that was not approved. Each has a number (`src/server/monitor-alerts.ts`).

1. A text goes to the Journey's Monitor and ends with "Reply ACK". One `ACK` acknowledges the longest waiting alert, names the Traveller and lists the others.
2. If the text is not delivered within 5 minutes, it is sent once more, then Waycheck calls.
3. If it is delivered but nobody acknowledges within the Company's wait (default 5 minutes, 1 to 60), Waycheck calls the same person.
4. If the call is not acknowledged, the next Fallback gets the same steps.
5. When nobody is left, the Company's Admins and the operator are emailed, and the Live Board counts the alert in red.

A finished call is not an acknowledgement. `ACK` by text, from the person the alert is currently with, or Acknowledge on the Live Board, stops the climb. Any other text from a Monitor is answered with "did not recognize" and how to send `ACK`.

### Arrival not confirmed

- `NO` alerts the Monitor at once and tells the Traveller the Monitor will call.
- Silence for 45 minutes after the question alerts the Monitor.
- The Monitor calls, then closes the Journey or adds time in the Console.

### An Incident

1. The Traveller texts `INCIDENT` while underway. The Monitor is alerted at once.
2. Waycheck asks what happened: 1 breakdown, 2 road closure, 3 accident, 4 weather change, 5 other.
3. Check-in and arrival timers do nothing while the Incident is open.
4. The Monitor resolves it with a note. **Resume** skips Check-ins that fell due and keeps later ones; the arrival time does not move. **Close** ends the Journey.
5. If the Traveller arrives first, the Incident is resolved as arrived.

### Adding time

The Monitor sets a later arrival and a reason. It applies at once: new Check-ins are added and the Traveller is texted. If the Risk Score rises above 5, the new arrival is past sunset, or the sun times are not known, an Approver is asked. Adding more time after a refusal, or before an answer, asks again. A refusal does not undo the extension; it alerts the Monitor to call.

### Degraded Mode

The Watchdog checks every 60 seconds by default. When the worker's heartbeat is older than 90 seconds or a job is more than 5 minutes overdue, it opens an outage, texts every Traveller underway and their Monitor, and emails each Company's Admins about their own Journeys. START is refused until recovery. A second text and email follow recovery. If the database itself is down, Waycheck can send nothing; the Watchdog stops pinging the dead-man URL so an outside service can raise the alarm.

### Words Waycheck does not act on

`STOP`, `STATUS` and `HELP` have no handling in Waycheck. Every text Waycheck cannot act on, from an enrolled person, gets "Waycheck did not recognize that." and what it can read now; with no Journey that is "Text JOURNEY to declare a Journey." `ABORT` does nothing once the Journey is underway; only an Arrival or a Monitor ends it.

## What each click does

Every failure shows the server's sentence when there is one. No connection shows "Waycheck could not be reached. Check your connection and try again." A lost session shows "You are signed out. Sign in again to continue." Red notices stay until dismissed.

### Sign-in and Enrolment

| Action                                                      | Checked                                                                                       | While loading           | Success                                                           | Error                              | Next screen                              |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ----------------------- | ----------------------------------------------------------------- | ---------------------------------- | ---------------------------------------- |
| Email me a sign-in link                                     | Email format; 3 links per email address and client, 10 per email address in all, in 5 minutes | Button spinner          | "Check your inbox", whether or not the address has Console access | "Sign-in problem" in red           | Same page; the link opens the Live Board |
| Use a different email                                       | None                                                                                          | None                    | Form returns                                                      | None                               | Same page                                |
| Open a sign-in link in another browser or on another device | Link                                                                                          | Logo screen             | "This link signs you in as ..." with a Sign in button             | None                               | Live Board                               |
| Open a used or expired sign-in link                         | Link                                                                                          | Logo screen             | Live Board                                                        | "That sign-in link did not work"   | `/sign-in`                               |
| Send for review (Enrolment)                                 | Name, number, email, consent; emergency contact with a different number, or duties accepted   | Button spinner          | "Your details are with your Admin for review"                     | Sentence for the first wrong field | Same page                                |
| Sign out                                                    | None                                                                                          | Spinner or greyed entry | Session deleted                                                   | "Could not sign out. Try again."   | `/sign-in`                               |

### Declaration form

| Action                      | Checked                                         | While loading  | Success                                                    | Error                                                                  | Next screen |
| --------------------------- | ----------------------------------------------- | -------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------- | ----------- |
| Show Routes                 | Start, destination, departure; a limit on tries | Button spinner | Route list and remaining questions                         | The server's sentence                                                  | Same page   |
| Send                        | Every answer                                    | Button spinner | "Done. Reply START to the Waycheck text when you set off." | The server's sentence                                                  | Same page   |
| Open a used or expired link | Link                                            | None           | None                                                       | "This link has been used or has expired. Text JOURNEY to start again." | None        |

### Live Board

| Action                            | Checked                                                                                                                    | While loading                    | Success                                                              | Error                                                                               | Next screen   |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | -------------------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ------------- |
| Refresh                           | Session                                                                                                                    | Button spinner, up to 20 seconds | Board reloads and the Watchdog runs a check                          | Stale warning in red; yellow notice when the Watchdog does not answer in 10 seconds | Same page     |
| Show phone number                 | None                                                                                                                       | None                             | Number appears as a call link                                        | None                                                                                | Same page     |
| Risk evaluation                   | Company, Journey                                                                                                           | "Loading the evaluation"         | Answers, points and sources side by side                             | Red alert                                                                           | Dialog        |
| Timeline                          | Company, Journey                                                                                                           | "Loading the timeline"           | Every event, and the emergency contact for an Admin or Monitor       | Red alert                                                                           | Dialog        |
| Acknowledge all flagged Check-ins | Admin or Monitor; Journey underway; something flagged                                                                      | No spinner                       | Green notice; yellow when already acknowledged                       | Red notice                                                                          | Board reloads |
| Acknowledge one alert             | Admin or Monitor; alert still open                                                                                         | No spinner                       | Green or yellow notice                                               | Red notice                                                                          | Board reloads |
| Add time                          | Admin or Monitor; time later than now and the current arrival; at most 14 hours from the start; reason 1 to 500 characters | Button spinner                   | "Arrival moved to …", and whether an Approver was asked              | Red alert in the dialog                                                             | Board reloads |
| Close Journey                     | Admin or Monitor; underway; note 1 to 500 characters                                                                       | Button spinner                   | "Journey is closed"                                                  | Red alert in the dialog                                                             | Board reloads |
| Resolve Incident: Resume or Close | Admin or Monitor; open Incident; note 1 to 500 characters                                                                  | Button spinner                   | Journey continues with the number of skipped Check-ins, or is closed | Red alert in the dialog                                                             | Board reloads |

### Travellers

| Action              | Checked                                                                  | While loading  | Success                                                     | Error                                                                                                                          | Next screen  |
| ------------------- | ------------------------------------------------------------------------ | -------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------ |
| Send enrolment link | Admin; number or email; not already enrolled or invited for another role | Button spinner | "Enrolment link sent."                                      | A wrong number or email: red field edge and the reason under the form. Else a red notice; a warning when only the email failed | List reloads |
| Resend link         | Admin                                                                    | Button spinner | "A new enrolment link was sent." The old link stops working | Red notice                                                                                                                     | List reloads |
| Cancel invitation   | Admin; confirmation                                                      | Button spinner | Row disappears                                              | Red notice                                                                                                                     | List reloads |
| Approve             | Admin; number still free                                                 | Button spinner | Person enrolled and sent instructions                       | Red notice                                                                                                                     | List reloads |
| Reject              | Admin; confirmation                                                      | Button spinner | Row disappears; nothing is sent                             | Red notice                                                                                                                     | List reloads |
| Edit                | Admin; valid number; all or none of the emergency contact                | Button spinner | "Traveller saved."                                          | Red alert in the dialog                                                                                                        | List reloads |
| Remove              | Admin; confirmation; no Journey in progress                              | Button spinner | Consent revoked; past Journeys stay in Reports              | Red alert in the dialog                                                                                                        | List reloads |

### Settings

| Action                    | Checked                                                                                                              | While loading  | Success                                                                                          | Error                          | Next screen |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------- | -------------- | ------------------------------------------------------------------------------------------------ | ------------------------------ | ----------- |
| Save credentials (Twilio) | Admin; SID, token and number format; number not used by another Company; a new number must be in that Twilio account | Button spinner | Saved on the button for 2 s. A messaging check is queued                                         | Red notice                     | Same page   |
| Save email (Resend)       | Admin; key starts with `re_`; From address                                                                           | Button spinner | Saved on the button for 2 s                                                                      | Red notice or field error      | Same page   |
| Save services             | Admin; key 8 to 200 characters, no spaces                                                                            | Button spinner | Saved on the button for 2 s                                                                      | Red notice                     | Same page   |
| Test, or Send test email  | Admin; a saved value                                                                                                 | Button spinner | Icon and sentence beside the button                                                              | Icon and sentence              | Same page   |
| Move up or down           | Admin; list not changed by someone else                                                                              | Shown at once  | Order saved                                                                                      | Order returns and a red notice | Same page   |
| Remove from list          | Admin; confirmation; not the last Monitor                                                                            | Button spinner | Removed, and Console access ends. An Approval waiting on a removed Approver goes to the next one | Red alert in the dialog        | Same page   |
| Save Watchdog interval    | Platform operator; 15 to 300 seconds                                                                                 | Button spinner | Saved on the button for 2 s                                                                      | Field disabled for others      | Same page   |
| Save acknowledgement wait | Admin; 1 to 60 minutes                                                                                               | Button spinner | Saved on the button for 2 s                                                                      | Red notice                     | Same page   |

### Reports and bug reports

| Action                          | Checked                                                                            | While loading    | Success                                                                                                            | Error                                  | Next screen   |
| ------------------------------- | ---------------------------------------------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------ | -------------------------------------- | ------------- |
| Change From or To, or All dates | Start not after end                                                                | Old Report dims  | New totals and rows, newest 200                                                                                    | "The Report could not load" with Retry | Same page     |
| Download workbook               | Session, Company                                                                   | Browser download | Excel file with every row, or a refusal: too large a period, one already being made, or more than 10 in 10 minutes | The reason, as a notice                | Same page     |
| Send report (bug)               | Text of 1 to 2,000 characters; PNG or JPEG up to 2 MB; 5 per address in 10 minutes | Button spinner   | Thank-you notice                                                                                                   | Red notice                             | Dialog closes |

## Empty, offline and error screens

| Situation                                                 | What people see                                            | Source                                                                             |
| --------------------------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Page building                                             | Logo and "Loading Waycheck…"                               | `src/components/loading-screen.tsx`                                                |
| No Journey underway                                       | "No Journey is underway right now."                        | `app/console/live-board/LiveBoardView.tsx`                                         |
| Board refresh failed, or data over 60 seconds old         | "Data is stale, call your Travellers directly" in red      | `src/server/domain/live-board.ts`                                                  |
| Outage open                                               | Red icon and "outage open"                                 | `app/console/live-board/LiveBoardView.tsx`                                         |
| Messaging check failing                                   | "messaging is down: Journeys cannot start" with the reason | Same file                                                                          |
| Session ended                                             | "Signed out" and "Sign in again" in the header             | `src/components/console-header.tsx`                                                |
| Role not allowed                                          | "Not allowed" or "Admins only", with a way back            | `src/components/forbidden-view.tsx`                                                |
| Page data failed                                          | Red alert with Try again                                   | `src/components/load-failed.tsx`                                                   |
| No Travellers, invitations, reviews or finished Journeys  | One plain sentence in the card                             | `app/console/travellers/TravellersView.tsx`, `app/console/reports/ReportsView.tsx` |
| Enrolment link invalid, expired, already sent or approved | One sentence for each case                                 | `app/enrol/[token]/page.tsx`                                                       |
| Declaration link invalid, used or expired                 | One sentence for each case                                 | `app/journey/[token]/page.tsx`                                                     |
| Unknown address                                           | 404 with the address                                       | `src/components/not-found-view.tsx`                                                |
| Page crash                                                | "Something went wrong", Try again, Back to home            | `app/error.tsx`, `app/global-error.tsx`                                            |
| Down for maintenance                                      | Static page for the proxy                                  | `public/maintenance.html`                                                          |
| Phone shell cannot connect                                | "Waycheck did not load"                                    | `mobile/www/error.html`                                                            |

There is no offline mode. The Live Board reloads every 15 seconds and when its tab becomes visible.

## First-time setup

**For a developer:** the quick start is in [`README.md`](../../README.md). `bun run seed` creates a test Company, a Monitor, a Fallback, an Approver, a Traveller and Console logins for an Admin and the Monitor. It creates no Console login for the Approver.

**For a Company:**

1. An Admin signs in. How the first Admin and Company are created in production is Not decided.
2. In Settings, the Admin saves Twilio, Google Maps and any road feeds, and tests them. Twilio has no Test button; saving queues the check.
3. On Travellers, the Admin invites at least one Monitor. Without one, no Journey can be declared.
4. The Admin invites Approvers. Without one, every Journey that needs Approval is cancelled.
5. The Admin invites Travellers and approves what they send.
6. An approved Traveller is told by text and email to text `JOURNEY`.

## Open questions

- How does a Company sign up, and who creates its first Admin?
- Should a Journey waiting for Approval be visible in the Console? The Live Board shows only Journeys underway, so an Approver cannot open the risk evaluation before deciding a departure.
- Should the Monitor be told when a departure is denied?
- What should `STOP` and `STATUS` reply?
- Should a Traveller underway be texted when their Monitor is removed from the list? The Journey goes to the person now at the top, and the Traveller is not told.
