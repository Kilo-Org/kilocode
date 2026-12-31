export function startBrokerServer() {
  const token = "managed-policy-broker-token"
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      return Response.json({ error: "managed-policy fixture broker" }, { status: 500 })
    },
  })
  return {
    server,
    endpoint: () => `http://127.0.0.1:${server.port}`,
    token,
  }
}
