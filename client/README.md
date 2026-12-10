# Python client example

`mcp_client.py` connects to a running IBM i MCP Server over HTTP, lists its tools and calls `system_activity`. It uses the official [MCP Python SDK](https://github.com/modelcontextprotocol/python-sdk).

Start the server from the repository root, with your IBM i connection in `.env`:

```bash
npx -y @ibm/ibmi-mcp-server@latest --transport http --tools ./tools/performance/performance.yaml
```

Then run the script in a second terminal with [uv](https://docs.astral.sh/uv/), which installs the SDK for you:

```bash
uv run client/mcp_client.py
```

If the server listens somewhere other than `http://localhost:3010/mcp`, pass its URL as an argument.

To test the server or the SQL tools you write, use [MCPJam](https://ibm-d95bab6e.mintlify.app/test-with-mcpjam) instead.
