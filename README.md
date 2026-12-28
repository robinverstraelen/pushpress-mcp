<img src="assets/icon.svg" width="64" height="64" alt="">

# pushpress-mcp

An MCP server that lets an AI assistant use a PushPress gym membership: read the schedule, book and cancel classes, join waitlists and see who is attending. It logs in as you and calls the same private API as the PushPress member app. It works for white-label apps such as CF Super7, because they share one backend.

PushPress does not document or support this API and can change it at any time.

## Set up

You need Node.js 20 or later.

```bash
npm install
node dist/main.js login
```

`login` asks for the email and password you use in the gym's app. It stores a session token, which is valid for 60 days, in `~/.config/pushpress-mcp/session.json`. It does not store the password.

On a server, set `PUSHPRESS_EMAIL` and `PUSHPRESS_PASSWORD` instead. The server then logs in again by itself when the token expires. `.env.example` lists every setting.

## Connect Grok Bot

Grok Bot runs in the cloud, so it needs a public HTTPS address.

1. Create an access token with `openssl rand -hex 32`.
2. Run the server on a host with HTTPS in front of it. Set `MCP_AUTH_TOKEN` to the access token, and set your PushPress email and password.

   ```bash
   docker build -t pushpress-mcp .
   docker run -p 8787:8787 --env-file .env -e HOST=0.0.0.0 pushpress-mcp
   ```

3. In Grok Bot, open **Connect apps** and select **Add a custom connector**.
4. Enter `https://<your-host>/mcp` as the server URL.
5. Add the header `Authorization` with the value `Bearer <access token>`.

Anyone with the access token can book and cancel classes as you. Treat it like a password.

## Connect a local client

Any MCP client that starts local commands can run the server over stdio:

```json
{
  "mcpServers": {
    "pushpress": { "command": "node", "args": ["/path/to/pushpress-mcp/dist/main.js"] }
  }
}
```

## Tools

| Tool | What it does |
| --- | --- |
| `list_classes` | Schedule for 1 to 14 days, with free spots, coach and your own bookings |
| `get_class` | One class, with its attendees and waitlist order |
| `list_my_reservations` | Your upcoming reservations and waitlist places |
| `book_class` | Books a class. Repeating it does not book twice |
| `join_waitlist` | Queues for a full class |
| `cancel_reservation` | Cancels a reservation or leaves a waitlist |
| `check_in` | Checks you in on the day of the class |
| `get_workouts`, `get_workout_scores` | Workout of the day and its leaderboard |
| `log_workout_score` | Logs your score |
| `get_my_score_history`, `find_benchmarks` | Your past scores and benchmark workouts |
| `get_membership`, `get_attendance` | Your plans, usage and attendance |
| `list_events`, `list_appointments`, `list_appointment_slots` | Gym events and appointments, read only |

The server refuses a late cancellation unless the call sets `accept_late_cancel`, because the gym may charge for it. There are no tools for payments, account changes or booking appointments.

## Develop

`npm test` runs the suite against a fake PushPress server.

If PushPress changes its API, regenerate the queries and check them against the live schema. Neither command needs a login.

```bash
node scripts/extract-operations.mjs > operations.graphql
node scripts/check-schema.mjs operations.graphql
```

[docs/API.md](docs/API.md) describes the API and the booking rules.
