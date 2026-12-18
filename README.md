# GhostDock

**A real Chrome running on your own server that you drive from any browser, plus a dock that turns a GitHub repo or a zip into a running app with its own HTTPS address.**

GhostDock runs on one Linux machine (built on an AWS EC2 GPU instance). The panel streams a real remote Chrome to your browser, lets you control it with mouse, keyboard and sound, exposes it over an API, and hosts your projects next to it, each on `https://<app>.<your-host>`.

## Features

**Remote browser**
- A real Google Chrome on the server, streamed to the panel as H.264 video encoded on the GPU (`h264_nvenc`), with sound as Opus decoded in the browser with WebCodecs.
- Works like a normal browser: tabs, an omnibox that ranks history by how often and how recently you opened a page, bookmarks, find in page, downloads, incognito tabs, screen sizes and an on-screen keyboard.
- Logins persist: every user has their own private Chrome profile.
- **Go live:** stream any tab straight to YouTube. It keeps running on the server after you close the panel.
- **API:** create an API key in **Profile → API keys** and drive the browser from your own scripts. The **API** tab documents every call.

**App hosting (the dock)**
- Deploy from GitHub or a zip upload. Node, Python, Go, Rust, Java (Maven or Gradle with `gradlew`) and static sites are detected from their project files.
- A `Procfile` `web:` line overrides the start command, and a `Dockerfile` is used when the project has one.
- Each app gets its own subdomain and certificate on first visit (Caddy on-demand TLS), plus logs and environment variables in the panel.
- GitHub: one click creates a GitHub App with read-only access to the repos you pick. Pushes redeploy through a webhook.

**Accounts**
- Sign-in with GitHub only. New people join with a single-use invite key from the **Admin** tab.
- Each person gets a private browser profile, their own apps (up to 3) and their own GitHub connection.

## How it works

```
your browser ──HTTPS──► Caddy ──► panel (Node.js) ──CDP──► Google Chrome on Xvfb
                          │            │  ffmpeg: screen → H.264 (GPU), PulseAudio → Opus
                          │            ├─► MongoDB (users, keys, audit; private data encrypted)
                          │            └─► systemd / Docker: one service per deployed app
                          └─ *.your-host ──► the matching app
```

| Path | Purpose |
| --- | --- |
| `server/web` | Panel UI: React 19, Vite, Tailwind v4, shadcn/ui. Builds into `server/panel/public` |
| `server/panel` | Control server: auth, browser control over the Chrome DevTools Protocol, video and audio, apps, GitHub |
| `server/system` | systemd services, Caddy config, Chrome policy, Docker runtime image, firewall and the root helper |
| `server/setup.sh` | One-time machine setup: Chrome, Node, Caddy, swap and the service users |
| `server/install.sh` | Installs or updates the panel from a bundle |

## Security model

- **Secrets stay out of the code.** Everything sensitive comes from `/etc/deadshot/panel.env` on the server (see below). Users' private data (browser data, GitHub access, apps) is encrypted in MongoDB with `SECRET_KEY`. Back that key up: without it the data can't be read.
- **Admins:** there is no built-in admin. Set `isAdmin: true` on a document in the `users` collection (its `_id` is the GitHub user ID). It takes effect within 10 seconds. Anyone who can write to the database can make themselves admin, so protect its password.
- **Invite and API keys** are stored only as hashes. API keys work as a header, never in a URL, and can't create keys or use the Admin area.
- **Apps from invited users always run in containers:** non-root, no capabilities, 2 GB RAM and 2 CPUs, and blocked from the private network and the cloud metadata service. The panel user can only run one narrow root helper (`deadshot-release`) through sudo.
- **Admin only:** sound and the raw Chrome debug port, because they span every profile.

## Run your own

You need an Ubuntu server with a public IP, a domain whose `@` and `*` records point at it, port 443 open, and a MongoDB database. A GPU (NVIDIA) is used for video encoding.

1. Copy `server/setup.sh` to the server and run it once:

   ```bash
   sudo bash setup.sh
   ```

2. Build the panel UI and bundle it, on your own machine:

   ```bash
   cd server/web && npm install && npm run build && cd ../..
   tar -czf bundle.tgz --exclude=node_modules -C server panel system install.sh
   ```

3. Upload and install it. `deploy-remote.sh` unpacks the bundle, runs `install.sh` and checks the services:

   ```bash
   scp -i <your-key.pem> bundle.tgz server/deploy-remote.sh ubuntu@<server-ip>:/tmp/
   ssh -i <your-key.pem> ubuntu@<server-ip> "bash /tmp/deploy-remote.sh <panel-hostname>"
   ```

4. Add your settings to `/etc/deadshot/panel.env` on the server, then restart with `sudo systemctl restart deadshot-panel`.

Run steps 2 and 3 again to update.

### Settings (`/etc/deadshot/panel.env`)

| Variable | Needed | What it is |
| --- | --- | --- |
| `PANEL_HOST` | yes | Hostname of the panel. Set by `install.sh` |
| `SECRET_KEY` | yes | Encrypts users' private data. Generated by `install.sh`; back it up |
| `MONGO_URL` | yes | MongoDB connection string |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | yes | GitHub OAuth app for sign-in |
| `BEDROCK_ACCESS_KEY_ID`, `BEDROCK_SECRET_ACCESS_KEY`, `BEDROCK_REGION` | no | Lets the admin's apps call Amazon Bedrock models. `server/setup-bedrock.sh` creates a user that may only call Bedrock and writes these for you |

Optional: `PANEL_PORT` (default 8080), `CDP_PORT` (9222), `APPS_DIR`, `UPLOADS_DIR`, `DATA_DIR`.

Internal names on the server still say `deadshot` (for example `/opt/deadshot`, `/var/lib/deadshot` and the `deadshot-*` services) from the first instance it ran on.

## Tech

Node.js · Chrome DevTools Protocol (playwright-core) · ffmpeg with NVENC · PulseAudio + Opus + WebCodecs · Xvfb · Caddy · Docker · systemd · MongoDB · React 19 · Vite · Tailwind CSS v4 · shadcn/ui

Built by [Aayush Chouhan](https://github.com/aayushchouhan24).
