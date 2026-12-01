# HENCH

**HENCH** is a full-stack commerce and community platform built around a WeChat Mini Program. It combines a storefront, social features, marketing tools and a live operations dashboard on top of a small fleet of independent Python microservices.

The mini program is the customer-facing client (49 pages, Vant Weapp components). Behind it sits a single HTTP/WebSocket gateway that fans requests out to 23 domain services, each with its own SQLite database. A separate browser-based admin console provides a real-time business dashboard.

---

## Table of Contents

- [Features](#features)
- [Architecture](#architecture)
- [Repository Layout](#repository-layout)
- [Services and Ports](#services-and-ports)
- [Configuration](#configuration)
- [Getting Started](#getting-started)
- [Admin Console](#admin-console)
- [API and Authentication](#api-and-authentication)
- [Data Storage](#data-storage)
- [WeChat Integrations](#wechat-integrations)
- [Operations and Troubleshooting](#operations-and-troubleshooting)
- [Tech Stack](#tech-stack)
- [Security Notes](#security-notes)
- [License](#license)

---

## Features

### Customer-facing mini program

- **Storefront** — home screen, personalized recommendation feed, category and brand browsing, search, product detail pages and a local-persisted shopping cart.
- **Orders and fulfillment** — address book, freight templates and calculation, order placement, mock or real WeChat payment, shipment tracking, confirmation, refunds and invoices.
- **Growth and marketing** — coupons, membership tiers with points and redemption, flash sales, group buying, distribution/affiliate links and commissions, live rooms with pinned products, and in-app notifications.
- **Community and content** — topic posts, comments and likes, product reviews, real-time customer chat over WebSocket, real-name verification and a contribution heatmap.
- **Accounts** — silent WeChat login (`wx.login`) plus username/password login, avatar and nickname onboarding, profiles and favorites.
- **Self-service admin pages** — store managers can configure products, stock, orders, promotions and members from the mini program itself.

### Operations console

A standalone browser dashboard served by the `webadmin` service, featuring:

- Live overview with order statistics, low-stock and pending-refund alerts pushed over Server-Sent Events (SSE).
- Management screens for products, stock, orders, coupons, reviews, community content, users, members, distribution, live rooms, reports, recommendations and feature flags.
- One-time stream tickets so the admin token never appears in a URL.

---

## Architecture

```
 WeChat Mini Program           Browser (admin)          Remote PowerShell
   (miniapp/, Vant)             (webadmin UI)            (UUID lookup)
          |                            |                        |
          |  http/ws://<host>:5000     | http://<host>:6013     | /uuid
          v                            |                        |
   +-----------------------+           |                        |
   |  API Gateway :5000    |<----------+ (reverse proxy to API)  +
   |  HTTP + WebSocket     |
   +-----------------------+
          |  path-prefix routing: /<service>/api/...
          v
   +----------------------------------------------------------+
   |  23 Flask services on 127.0.0.1:5001-5024 (5013 unused)    |
   |  contact, profile, cart, auth, manager, publish, order,    |
   |  product, address, favorite, review, coupon, membership,   |
   |  freight, community, recommend, seckill, groupbuy,         |
   |  distribution, live, contribution, featureflag, notification|
   +----------------------------------------------------------+
          |                     |                    |
          v                     v                    v
   one SQLite file        shared users DB      local uploads
   per service            (contact/chat.db)    (images, video)
```

Key design points:

- **One public port.** Clients only know the gateway at port `5000`. The gateway reads the route table from `miniapp/config.json` and forwards `/<service>/rest` to that service's internal port. Only the gateway (and the admin console) bind to `0.0.0.0`; domain services bind to `127.0.0.1`.
- **WebSocket tunneling.** The gateway also proxies WebSocket connections (notably `/contact/ws/chat`) using `flask-sock` and `simple-websocket`.
- **Shared configuration.** Hosts, ports, routes and CORS origins live in a single JSON file read by both the client and every backend service.
- **Loose coupling.** Each service owns its own database and can be started, stopped or debugged independently.

---

## Repository Layout

```
hench/
├── miniapp/                WeChat Mini Program source
│   ├── app.json            49 pages, custom tab bar, UI components
│   ├── app.js              session restore, catalog refresh, live refresh
│   ├── config.json         shared frontend/backend configuration
│   ├── pages/              one directory per page
│   ├── utils/api.js        gateway API client
│   ├── utils/host.js       runtime host discovery
│   └── components/         mp-html and custom components
├── server/                 Python backend
│   ├── gateway/            HTTP + WebSocket reverse proxy (:5000)
│   ├── webadmin/           browser admin console (:6013)
│   ├── contact/            accounts, tokens, chat, WebSocket (:5001)
│   ├── profile/            profiles and avatars (:5002)
│   ├── shopping cart/      cart service (:5003); directory name differs from route
│   ├── authentication/     real-name verification (:5004); name differs from route
│   ├── manager/            admins and staff roles (:5005)
│   ├── publish/            published content channels (:5006)
│   ├── order/              orders, payments, refunds, invoices (:5007)
│   ├── product/            catalog, brands, categories, uploads (:5008)
│   ├── address/            delivery addresses (:5009)
│   ├── favorite/           favorites (:5010)
│   ├── review/             product reviews (:5011)
│   ├── coupon/             coupons (:5012)
│   ├── membership/         tiers, points, redemption (:5014)
│   ├── freight/            shipping templates and calculation (:5015)
│   ├── community/          posts, topics, likes, comments (:5016)
│   ├── recommend/          item-based collaborative filtering (:5017)
│   ├── seckill/            flash sales (:5018)
│   ├── groupbuy/           group buying (:5019)
│   ├── distribution/       affiliate distribution (:5020)
│   ├── live/               live rooms (:5021)
│   ├── contribution/       contribution heatmap aggregation (:5022)
│   ├── featureflag/        feature toggles (:5023)
│   ├── notification/       notifications (:5024)
│   ├── start_all.ps1       Windows: start every service, gateway and admin
│   ├── stop_all.ps1        Windows: stop everything on configured ports
│   ├── sync_host.ps1       Windows: detect LAN IP and write it to config
│   ├── set_admin.ps1       register an administrator UUID
│   ├── set_admin_password.py  set an admin account password
│   ├── get_uuid.ps1        remotely look up an account UUID
│   ├── wechat_env.py       shared WeChat config loader
│   └── wxpay.env           local WeChat credentials (git-ignored)
├── start_cloud.py          single-container supervisor (all services + gateway)
├── Dockerfile              Python 3.11 slim image for cloud hosting
├── requirements.txt        Python dependencies
├── project.config.json     WeChat DevTools project configuration
└── README.md               this document
```

The `.png` files at the repository root are captured UI/debug screenshots kept for reference.

---

## Services and Ports

All endpoints are reached through the gateway as `http://<host>:5000/<prefix>/api/...`. Internal ports are implementation details and are not meant for client use.

| Service | Route prefix | Internal port | Responsibility |
|---|---|---:|---|
| gateway | `/` | **5000** | HTTP and WebSocket proxy, `/uuid` shortcut, `/__tcb_probe__` health probe |
| contact | `/contact` | 5001 | Account registration/login, WeChat login, tokens, chat sessions/messages, admin chat and user lists |
| profile | `/profile` | 5002 | User profiles, avatar upload and serving |
| cart | `/cart` | 5003 | Cart CRUD and select-all |
| auth | `/auth` | 5004 | Real-name verification and admin approval queue |
| manager | `/manager` | 5005 | Administrator and staff-member management |
| publish | `/publish` | 5006 | Published posts and content channels |
| order | `/order` | 5007 | Checkout, order lifecycle, payment callback, logistics, refunds, invoices, sales analytics |
| product | `/product` | 5008 | Products, variants, brands, categories, stock operations, image/video uploads |
| address | `/address` | 5009 | Address CRUD and default address |
| favorite | `/favorite` | 5010 | Favorites list, toggle and check |
| review | `/review` | 5011 | Reviews, statistics, replies |
| coupon | `/coupon` | 5012 | Claim, validate, use and restore coupons; admin coupon creation |
| membership | `/membership` | 5014 | Tiers, member logs, points earning/redemption |
| freight | `/freight` | 5015 | Shipping templates, regional rules, freight calculation |
| community | `/community` | 5016 | Posts, topics, likes, comments, pin/hide moderation |
| recommend | `/recommend` | 5017 | Recommendations, hot items, related products, catalog version sync |
| seckill | `/seckill` | 5018 | Flash-sale campaigns, grabbing, payment and cancellation |
| groupbuy | `/groupbuy` | 5019 | Group-buy campaigns, opening/joining groups, payment and cancellation |
| distribution | `/distribution` | 5020 | Affiliate registration, links, purchase records, commission settlement |
| live | `/live` | 5021 | Live rooms, stream lifecycle, pinned products, viewer counts |
| contribution | `/contribution` | 5022 | Read-only contribution heatmap and summary |
| featureflag | `/featureflag` | 5023 | Public flag reads and admin toggles |
| notification | `/notification` | 5024 | Notification list, read markers and publishing |
| webadmin | admin UI | **6013** | Admin single-page app, SSE dashboard, API reverse proxy |

Two directory names intentionally differ from their route keys: `cart` lives in `server/shopping cart/`, and `auth` lives in `server/authentication/`. The startup scripts handle this mapping.

---

## Configuration

`miniapp/config.json` is the single source of truth for network settings:

```json
{
  "frontend": {
    "serverHost": "192.168.10.86",
    "httpProtocol": "http",
    "wsProtocol": "ws"
  },
  "backend": {
    "bindHost": "0.0.0.0",
    "internalBindHost": "127.0.0.1",
    "internalHost": "127.0.0.1",
    "gatewayPort": 5000,
    "corsOrigins": [],
    "routes": { "contact": "/contact", "order": "/order" },
    "ports": { "contact": 5001, "order": 5007, "webadmin": 6013 }
  }
}
```

- `frontend.serverHost` — the host the mini program connects to. `server/start_all.ps1` rewrites it with the machine's LAN IP at startup; `miniapp/utils/host.js` additionally probes candidates at runtime (explicit override, localhost, configured host, last working host) and recovers automatically.
- `backend.gatewayPort` — the single public API port.
- `backend.routes` / `backend.ports` — service prefixes and internal ports. Adding a service only requires adding entries here plus a `server/<name>/app.py`.
- `backend.corsOrigins` — allow-list for browser origins; empty means same-origin and mini-program traffic only.
- `backend.internalBindHost` / `internalHost` — loopback binding and gateway-to-service target address.

Changes to these values require restarting the affected services. Credentials are **not** stored here: see [Security Notes](#security-notes).

---

## Getting Started

### Prerequisites

- Python 3.9 or newer (the Docker image uses Python 3.11) with `pip`.
- Windows PowerShell for the provided one-command startup scripts (manual commands work on any OS).
- Node.js and npm to install the mini program's UI dependencies.
- WeChat DevTools and a WeChat account for Mini Program testing.
- SQLite is bundled with Python; no database server is required.

### 1. Install backend dependencies

From the repository root:

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
```

The only third-party packages are `Flask`, `flask-sock` and `simple-websocket`.

### 2. Install mini program dependencies

```powershell
cd miniapp
npm install
```

In WeChat DevTools, run **Tools > Build npm** so `@vant/weapp` and `mp-html` are compiled into `miniprogram_npm/`.

### 3. Start the whole backend (Windows)

```powershell
cd server
.\start_all.ps1
# Optionally force a specific LAN address:
.\start_all.ps1 -ServerHost 192.168.1.20
```

The script detects the LAN IP, updates `miniapp/config.json`, launches every service in the background (logs go to `<service>/run.out.log` and `run.err.log`), opens inbound firewall rules for the gateway and admin console, then starts the gateway on port `5000` and the admin console on `6013`.

Stop everything with:

```powershell
.\stop_all.ps1
```

### 4. Manual or cross-platform startup

Each service accepts `--host` and `--port`:

```powershell
cd server/contact
python app.py --host 127.0.0.1 --port 5001
```

Start the remaining services from `backend.ports`, then the gateway and admin console:

```powershell
cd server/gateway
python app.py --host 0.0.0.0 --port 5000

cd server/webadmin
python app.py --host 0.0.0.0 --port 6013
```

Alternatively, `start_cloud.py` launches all domain services and the gateway from one process:

```powershell
python start_cloud.py --port 5000
```

Set `START_WEBADMIN=1` to include the admin console. The supervisor waits for each service to listen, monitors child processes, and shuts them all down cleanly on `SIGINT`/`SIGTERM`.

### 5. Docker / cloud hosting

```powershell
docker build -t hench .
docker run -d --name hench -p 8080:8080 -e PORT=8080 -e START_WEBADMIN=1 hench
```

The image exposes port `8080` and runs `start_cloud.py`. The gateway answers the WeChat Cloud Hosting health probe at `GET /__tcb_probe__` with `ok`.

### 6. Open the mini program

1. Import the **repository root** in WeChat DevTools (the root `project.config.json` sets `miniprogramRoot` to `miniapp/`).
2. Use the AppID `wx04337d7f87cda0d0` or your own test AppID.
3. Enable **"Do not check valid domains"** for local development.
4. For a physical device, keep the phone on the same LAN as the backend. The client discovers a reachable host automatically; override `frontend.serverHost` in `miniapp/config.json` if needed.

Verify the gateway with `http://<host>:5000/` — it should return `api gateway ok`.

---

## Admin Console

Open `http://<host>:6013/`. The console uses **account name + password** login (not UUID).

1. Log into the mini program at least once so an account exists. The account name (not the nickname) is shown on the **Mine** page.
2. On the server, set an initial password (minimum 8 characters):

   ```powershell
   cd server
   python set_admin_password.py <account-name> 'MyStrongPass!2026'
   ```

   This invalidates existing tokens for that account, so it must log in again.

3. Grant administrator rights. Either use the console's **Members / Permissions** page, or edit the UUID in `server/set_admin.ps1` and run it. To find a UUID remotely:

   ```powershell
   .\get_uuid.ps1
   ```

4. Log in at `http://<host>:6013/` with the account name and password.

For payment configuration checks:

```powershell
python server/order/check_wxpay.py            # human-readable report
python server/order/check_wxpay.py --json     # machine-readable
python server/order/check_wxpay.py --probe    # test network connectivity
```

Exit code `0` means real payments are configured; `1` means configuration is incomplete. The script is read-only.

---

## API and Authentication

- Call format: `http://<host>:5000/<prefix>/api/<endpoint>`, for example `/order/api/orders`, `/product/api/products`, `/contact/api/auth/wechat`.
- WebSocket chat: `ws://<host>:5000/contact/ws/chat`; the gateway tunnels it to the contact service.
- Gateway health: `GET /` returns `api gateway ok`; `GET /__tcb_probe__` returns `ok`.
- Sessions use bearer tokens (`tk_` prefix) issued by the contact service, valid for 30 days. All services validate tokens against the shared user database.
- Passwords are hashed with PBKDF2-HMAC-SHA256 (200,000 iterations, per-user salt and a server-side pepper).
- Administrator privileges are granted per account UUID in the manager service and checked cross-service.
- Internal service-to-service calls use a shared HMAC key.
- The gateway strips client-supplied forwarding headers, sets a trusted `X-Forwarded-For`, and only emits CORS headers for origins listed in `corsOrigins`.

---

## Data Storage

- Every domain service owns a SQLite file in its own directory (for example `server/product/product.db`, `server/order/order.db`). Files are created and seeded on first run and are ignored by Git (`*.db`).
- Accounts, tokens and chat data share `server/contact/chat.db`, which is also the token authority for all other services.
- Uploaded images and videos are stored under the owning service directory (for example `server/product/` and `server/profile picture/`).
- Local secrets are generated on first use (`.pepper`, `.id_pepper`, `.internal_key` under `server/`).

Back up all `*.db` files, uploaded media and secret files together — they are not part of the repository.

---

## WeChat Integrations

- **Login** — `wx.login` sends a code to `/contact/api/auth/silent` or `/contact/api/auth/wechat`; the backend exchanges it via `api.weixin.qq.com/sns/jscode2session`. Without credentials it generates `dev_openid_*` mock IDs for local development.
- **Payments** — WeChat Pay API v2 JSAPI (`/pay/unifiedorder`, MD5 signing), with the notify URL `/order/api/orders/wxnotify` and payment parameters returned to `wx.requestPayment`. Settings live in the git-ignored `server/wxpay.env` (`WX_SECRET`, `WX_MCH_ID`, `WX_MCH_KEY`, `WX_NOTIFY_BASE`, `WX_NOTIFY_URL`, `ALLOW_MOCK_PAY`) or in environment variables. `WXPAY_ENV_FILE` can point to another file; environment variables take precedence.
- **Cloud hosting** — the Docker image and `/__tcb_probe__` endpoint support WeChat Cloud Hosting deployment.
- No maps, OCR, image recognition or third-party push services are integrated; media is uploaded to the local filesystem.

---

## Operations and Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| Phone cannot reach the API | Wrong `serverHost`, firewall, or different Wi-Fi | Run `.\sync_host.ps1` / `.\start_all.ps1`, check the firewall rules, keep devices on the same LAN |
| `Address already in use` | Old services still running | Run `.\stop_all.ps1` |
| Admin login rejected | No password set, or account is not an administrator | Run `set_admin_password.py`, then `set_admin.ps1` or use the Members page |
| Real payments unavailable | Missing merchant credentials | Fill `server/wxpay.env` and run `check_wxpay.py` |
| A service exits during cloud start | Missing port or entry point for a route | Check `backend.routes` / `backend.ports` and confirm `server/<dir>/app.py` exists |
| Stale data in the mini program | Frontend cached state | Re-open the app; `app.js` refreshes the catalog on launch and pages poll for changes |

Logs for Windows-managed processes are in `server/<service>/run.out.log` and `run.err.log`. The cloud supervisor prefixes each child's output with its service name on stdout.

To add a new service: create `server/<name>/app.py` supporting `--host` and `--port`, then add its route prefix and port to `miniapp/config.json`. Startup scripts, gateway routing and the client API layer pick it up from the configuration.

---

## Tech Stack

| Layer | Technology |
|---|---|
| Client | WeChat Mini Program, WXML/WXSS, Vant Weapp, mp-html |
| Backend | Python 3, Flask, flask-sock, simple-websocket |
| Gateway | Standard-library `urllib` HTTP proxy + WebSocket tunnel, CORS allow-list |
| Storage | SQLite (one database per service), local file uploads |
| Admin UI | Single-page HTML/JS/CSS app with SSE live updates |
| Deployment | PowerShell scripts (Windows), Dockerfile + `start_cloud.py` (single container) |
| External | WeChat login, WeChat Pay API v2, WeChat Cloud Hosting probe |

---

## Security Notes

- `server/wxpay.env`, all `*.db` files, logs and generated secret files are git-ignored. Never commit real credentials or production databases.
- Replace development secrets, restrict `corsOrigins`, and put TLS/WSS in front of the gateway before exposing the system publicly.
- Mock payments and `dev_openid_*` identities exist only to make local development possible; disable them for production.
- Admin passwords must be at least 8 characters. Use a strong, unique password and rotate it if it has been shared.
- The Windows startup scripts create inbound firewall rules automatically; review them on shared or production networks.

---

## License

No license file is currently included in this repository. Add one before redistributing the project.
