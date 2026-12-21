import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"

const base = process.env.BASE ?? "http://127.0.0.1:8787"
const transport = new StreamableHTTPClientTransport(new URL(base + "/mcp"), {
  requestInit: { headers: { "x-owner": "sdk-owner" } }
})
const client = new Client({ name: "sdk-check", version: "0.0.0" })
await client.connect(transport)
console.log("server:", JSON.stringify(client.getServerVersion()))
const { tools } = await client.listTools()
console.log("tools:", tools.map((t) => t.name).join(","))
const result = await client.callTool({ name: "record_payment", arguments: { counterparty: "sdk", amount: 123 } })
console.log("call:", JSON.stringify(result.structuredContent), "isError:", result.isError)
await client.close()
