# Example bodies, contract v1

One success and one or more errors per route, as a client will actually receive
them. These are **shaped from real responses** (their words and names then replaced by invented ones), not written by hand: the
search and videos bodies come from Google pages this daemon fetched with its own
anonymous profile, the ia_scholar body from a real scholar.archive.org page, and
health from a real registry built on `config/profiles.example.yaml`.

That matters because a hand-written example is a guess about your own code. The
first thing anyone does with these is compare them to what they receive, and an
example that was never produced by the thing it documents will differ in some
small way that costs someone an afternoon.

Personal data is not in them: the pages were fetched by the anonymous profile,
which is signed in to nothing, and the fixtures they came from were stripped of
long digit runs and session tokens before being saved. The results are three
per body rather than the full page, for readability.

`search.accept-unlinked.json` is what `search` answers when the caller sets
`params: { accept_unlinked: true }`, generated 12 September 2026. Every `url` is
null because Google stopped publishing result destinations on 8 September;
`displayedUrl` is the breadcrumb it prints under the title and **is not a URL** —
it elides path segments as `…`, localises the separator, and for a discussion
result is not a host at all but a byline like `90+ comments · 8 months ago`.
Anything that turns one back into a link is inventing a destination.

It was regenerated on 13 September 2026 to carry §4.9's `resolveToken`, and that
run was a **cache hit** — `cached: true` in the body — which is the property
worth seeing: the tokens it returned are byte-for-byte the ones the fresh answer
returned four minutes earlier, so a consumer that resolves after fusion is
resolving tokens that still work. A token lives exactly as long as the answer
that carried it.

**The one hand-edited field in any of these.** The `resolveToken` values here
and in `resolve.success.json` are substituted — `exampletoken…0001` and so on —
because a real token is a live capability against a running daemon, and a
document that is going to sit in a repository should not carry one even for the
day it would work. Everything else in both bodies is verbatim, and the three
destinations in `resolve.success.json` are the ones the real endpoint answered
with at 02:09:55Z.

`resolve.success.json` is §4.9. Note the third row: its `displayedUrl` in the
search body is `90+ comments · 8 months ago`, and it resolves to a reddit.com
URL. That single pair is the whole argument for the rule below — a host parsed
out of the `cite` slot would have been wrong about that result, silently, and
nothing downstream could have detected it.

`search.error.parse_failed.json` is what the same query answers **without** the
flag, which is unchanged behaviour and the right answer for a caller that needs
links. `search.success.json` is from before the change and is still what a page
that publishes links returns, so it is kept rather than regenerated.

The three `fetch.*` bodies are §4.8, generated on 12 September 2026 through the
daemon's own run route against `en.wikipedia.org/wiki/Semicolon` — a dull,
stable, public page, which is what this route is for. Two of them cost a live
navigation and the third costs none: `blocked_by_policy` is decided from the
profile before the URL is looked at, which is why the body carries no
`finalUrl`. The success body's `text` is trimmed here the way the search bodies
trim to three results; `warnings` is verbatim, and it says the real one was cut
at `maxBytes`.

`fetch.error.auth_required.json` is a fourth §4.8 body, from a real fetch of
`linkedin.com/feed/` on 13 September 2026. The site redirects a signed-out
visitor to `/login/?session_redirect=…`, and the route says so rather than
returning the sign-in page's text as though it were the page asked for. Before
this it did not even get that far: reading the page mid-redirect threw, and a
site saying "sign in" arrived as `upstream`, in the same bucket as a broken
recipe of ours.

`health.success.json` shows profiles as `missing` because it was generated
without a running daemon; against a live one, `anonymous` is `ready` and a
subscription profile is `authenticated`.

Regenerate them by running the parsers over `test/fixtures/`.

`google-search.missing-terms.json` is the one relaxed page, contract 1.2.10
§4.2: the test query `kilokev Pufanek Chen ai` (its words invented), one live navigation
on the anonymous profile, showing an entry Google dropped a term from beside one
it did not. It is here because the field is easier to get wrong than to
describe — the contract says Google prints "Missing: <term> ‎| Must include:"
and what it actually printed was "Missing: <s>Chen</s> ‎| Show results with:",
with the dropped term struck through and different wording after an invisible
left-to-right mark.

`search.success.json` and `videos.success.json` were regenerated at the same
time, because they predated `missingTerms` and an example missing a field the
contract requires is the exact thing the paragraph above warns about.

## The Tapesearch bodies

`tapesearch-search.success.json` and `tapesearch-episode.success.json` come from
a real signed-in search and a real episode page, fetched by the `tapesearch`
profile after the owner signed in by hand.

Two things in them are the page rather than gaps in the parser, and section 4.4
already anticipates one of them:

- `matchTimestampSec` is `null` on every search result. The cards link to
  passages by **text fragment**, not by time, so there is no timestamp on the
  results page to read. A jump link needs the episode route.
- `durationSec` is `null` on search results too; it is not on the card. It *is*
  on the episode page, as `⏱️ 63 minutes`, and the episode body carries it.

The episode body is trimmed — four segments and a short slice of the text — and
says so in a `_note` field. The real body carries the whole transcript.

`audioUrl` in the episode example reads `REDACTED.mp3`. That is scrubbing, not
the site: the fixture had its long digit runs replaced along with the operator's
details, and the podcast's episode number sits in that position. The shape is
right; the digits are not.

`tapesearch-search.auth_required.json` is what a signed-out profile produces. The
probe is the site's own sentence, "Not searching transcripts", because a
signed-out search returns a normal results page with a 200 and no other reliable
difference. It needs a person, not a retry.
