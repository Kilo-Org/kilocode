export const VNC_CONTAINER_PORT = 6080
export const VNC_LOOPBACK = "127.0.0.1"
export const VNC_BIND_WILDCARD = "0.0.0.0"

export function parseVncPort(value: string | number | undefined): number {
  if (value === undefined || value === "") return VNC_CONTAINER_PORT
  const port = typeof value === "number" ? value : Number(value)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid VNC port: ${value}`)
  }
  return port
}

export function vncHostPort(env: Record<string, string | undefined> = process.env): number {
  return parseVncPort(env.KILO_LAB_VNC_HOST_PORT ?? env.KILO_LAB_VNC_PORT)
}

export function vncUrl(port: number | string | undefined = VNC_CONTAINER_PORT): string {
  return `http://${VNC_LOOPBACK}:${parseVncPort(port)}/vnc.html?autoconnect=true&resize=off`
}

export function vncBindHost(env: Record<string, string | undefined> = process.env): string {
  const host = env.KILO_LAB_VNC_BIND ?? VNC_BIND_WILDCARD
  if (host !== VNC_BIND_WILDCARD && host !== VNC_LOOPBACK) {
    throw new Error(`Invalid VNC bind host: ${host} (expected ${VNC_BIND_WILDCARD} or ${VNC_LOOPBACK})`)
  }
  return host
}
