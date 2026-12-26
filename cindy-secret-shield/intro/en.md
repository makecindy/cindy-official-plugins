Once installed and enabled, **Secret Shield** automatically protects local tasks—including the very first message of a new chat—without requiring manual per-task setup.

### How it works

- **Mask before leaving your machine:** Passwords, API keys, private keys, JWTs, connection-string passwords, and `Authorization` / `Cookie` headers are replaced with deterministic placeholders like `{{PASSWORD_a1b2c3d4}}` before requests reach AI vendors. Plaintext stays in memory only and is never written to settings or disk.
- **Restore locally during tool execution:** When a task needs the real credential to run a command or update a file, the model calls `run_with_secrets` or `write_with_secrets` with the exact placeholder. Secret Shield restores the real value locally, executes the action, and re-masks any secret echoed in the output before returning it to the model.
- **Output guard:** Tool results on supported engines (Pi / Claude Code) are also scanned and re-masked automatically.

### Quick start

1. Send a message containing a password (for example: *"My password is `DemoPass#99`, test authenticating against localhost"*).
2. For unstructured custom passwords, add them to the **In-Memory Secret Vault** in the **Secret Shield** side panel.
3. Pause or customize rules anytime in plugin settings.
