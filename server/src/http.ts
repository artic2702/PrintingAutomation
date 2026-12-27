import type { IncomingMessage, ServerResponse } from "node:http";
import { UserError } from "./errors.ts";

export async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const tooBig = () => new UserError(`The file is too big. The limit is ${Math.floor(limit / 1024 / 1024)} MB`, 413);
  if (Number(req.headers["content-length"] ?? 0) > limit) throw tooBig();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw tooBig();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function send(res: ServerResponse, status: number, type: string, body: string | Buffer, headers: Record<string, string> = {}) {
  res.writeHead(status, { "content-type": type, "content-length": Buffer.byteLength(body), ...headers });
  res.end(body);
}

export function sendJson(res: ServerResponse, status: number, value: unknown) {
  send(res, status, "application/json; charset=utf-8", JSON.stringify(value));
}

/** Known problems go to the caller; anything else is logged and kept private. */
export function sendError(res: ServerResponse, error: unknown) {
  if (res.headersSent) return void res.destroy();
  if (error instanceof UserError) return sendJson(res, error.status, { error: error.message });
  console.error(error);
  sendJson(res, 500, { error: "Something went wrong. Try again" });
}
