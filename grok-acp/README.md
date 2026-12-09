# Grok Harness

Install Grok Harness in **Plugins → Marketplace**. If the official Grok CLI is not yet installed on this computer, the plugin automatically downloads, verifies, and installs it from the official xAI release source (`https://x.ai/cli`, with GCS fallback). You can also check for updates or reinstall at any time in **Settings → Plugins → Grok Harness**.

To install manually from a terminal instead:

```bash
curl -fsSL https://x.ai/cli/install.sh | bash
```

Grok Harness is an account-agnostic ACP harness: it automatically pairs with your existing Cindy model providers and account pools (such as xAI / SuperGrok OAuth or OpenAI Responses providers) through a single-session loopback proxy, without storing separate credentials in the plugin.

If you prefer a specific `grok` binary you installed yourself, paste its path (from `which grok`, or `where grok` on Windows) in **Settings → Plugins → Grok Harness**. Remote workspaces and shared tasks run with fail-closed local tool isolation so project files and commands stay on the target workspace via Cindy's MCP bridge.
