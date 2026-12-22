import { z } from "zod";
import type { JsonRpcResponse } from "../src/mcp/server.ts";

const toolSuccess = z.object({
  isError: z.literal(false).optional(),
  content: z.tuple([z.object({ type: z.literal("text"), text: z.string() })]),
});

export function parseMcpResult<T>(response: JsonRpcResponse | null, payload: z.ZodType<T>): T {
  const { content } = toolSuccess.parse(response?.result);
  return payload.parse(JSON.parse(content[0].text));
}
