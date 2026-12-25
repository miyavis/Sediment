# Security policy

## Supported versions

Only the latest release is supported with security fixes.

## Reporting a vulnerability

Please do not open a public issue.

Use GitHub private vulnerability reporting:

https://github.com/miyavis/Sediment/security/advisories/new

If that is unavailable, email miyavis521@gmail.com with "Sediment security" in the subject.

## Scope

In scope:

- The local Agent API on `127.0.0.1`, including token handling and request validation.
- Path gates, blocked folders and tags, approval and content-hash verification.
- The MCP stdio bridge and the file bridge (`proposals/` and `decisions/`).
- Note snapshots, backups, and audit exports.
- Explicit MCP configuration paths and plugin-owned bridge/snapshot file boundaries. Ordinary file/link checks minimize filesystem access in code; they do not isolate a desktop plugin from a malicious process racing filesystem operations.

Out of scope:

- An agent or tool with its own filesystem access to the vault. This is a documented limitation, not a sandbox.
- Social engineering, or attacks that require the user to run untrusted code.
- Denial of service against your own machine.

## What to include

- Sediment and Obsidian versions, and your OS.
- Steps to reproduce, expected and actual behavior, and impact.
- Relevant logs with tokens, private note contents, and full `data.json` removed.

We will acknowledge and investigate as soon as possible. Please give us a reasonable window to fix the issue before disclosing it publicly.
