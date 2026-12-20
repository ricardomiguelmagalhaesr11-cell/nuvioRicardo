export interface ExtId {
  prefix: "ex-" | "wwe-ex-";
  hash?: string;
  extId?: string;
  title: string;
}

export function isExtId(id: string): boolean {
  return /^(?:wwe-)?ex-(?:t-\d+-|[0-9a-f]{40}-)/i.test(id);
}

function decodeTitle(raw: string): string {
  if (!raw) return "";
  try {
    return Buffer.from(raw, "base64url").toString("utf-8");
  } catch {
    return "";
  }
}

export function parseExtId(id: string): ExtId | null {
  const lazy = id.match(/^(wwe-ex-|ex-)t-(\d+)-(.*)$/i);
  if (lazy) {
    return {
      prefix: lazy[1].toLowerCase() as "ex-" | "wwe-ex-",
      extId: lazy[2],
      title: decodeTitle(lazy[3]),
    };
  }
  const withId = id.match(/^(wwe-ex-|ex-)([0-9a-f]{40})-(\d+)-(.*)$/i);
  if (withId) {
    const title = decodeTitle(withId[4]);
    if (!title.includes("\uFFFD")) {
      return {
        prefix: withId[1].toLowerCase() as "ex-" | "wwe-ex-",
        hash: withId[2].toLowerCase(),
        extId: withId[3],
        title,
      };
    }
  }
  const plain = id.match(/^(wwe-ex-|ex-)([0-9a-f]{40})-(.*)$/i);
  if (!plain) return null;
  return {
    prefix: plain[1].toLowerCase() as "ex-" | "wwe-ex-",
    hash: plain[2].toLowerCase(),
    title: decodeTitle(plain[3]),
  };
}

export function makeExtTopicId(t: {
  extId: string;
  title: string;
  prefix?: "ex-" | "wwe-ex-";
}): string {
  const prefix = t.prefix ?? "ex-";
  const b64 = Buffer.from(t.title, "utf-8").toString("base64url");
  return `${prefix}t-${t.extId}-${b64}`;
}

export function makeExtId(t: {
  hash: string;
  extId?: string;
  title: string;
  prefix?: "ex-" | "wwe-ex-";
}): string {
  const prefix = t.prefix ?? "ex-";
  const b64 = Buffer.from(t.title, "utf-8").toString("base64url");
  return t.extId && /^\d+$/.test(t.extId)
    ? `${prefix}${t.hash.toLowerCase()}-${t.extId}-${b64}`
    : `${prefix}${t.hash.toLowerCase()}-${b64}`;
}
