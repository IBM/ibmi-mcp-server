# /// script
# requires-python = ">=3.10"
# dependencies = ["mcp>=2,<3"]
# ///
import asyncio
import sys

from mcp import Client

URL = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:3010/mcp"


async def main():
    async with Client(URL) as client:
        for tool in (await client.list_tools()).tools:
            print(f"{tool.name}: {tool.description}")

        result = await client.call_tool("system_activity", {})
        print(result.content[0].text)


asyncio.run(main())
