// Use the isolated test backend, never a running user's MCP endpoint.
process.env.DALBEAR_SOAK_MS ??= '86400000';
await import('../tests/mcp-restart.cjs');
