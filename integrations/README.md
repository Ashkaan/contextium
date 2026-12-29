# Integrations

External service connectors live here, one folder per product (`integrations/<product>/`).
Each holds a `README.md` documenting hosts, auth path, and common invocations, plus a typed
client. This dir starts empty. Docs-only starters for common services live in the Contextium
repo, under `templates/integrations/`, not in your workbench; to pull one in, re-run `install.sh`
from that repo with `--integrations "<name>"` (or pick it from the list when it asks).

Each integration is a folder here whose `README.md` opens with the manifest below; its
front matter names the product, how it is reached and what it is used for. This file keeps
no copied list of them. To list the integrations present in this checkout:

```bash
rg --files integrations -g README.md --max-depth 2
```

See `docs/architecture.md` for the apps-vs-integrations boundary.

## Manifest

Every `integrations/<name>/README.md` opens with this frontmatter, keys in this order:

| Key | What it holds |
|---|---|
| `name` | The product's display name. |
| `description` | One line: what the product is and what you use it for. |
| `hosts` | Block list of the hostnames the product answers on; what a session looks up. |
| `aliases` | Block list of the other names people call it. |
| `typed_client` | Block list of this folder's non-test `.ts` files, primary first, every one listed; or the single item `none` when the client lives in an app or nowhere. |
| `access` | Block list of the shapes the product offers, ranked by capability (below). |
| `uses` | The one shape your code goes through, or `none` when no code reaches the product. |
| `uses-why` | Optional. Required when `uses` is not the first `access` entry (below). |
| `base_url` | The URL the code or a session starts from. |
| `auth` | How a caller authenticates, or `none`. |
| `onepassword_item` | `CREDS.<key>` from `integrations/1password/credentials.ts` — the stable key, never a 1Password title — or `none`. |
| `rate_limit` | The documented limit, or `none documented`. |
| `cli` | The command or surface a person or session types first. |

**The five shapes** are `cli` (a local binary for the product), `api` (HTTP, REST, GraphQL, S3, JSON-RPC), `ssh` (commands on a host over SSH), `mcp` (an MCP server that serves the product) and `browser` (a person's or Playwright's browser). `access` lists only the shapes that exist for the product. `mcp` is listed when an MCP server serving the product exists and the README body names it — existence, as for every other shape.

**Capability decides; the order only breaks ties.** `access` is ordered by capability for that product, most capable first: the shape that covers most of what you need from it (the reads, writes, restarts and so on that the README and its callers perform) ranks first. Between shapes of equal capability, the canonical order `cli`, `api`, `ssh`, `mcp`, `browser` decides. A README listing more than one shape states its ranking in one line of its body, `**Access order:** … — <why>`.

So `access[0]` is the most capable shape, and `uses-why` is owed exactly when the code does not take it: whenever `uses` is neither `none` nor the first `access` entry, `uses-why` says in one sentence why the code takes the shape it does — what that shape can do, or where it runs, that made it the choice. It may be present otherwise.

Scalars are single lines; one containing `: `, or starting with a YAML indicator such as `` ` `` or `[`, is wrapped in double quotes. No nested maps.

`.agents/checks/check-integration-manifest.ts` enforces all of this except the capability ranking itself, which is a reading no script can make; `land.ts` runs it before the push, and `/implement-audit`'s automated checks before review, over every README the change edits and every README whose folder gained, lost or changed a top-level client `.ts`. `--all` checks every README. `CREDS.<key>` is checked against `integrations/1password/credentials.ts`, so a workbench without one names `none`.

## Reaching a web page

A session that needs something from a website works down this order and stops at the
first step that returns the content it came for. A page that loads without that content
(a bot check's script, an outage page, an empty shell) is a failed step, not an answer.
When one method cannot read a page, try the next one before asking the user.

1. **What you already hold.** The workbench's records, an integration's client, and any
   mailbox you may read: a status email often says what the vendor's site would.
2. **The official API or the vendor's own data**, through its integration here. When the
   site has an API that no integration covers, name it in the reply, with what access
   takes and costs on the vendor's own pages, and carry on down this order meanwhile.
3. **A plain fetch**: the harness's web fetch, or `curl` with
   `Accept: text/markdown, text/html`, since some sites answer in Markdown.
4. **The site's own data behind the page**: the JSON its page loads (find it once in a
   browser's network log, then fetch it directly), data embedded in the HTML
   (`__NEXT_DATA__`, `/__data.json`), an RSS or Atom feed, or the sitemap.
5. **An outside reader, for public pages only**: [Jina Reader](https://jina.ai/reader)
   (`https://r.jina.ai/<url>`) renders a page that needs scripts, and the
   [Wayback Machine](https://archive.org/help/wayback_api.php)
   (`https://archive.org/wayback/available?url=<url>`) helps when an older copy answers
   the question. Both send the address to a third party, so nothing personal goes
   through them: no tracking number, account page or client detail.
6. **A real browser**, the harness's own or one you drive, signed in only where the user
   has allowed it.
7. **Ask the user**, naming what each step returned.

A program that runs unattended never solves a CAPTCHA, and a site's terms may forbid
automated reading: when a check or the terms stop you, move to the next step, and leave a
sign-in or human check to the user.

**Remember what worked.** When a site needs a step past 3, record the step that worked,
with the date, in the README of the integration or skill that reads the site, and start
there next time. If it fails, start again from step 1.
