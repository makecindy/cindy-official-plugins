# Grok Harness

Install Grok Harness in **Plugins → Marketplace** and install the official Grok CLI on this computer:

```bash
curl -fsSL https://grok.x.ai/install.sh | sh
```

Grok Harness is an account-agnostic ACP harness: it automatically pairs with your existing Cindy model providers and account pools (such as xAI / SuperGrok OAuth or OpenAI Responses providers) through a single-session loopback proxy, without storing separate credentials in the plugin.

If a `grok` binary you installed yourself is not detected automatically, paste its path (from `which grok`, or `where grok` on Windows) in **Settings → Grok Harness**. Remote workspaces and shared tasks run with fail-closed local tool isolation so project files and commands stay on the target workspace via Cindy's MCP bridge.
