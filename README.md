# Dreamina Drama MCP Connector (`dreamina-drama-mcp`)

Zero-dependency **Model Context Protocol (MCP)** server wrapping Dreamina's official **Short-Drama Studio CLI (`dreamina-novel`)** across International ROW (`alisg`) and US-TTP (`useast5` / `useast8`) accounts.

Works out of the box with **Dola Desktop** (both **Remote HTTP** and **Local STDIO** Custom Connectors), **Claude Desktop / Claude Code**, **OpenFilm**, **Cursor**, and any MCP `2025-06-18` / `2025-03-26` / `2024-11-05` client.

---

## 1. Connect to Dola Desktop (Local STDIO Custom Connector)

Runs directly on your Windows PC or Mac using your local OS keyring Dreamina login and local `ffmpeg` video assembly (`frames` & `compose`). Automatically installs `dreamina-novel` on first use if not already present.

1. In **Dola Desktop**, start a **Pro** chat and set device to **Local computer**.
2. Open **Skills** → **Install** → **Create Custom Connector** and enter:

| Field | Value |
|---|---|
| **Server name** | `dreamina-drama-mcp` |
| **Transport type** | `STDIO` |
| **Instruction** | `npx` |
| **Parameter 1** | `-y` |
| **Parameter 2** | `--allow-git=all` |
| **Parameter 3** | `github:Nadison04/dreamina-drama-mcp` |
| **Environment variables** | *(Leave empty)* |

3. Click **Save**, open **Manage → Connectors**, and click **Install / Enable** on `dreamina-drama-mcp`.

*(To verify locally in Terminal or PowerShell before saving: `npx -y --allow-git=all github:Nadison04/dreamina-drama-mcp --version`)*

---

## 2. Connect to Dola Desktop (Remote HTTPS Custom Connector)

When hosted as an HTTPS service, each private key (`drm_...`) gets its own isolated Dreamina workspace directory:

| Field | Value |
|---|---|
| **Server name** | `dreamina-drama-mcp` |
| **Transport type** | `HTTP` |
| **Server URL** | `https://<your-host>/mcp/<YOUR_PRIVATE_KEY>` *(or `https://<your-host>/mcp` + click **Authorize** via OAuth 2.1 PKCE)* |
| **Custom Headers** | *(Leave empty, or pass `Authorization: Bearer <YOUR_PRIVATE_KEY>`)* |

Once connected in Dola, ask:
> *"Check my Dreamina Drama status and help me sign in."*

Dola will call `dreamina_status` → `dreamina_login_start`, hand you the official `dreamina.capcut.com` 1-click authorization link, and complete sign-in via `dreamina_login_wait`.

---

## 3. Claude Desktop / OpenFilm / Cursor (`mcpServers` JSON)

```json
{
  "mcpServers": {
    "dreamina-drama": {
      "command": "npx",
      "args": ["-y", "--allow-git=all", "github:Nadison04/dreamina-drama-mcp"]
    }
  }
}
```

---

## 4. Exposed MCP Tools (25 Tools)

- **Auth & Credits**: `dreamina_status`, `dreamina_login_start`, `dreamina_login_wait`, `dreamina_account_get`, `dreamina_credit_get`, `dreamina_credit_estimate`
- **Live Models**: `dreamina_model_list`, `dreamina_model_describe`
- **Short-Drama Canvases**: `dreamina_project_init`, `dreamina_canvas_list`, `dreamina_canvas_create`, `dreamina_canvas_get`, `dreamina_canvas_update`, `dreamina_canvas_delete`
- **Cast, Scene & Storyboard Nodes**: `dreamina_node_create`, `dreamina_node_batch`, `dreamina_node_update`, `dreamina_node_list`, `dreamina_node_get`, `dreamina_node_delete`
- **Generation & Idempotent Polling**: `dreamina_node_run`, `dreamina_node_result`, `dreamina_node_reset`
- **Graph Layout & Post-Production**: `dreamina_graph_organize` (`edge_sync`, `group_arrange`, `layout_auto`), `dreamina_media_and_post` (`resource_upload`, `resource_get`, `resource_download`, `generate_image`, `generate_video`, `generate_audio`, `query_result`, `frames`, `compose`)

## License

MIT
