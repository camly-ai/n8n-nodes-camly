# n8n-nodes-camly

[n8n](https://n8n.io) community nodes for [Camly](https://camly.ai/api): ask a camera picture a question in plain words and get a structured answer back, search what a camera saw earlier, read incidents, and start a workflow when a camera incident opens.

## Install

In n8n: **Settings → Community nodes → Install**, then enter `n8n-nodes-camly`.

Self-hosted from the command line: `npm install n8n-nodes-camly` in `~/.n8n/nodes`, then restart n8n.

## Credentials

Create a key at [platform.camly.ai](https://platform.camly.ai) (new accounts get €5 of free credit, no card). In n8n, add a **Camly API** credential and paste the key. A test key (`cmly_sk_test_…`) answers without charging.

## Nodes

### Camly

| Resource | Operation | What it does |
|---|---|---|
| Picture | Check | Sends a picture (binary input or a URL) with a question. Types: **yes/no** (`flagged`, `confidence`, `description`), **find objects** (a labelled point per object), **read text** (plates, meters, container numbers). Or use an agent saved in the Camly console. |
| Look-Back | Search, Get | Searches the pictures a Camly Bridge kept on site for a time window (6 hours at most): items to find, a yes/no question, or a saved agent. Returns the first match or the best ones, ranked; the node waits for the result and puts the pictures in binary fields (`picture_1`, `picture_2`…). Each picture checked is charged as a check; **Max Pictures** caps it. |
| Incident | Get, Get Many, Get Evidence Picture | Incidents opened by your monitors; the evidence picture comes out as binary data. |
| Camera | Get, Get Many | Your cameras. Filter the list by **Tag** (for example the id of a site) or by **Bridge ID**. |
| Chat | Send Message | Ask about a picture, about your incidents of the last hours (up to a week), or both, and get an answer in plain words. Camly stores nothing: pass the earlier messages yourself to continue a conversation. |
| Monitor | Create, Get, Get Many, Update, Pause, Resume, Delete | A monitor makes a saved agent watch a camera and opens incidents. Set how often it checks and how many checks confirm or close an incident. |
| Past Check | Get, Get Many | The checks made earlier, newest first, by monitor, camera, agent or time. |
| Account | Get Balance | Your credit. |

The node can also be used as a tool by n8n AI agents.

Example: **Read Binary File** (or an HTTP Request to your camera's snapshot URL) → **Camly: Check** "Is the loading-bay door open?" → **IF** `{{$json.result.flagged}}` → **Slack / Telegram / e-mail**.

Example, a delivery claim: **Form / Webhook** with the order time → **Camly: Camera, Get Many** with the site's tag → **Camly: Look-Back, Search** "a sandwich wrapped in white paper", best matches → **Send Email** with the pictures attached.

### Camly Trigger

Starts the workflow when an incident opens, changes or closes. On activation it registers the workflow's webhook address with Camly; on deactivation it removes it. Every call is checked against its `Camly-Signature` before the workflow runs. Your n8n must be reachable from the internet.

## Links

- API docs: https://platform.camly.ai/docs
- Python library: `pip install camly` · JavaScript library: `npm install camly-ai`
- Examples: https://github.com/camly-ai/camly-examples

## Licence

MIT
