// yaml-scalar.ts — the one reading of a YAML flow scalar that the frontmatter
// checks share. Imported by check-skills.ts and check-decision-records.ts.
//
// yamlScalar(s) returns the value of scalar `s` and a state:
//   ok        a plain value (a ` #` comment dropped), or a quoted value that
//             closes, optionally followed by whitespace and a `#` comment
//   open      a quote that never closes. In "…" a quote after an odd run of
//             backslashes is escaped; in '…' a doubled '' is.
//   trailing  a closed quote followed by anything but a comment
// Escapes inside that value are left as written. yamlText(s) is the value a
// YAML parser hands over, its escapes decoded, for a rule that counts it.

export type YamlScalarState = "ok" | "open" | "trailing";

export interface YamlScalar {
  value: string;
  state: YamlScalarState;
}

export function yamlScalar(raw: string): YamlScalar {
  const s = raw.replace(/^[ \t]+|[ \t]+$/g, "");
  const q = s.charAt(0);
  if (q !== '"' && q !== "'") {
    const m = /[ \t]#/.exec(s);
    const v = m ? s.slice(0, m.index) : s;
    return { value: v.replace(/[ \t]+$/, ""), state: "ok" };
  }
  const n = s.length;
  let i = 1;
  for (; i < n; i++) {
    const c = s.charAt(i);
    if (q === '"' && c === "\\") {
      i++;
      continue;
    }
    if (c === q) {
      if (q === "'" && s.charAt(i + 1) === "'") {
        i++;
        continue;
      }
      break;
    }
  }
  if (i >= n) return { value: s, state: "open" };
  const rest = s.slice(i + 1);
  const state: YamlScalarState = /^[ \t]*$/.test(rest) || /^[ \t]+#/.test(rest) ? "ok" : "trailing";
  return { value: s.slice(1, i), state };
}

/** A double-quoted scalar's one-character escapes. */
const ESCAPES: Record<string, string> = {
  "0": "\0", a: "\x07", b: "\b", t: "\t", "\t": "\t", n: "\n", v: "\v", f: "\f", r: "\r", e: "\x1b",
  " ": " ", '"': '"', "/": "/", "\\": "\\", N: "\u0085", _: "\u00a0", L: "\u2028", P: "\u2029",
};

/** The scalar's value with its quotes gone and its escapes decoded; an escape
 *  YAML does not define stays as written. */
export function yamlText(raw: string): string {
  const { value, state } = yamlScalar(raw);
  if (state !== "ok") return value;
  const q = raw.replace(/^[ \t]+/, "").charAt(0);
  if (q === "'") return value.replace(/''/g, "'");
  if (q !== '"') return value;
  return value.replace(/\\(?:x([0-9A-Fa-f]{2})|u([0-9A-Fa-f]{4})|U([0-9A-Fa-f]{8})|([^]))/g, (all, x, u, U, c) => {
    if (c !== undefined) return ESCAPES[c] ?? all;
    const code = Number.parseInt(x ?? u ?? U, 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });
}
