import type {Session} from "@supabase/supabase-js";

const base64Url = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export function readSessionId(session: Session | null, ownerId: string): string | undefined {
  if (session?.user?.id !== ownerId) return;
  const jwt = /^[\w-]+\.([\w-]+)\.[\w-]+$/.exec(session.access_token);
  const encoded = jwt?.[1];
  if (!encoded || encoded.length % 4 === 1) return;

  // Decode only for local session continuity. Supabase verifies the RPC JWT.
  const bytes = new Uint8Array(Math.floor(encoded.length * 6 / 8));
  let buffer = 0, bits = 0, offset = 0;
  for (const character of encoded) {
    buffer = (buffer << 6) | base64Url.indexOf(character);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes[offset++] = buffer >> bits;
      buffer &= (1 << bits) - 1;
    }
  }
  if (buffer !== 0) return;
  try {
    const claims = JSON.parse(new TextDecoder("utf-8", {fatal: true}).decode(bytes));
    if (claims?.sub === ownerId && typeof claims.session_id === "string" && uuid.test(claims.session_id)) {
      return claims.session_id.toLowerCase();
    }
  } catch {
    return undefined;
  }
}
