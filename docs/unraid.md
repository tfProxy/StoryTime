# Running on Unraid (or any Docker host)

The app is one container with one data folder. GitHub Actions builds and tests the image on every
push to `main` and publishes it as `ghcr.io/tfproxy/storytime` (public, no login needed), so the NAS
only downloads it. Use the Compose Manager plugin on Unraid, or any machine with Docker Compose:

```
# docker-compose.yml (the one in this repo works as is)
services:
  storytime:
    image: ghcr.io/tfproxy/storytime:latest
    ports: ["3737:3737"]
    volumes: ["/mnt/user/appdata/storytime:/data"]
    restart: unless-stopped
```

Then `docker compose up -d` (on Unraid: Compose Pull, then Compose Up). The site is on port 3737.
Settings can come from environment variables or a `.env` file next to the compose file:
`STORYTIME_PORT` (published port) and `STORYTIME_DATA` (data folder, default `./data`).

**Updating:** after a push to `main`, wait for its CI run to pass (the Actions tab on GitHub; the
image is published at the end of it), then `docker compose pull && docker compose up -d` (on
Unraid: Compose Pull, then Compose Up). Database upgrades happen automatically on start.

**Going back to an earlier version:** each image is also tagged with its commit, for example
`ghcr.io/tfproxy/storytime:sha-4afc91f`. Put that tag in place of `latest`, pull and start. Database
upgrades are not undone, so an older version may not open a database a newer one has upgraded; take a
backup (below) before updating if that matters.

**Building from source instead:** replace the `image:` line with
`build: https://github.com/tfProxy/StoryTime.git#main` and update with
`docker compose build --pull --no-cache && docker compose up -d` (slow: it compiles on the NAS).

**Without Compose:** `docker run -d --name storytime -p 3737:3737 -v /mnt/user/appdata/storytime:/data ghcr.io/tfproxy/storytime:latest`;
to update, `docker pull ghcr.io/tfproxy/storytime:latest`, then remove the container and run it again.

Notes:

- Put the data folder in your appdata backups, or use the built-in consistent copy, which is safe
  while the app runs: `docker exec storytime node scripts/admin.mjs backup /data/backups/storytime-$(date +%F).db`.
- The container reports health at `/api/health`.
- The site has no logins, so anyone who can reach it can read, post and edit. Keep it on your home
  network, reach it over a VPN such as Tailscale, or put it behind a reverse proxy that adds its own
  authentication before exposing it any further.
- AI and ComfyUI addresses: the container makes the picture jobs, AI runs and Generates itself, so the
  addresses in Settings must work from inside the container. Use LAN addresses, not `localhost`
  (Settings › Test from server checks each one). A few AI calls (the codex scan, writing a picture
  prompt) still go from the browser, so with Ollama the address must also work from your browser
  and Ollama must allow the site's address (`OLLAMA_ORIGINS`). The browser also loads pictures
  straight from ComfyUI.
- Claude Code (your Claude subscription instead of an API key): see below.
- A reverse proxy in front of StoryTime must not buffer `text/event-stream`, or the queue's live
  updates (the header counts, progress) stop arriving.

## Claude Code (your Claude subscription)

StoryTime can write with your Claude subscription instead of an API key. A small program, the
**Claude Code bridge**, runs beside StoryTime; it answers each of StoryTime's AI calls by running
Claude Code (`claude -p`), which is signed in to your account. It is for your own use only, and the
calls count against your subscription's usage limits.

**As a second container (next to StoryTime on the NAS).** Not yet tried on a real NAS.

1. On your own computer, with Claude Code installed, run `claude setup-token` and sign in. It prints
   a long-lived token.
2. In `docker-compose.yml`, take the `# ` off the `claude-bridge` lines, and give it the token: a
   line `CLAUDE_CODE_OAUTH_TOKEN=<the token>` in the `.env` file next to the compose file.
3. Compose Up. The bridge container downloads Claude Code each time it starts, which takes a minute.
4. In StoryTime: Settings › Connections, add a **Claude Code (your subscription)** connection, set
   its Server URL to `http://claude-bridge:3789`, leave the API key empty, and press **Test
   connection**. It asks Claude Code for one word, so "Connected" means it is installed and signed
   in. Press Use on the models you want (`sonnet`, `opus`, `haiku`, `fable`; a full model name can be
   typed in too).

**On a computer where Claude Code is already signed in.** Run `node scripts/claude-bridge.mjs` from
a copy of this repository (the file also works copied on its own; it needs Node 22 or newer). It
listens on `http://localhost:3789`, which is the address a new Claude Code connection starts with,
so StoryTime running on the same computer needs nothing else. For StoryTime on another machine, start
it with `--host 0.0.0.0` and a password (`CLAUDE_BRIDGE_TOKEN=<something long>` in its environment),
use that computer's LAN address in the connection, and put the password in the connection's API
key. Without a password, anyone on your network who can reach the port can use your subscription.

Good to know: the temperature setting does not apply to Claude Code models; Stop stops Claude Code;
if Claude Code's sign-in lapses, the failed call says so and how to sign in again.
