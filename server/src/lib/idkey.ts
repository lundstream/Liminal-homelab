/** Key for a pinned identity: "host:port", host lower-cased. */
export const idKey = (host: string, port: number) => `${host.trim().toLowerCase()}:${port}`;
