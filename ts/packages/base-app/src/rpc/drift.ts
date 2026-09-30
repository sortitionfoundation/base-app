/**
 * API drift check helper: the engine commits `schema/api.json`; an app's
 * vitest passes it here together with the keys of its TypeScript `Api`
 * (a `const apiKeys = {...} satisfies Record<keyof Api, true>` object), and
 * asserts nothing differs in either direction.
 */

export interface ApiSchemaJson {
  methods: Record<string, unknown>;
  views: Record<string, unknown>;
}

export interface ApiDrift {
  /** In the Python API, absent from TypeScript. */
  missing: string[];
  /** In TypeScript, absent from the Python API. */
  extra: string[];
}

function diff(ts: Iterable<string>, py: Iterable<string>): ApiDrift {
  const t = new Set(ts);
  const p = new Set(py);
  return {
    missing: [...p].filter((k) => !t.has(k)).sort(),
    extra: [...t].filter((k) => !p.has(k)).sort(),
  };
}

export function apiDrift(
  ts: { methods: Iterable<string>; views: Iterable<string> },
  schema: ApiSchemaJson,
): { methods: ApiDrift; views: ApiDrift } {
  return {
    methods: diff(ts.methods, Object.keys(schema.methods)),
    views: diff(ts.views, Object.keys(schema.views)),
  };
}

export function hasDrift(d: ReturnType<typeof apiDrift>): boolean {
  return [d.methods, d.views].some((x) => x.missing.length > 0 || x.extra.length > 0);
}

/** A readable one-paragraph description for a failing assertion. */
export function describeDrift(d: ReturnType<typeof apiDrift>): string {
  const lines: string[] = [];
  for (const [what, x] of [["methods", d.methods], ["views", d.views]] as const) {
    if (x.missing.length) lines.push(`${what} in Python but not in the TS Api: ${x.missing.join(", ")}`);
    if (x.extra.length) lines.push(`${what} in the TS Api but not in Python: ${x.extra.join(", ")}`);
  }
  return lines.join("\n") || "no drift";
}
