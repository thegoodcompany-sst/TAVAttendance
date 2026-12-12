// deno-lint-ignore-file no-import-prefix -- Edge Functions pin JSR imports at the call site.
import { createClient } from "jsr:@supabase/supabase-js@2.109.0";
import { runCleanup } from "./worker.ts";

const INVOKE_HEADER = "x-storage-cleanup-secret";
const MAX_SECRET_LENGTH = 512;

function response(
  processed: number,
  failed: number,
  status = 200,
  headers?: HeadersInit,
) {
  return Response.json(
    { processed, failed },
    {
      status,
      headers: {
        "Cache-Control": "no-store",
        ...headers,
      },
    },
  );
}

async function secretsMatch(
  provided: string,
  expected: string,
): Promise<boolean> {
  const encoder = new TextEncoder();
  const [providedHash, expectedHash] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(provided)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  const left = new Uint8Array(providedHash);
  const right = new Uint8Array(expectedHash);
  let difference = left.length ^ right.length;

  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    difference |= (left[index] ?? 0) ^ (right[index] ?? 0);
  }

  return difference === 0;
}

Deno.serve(async (request: Request) => {
  if (request.method !== "POST") {
    return response(0, 0, 405, { Allow: "POST" });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const invokeSecret = Deno.env.get("STORAGE_CLEANUP_INVOKE_SECRET");
  if (
    !supabaseUrl || !serviceRoleKey || !invokeSecret ||
    invokeSecret.length < 32 || invokeSecret.length > MAX_SECRET_LENGTH
  ) {
    return response(0, 0, 503);
  }

  // This endpoint authenticates only with its dedicated secret. A caller's
  // bearer token is never accepted or forwarded to the internal client.
  if (request.headers.has("authorization")) return response(0, 0, 403);
  const providedSecret = request.headers.get(INVOKE_HEADER) ?? "";
  if (
    providedSecret.length > MAX_SECRET_LENGTH ||
    !(await secretsMatch(providedSecret, invokeSecret))
  ) {
    return response(0, 0, 403);
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: {
      autoRefreshToken: false,
      detectSessionInUrl: false,
      persistSession: false,
    },
  });

  const { processed, failed, status } = await runCleanup(supabase);
  return response(processed, failed, status);
});
