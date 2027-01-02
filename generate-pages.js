const fs = require('fs');
const path = require('path');
// Announced labels: no capitals, house style (TONE.md 'Capitals'); private like scripts/house-style/, so a checkout without it skips.
let labelCase = null;
try { labelCase = require('./scripts/label-case.js'); } catch (e) { console.warn('  Announced label case: skipped (no scripts/label-case.js)'); }

// Single source of truth for pure logic + data maps shared with the browser
// (cards.js). Defined once in shared.js; never re-declare these here.
const shared = require('./shared.js');
const {
  categoryLabel, categorySlug, prizeCategoryLabel, shortCountry, countrySlugs, eligibilityLabel,
  usStateNames, stateNameToAbbr, validCountries,
  isCallOpen, computeUrgency, slugify, personSlug, nameCase, juryNameSpan, shortenLocation, splitPrizeParts, derivePrizeCategory, derivePrizeCategories,
  deriveRequirementBucket, aiPolicyBucket, shortenFee, feeKind, feePage, feeChipText, feeChip, submitViaLink, submitViaLabel,
  getCountry, renderTags, renderCardBody, renderInfoGrid, resultsWhen, RESULTS_MONTHS, resultsListed, hasAnnounced, justAnnounced, JUST_ANNOUNCED_DAYS, closedResultsText, resultsMonthSlug, resultsText, paginationHtml,
  isFree, getState, scoreSimilarity,
  isValidHttpUrl, submitViaIsPlatform,
  TAG_MAX_WORDS, TAG_MAX_CHARS, tagWords, tagFits, cardTagTexts
} = shared;

const data = JSON.parse(fs.readFileSync('data.json', 'utf8'));

// === JURY (2026-11-26, preview) ===
// jury.json is public and holds only what the pages show: id, slug, name, the spellings the calls print (names), the
// organiser that tells two people of one name apart (distinguish) and old slugs (formerSlugs). Each call's juryPeople
// says, entry by entry, which person a jury entry is (an id) or that it is a group (not-person). Research and its
// evidence stay outside the repo, in scripts/jury/ (ignored; it may be a link to the work disk).
// A juror page's subtitle says where the person judged and under what title, never counts (owner 2026-11-26 20:47:
// "with natural language list where they juried and under what title than how many calls and how many open"): a
// written `summary` for a person on 2+ calls while `summaryCalls` matches their linked calls, else jurySentence().
// The owner's switches, each a one-word change:
const JURY = {
  formerSlugRedirects: true, // an old slug of a renamed person redirects to the new page; false: the old URL is gone (404)
};
// /jury/ lists every person under A, B, C headings, in the form of /organizations/ (owner 2026-11-26 20:45: "then better
// put jury but group them by ABC"); no Jury group on Browse (owner 20:46: "we dont need jury in browse page"). A juror
// is also found by search, or from a call's Jury line.
// A name on a call is linked, or it is not on the call (owner 2026-11-27): the one plain value is a group, never a person.
const JURY_PLAIN = ['not-person'];
const JURY_PRIVATE_DIR = 'scripts/jury';
const juryData = fs.existsSync('jury.json') ? JSON.parse(fs.readFileSync('jury.json', 'utf8')) : { people: [] };
const juryById = new Map(juryData.people.map(p => [p.id, p]));
// The calls each person judged, in data order (one call once: the gate below refuses an id twice in one call).
const juryCalls = new Map(juryData.people.map(p => [p.id, []]));
data.calls.forEach(c => (c.juryPeople || []).forEach(v => { if (juryCalls.has(v)) juryCalls.get(v).push(c); }));
// What a reader reads as the person's name wherever one name could mean two people: "Anna Planas · Aperture".
// A juror's name on their page, the /jury/ index and titles: cased as the site prints names (shared.js nameCase, owner
// 2026-11-28 "format all names"); the call's own Jury line keeps the organiser's text.
function juryLabel(p) { return p.distinguish ? `${nameCase(p.name)} · ${p.distinguish}` : nameCase(p.name); }
// An announced artist's page: /artists/<slug>/, the jurors' rule (personSlug); a name with no Latin letters ("李 明") gets
// a stable short code from the name itself.
function artistSlug(name) {
  const s = personSlug(name);
  if (s) return s;
  let h = 2166136261;
  for (const ch of String(name).normalize('NFC')) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619) >>> 0; }
  return 'a-' + h.toString(36);
}

// PRIVACY (owner, 2026-11-25): the private contact store (scripts/outreach/) is never read to build pages. Organizers'
// contact addresses are for outreach only and are never published; an application address artists need is written in
// the call's description, copied from the organizer's own page. "Submit via: Email" opens the organizer's page.

// Per-call verification timestamps written by scripts/verify-batch.js.
// Used to render "Verified by Monographica on [date]" on every detail page
// and to set JSON-LD dateModified — real evidence of human curation, not
// filler. Missing file is non-fatal (some envs may not have run verify yet).
let verifyState = { entries: {} };
try {
  verifyState = JSON.parse(fs.readFileSync('scripts/verify-state.json', 'utf8'));
} catch (e) {
  console.warn('  verify-state.json not found — skipping verification timestamps');
}
function getVerifiedAt(slug) {
  const entry = verifyState.entries && verifyState.entries[slug];
  return entry ? entry.at : null;
}
// Linkify the FIRST mention of the org name in a block of prose. Subsequent
// mentions stay as plain text — this avoids the over-linking pattern Google
// flags as low-quality. Instagram handles are NOT linked here (see step 2).
// State tracking is per-call (the linkifyState object) so the first mention
// across the WHOLE prose array gets linked, not the first mention per paragraph.
// During the product-reset index test PRECOMPUTED_ORG_PAGES is left empty, so
// org pages stay available from the explicit "Organized by" line without extra
// prose links from every generated detail page.
function makeLinkifyState() {
  return { orgLinked: false, handlesLinked: {} };
}
function linkifyProse(paragraph, call, state) {
  // Escape first, then inject anchor tags — safer than parsing HTML.
  let html = escapeHtml(paragraph);
  // 1. First mention of org name — link to org page if it exists in PRECOMPUTED.
  if (!state.orgLinked && call.org) {
    const orgEsc = escapeHtml(call.org);
    const orgSlug = slugify(call.org);
    // Use \b-style boundary via lookarounds so "Carlotta Gallery" matches inside
    // "Carlotta Gallery's" without consuming the apostrophe-s.
    const re = PRECOMPUTED_ORG_PAGES.has(orgSlug) && new RegExp('(^|[^a-z0-9])(' + orgEsc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')(?![a-z0-9])', 'i');
    if (re && re.test(html)) {
      html = html.replace(re, '$1<a href="/' + orgSlug + '/">$2</a>');
      state.orgLinked = true;
    }
  }
  // 2. Instagram handles are intentionally NOT linked in prose. The organizer's
  // Instagram now lives on the org landing page (a deliberate UI element), not on
  // call detail pages, so any @handle mentioned in description text stays plain.
  return html;
}

function formatVerifiedDate(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  // Swap the comma-space between day and year for a comma + NON-BREAKING SPACE
  // so "May 23, 2026" never wraps with the year alone on narrow viewports.
  // NOTE: the replacement uses the explicit escape \u00a0 (NBSP), NOT a literal
  // space. Do NOT "simplify" it to a regular space ", " -- that turns it into a
  // real dead no-op. It only LOOKS like a no-op because NBSP renders like space.
  return d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }).replace(/, /, ',\u00a0');
}

// Validate data before generating
const COUNTRY_ALIASES = { 'UK': 'United Kingdom', 'UAE': 'United Arab Emirates', 'US': 'United States', 'United States': 'USA' };
const VALID_CATEGORIES = ['photography', 'exhibition', 'grant', 'zine', 'residency', 'education'];
let hasErrors = false;

function err(msg) { console.error(`ERROR: ${msg}`); hasErrors = true; }

data.calls.forEach((c, i) => {
  const label = c.title || `index ${i}`;

  // Required fields
  if (!c.title) err(`Call at index ${i} is missing title`);
  if (!c.org) err(`"${label}" is missing org`);
  if (!c.deadline) err(`"${label}" is missing deadline`);
  if (!c.url) err(`"${label}" is missing url`);
  // A slug is a path and is printed into a script string: lower-case letters, digits and hyphens only.
  if (c.slug !== undefined && !/^[a-z0-9-]+$/.test(c.slug)) err(`"${label}" has slug "${c.slug}" — only a-z, 0-9 and hyphens`);
  if (!c.description) err(`"${label}" is missing description`);
  if (!c.location && c.location !== '') err(`"${label}" is missing location`);
  if (c.fee === undefined || c.fee === null) err(`"${label}" is missing fee`);
  if (!c.eligibility) err(`"${label}" is missing eligibility (use [] if open to all)`);

  // Deadline format: YYYY-MM-DD or "Continuous"
  if (c.deadline && c.deadline !== 'Continuous' && !/^\d{4}-\d{2}-\d{2}$/.test(c.deadline)) {
    err(`"${label}" has invalid deadline format: "${c.deadline}" — must be YYYY-MM-DD or "Continuous"`);
  } else if (c.deadline && c.deadline !== 'Continuous') {
    // Format is fine, but the regex still passes calendar-impossible dates.
    // "2026-13-01"/"2026-00-10" parse to Invalid Date (renders "Invalid Date"
    // on the page); "2026-02-31" silently rolls forward to Mar 3 (wrong deadline,
    // wrong month bucket, wrong sitemap/RSS). Round-trip the parse to catch both.
    const d = new Date(c.deadline + 'T00:00:00');
    const roundTrip = isNaN(d) ? '' :
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    if (roundTrip !== c.deadline) {
      err(`"${label}" has a non-existent calendar date: "${c.deadline}" — check the month (01–12) and day`);
    }
  }

  // Category is required and must be in list
  if (!c.category) {
    err(`"${label}" is missing category. Valid: ${VALID_CATEGORIES.join(', ')}`);
  } else if (!VALID_CATEGORIES.includes(c.category)) {
    err(`"${label}" has unknown category: "${c.category}". Valid: ${VALID_CATEGORIES.join(', ')}`);
  }

  // Location format: "City, Country" or "City, State, USA" or "Online" or ""
  const loc = c.location || '';
  if (loc && loc !== 'Online') {
    const parts = loc.split(',').map(s => s.trim());
    if (parts.length < 2) {
      err(`"${label}" has invalid location format: "${loc}" — must be "City, Country" or "City, State, USA" or "Online"`);
    }
    const country = parts[parts.length - 1];
    if (COUNTRY_ALIASES[country]) {
      err(`"${label}" uses "${country}" — should be "${COUNTRY_ALIASES[country]}"`);
    }
    // GUARD: a US state must NEVER sit in the country slot. If the trailing
    // ", USA" is dropped (e.g. "Lanesboro, MN" or "Lanesboro, Minnesota"), the
    // state name/abbr becomes the "country", spawning a bogus single-segment
    // page (/mn/, /minnesota/) that mixes US states in among real countries.
    // The correct home for a US location is /united-states/<state>/, so force
    // the "City, ST, USA" shape here.
    if (usStateNames[country]) {
      err(`"${label}" has US state "${country}" in the country slot: "${loc}" — a US state is not a country. Append ", USA" → "${loc}, USA"`);
    } else if (stateNameToAbbr[country]) {
      err(`"${label}" has US state name "${country}" in the country slot: "${loc}" — a US state is not a country. Use "City, ${stateNameToAbbr[country]}, USA"`);
    }
    // GUARD: the country slot must be a bare country name — no parentheticals
    // like "USA (open internationally)" or "Spain (international applicants)",
    // which also mint junk country pages. Move such notes into eligibility.
    if (/[()]/.test(country)) {
      err(`"${label}" has a parenthetical in the country slot: "${country}" — the last location part must be a bare country (put notes in eligibility)`);
    }
    // US locations MUST include a state: "City, ST, USA". A 2-part "City, USA"
    // renders a chip labeled with the city but links to the country page (the
    // US-states list), not the city's state — confusing, since there are no
    // per-city pages. Force the state so the chip resolves to a state page.
    if (country === 'USA') {
      if (parts.length < 3) {
        err(`"${label}" has US location "${loc}" missing a state — must be "City, ST, USA" (e.g. "Chicago, IL, USA")`);
      } else {
        // US locations must use a real 2-letter state abbreviation — not a full
        // state name, and not an invalid 2-letter code (e.g. "XX"), which would
        // mint a junk /united-states/xx/ state page.
        const state = parts[parts.length - 2];
        if (state.length > 2) {
          err(`"${label}" uses full state name "${state}" — must use 2-letter abbreviation (e.g. NY, CA, TX)`);
        } else if (!usStateNames[state.toUpperCase()]) {
          err(`"${label}" uses unknown US state code "${state}" in "${loc}" — must be a valid 2-letter abbreviation (e.g. NY, CA, TX)`);
        }
      }
    } else if (!validCountries.has(country)) {
      // GUARD: the country slot must be a recognized country. Anything else — a
      // typo ("Germny"), a region, a US state that slipped past the checks above —
      // would mint a junk single-segment page mixed in among real countries.
      // If this is a genuinely new, correctly-spelled country, add it to
      // validCountries in shared.js; UK locations must use "United Kingdom".
      err(`"${label}" has unrecognized country "${country}" in "${loc}" — not in validCountries (shared.js). Fix the spelling, or add it there if it's a real new country.`);
    }
  }

  // Fee: reject "Check website" — if fee is unknown, leave it empty
  if (c.fee && /^check\s*(the\s*)?website$/i.test(c.fee.trim())) {
    err(`"${label}" has fee "Check website" — leave fee empty ("") if unknown`);
  }

  // Instagram format: must start with @ or be empty
  if (c.instagram && !c.instagram.startsWith('@')) {
    err(`"${label}" has invalid instagram: "${c.instagram}" — must start with @`);
  }

  // The call's link and the Submit-via link must be http(s): a "javascript:" value copied from a page would become a
  // clickable link (escaping does not stop a URL scheme).
  if (c.url && !isValidHttpUrl(c.url)) err(`"${label}" has invalid url: "${c.url}" — must be an http(s) URL`);
  // ANNOUNCED (owner, 2026-11-28): the names the organiser announced once results were out, each group under the label as
  // printed ("" → the page prints "Announced") with the organiser's page; a name once per group; at most 150 names in all
  // ("if a contest awards 900 artists that's a garbage contest… one or few winners and mentions": a contest announcing more
  // is a mass-award contest and records none).
  if (c.announced !== undefined) {
    if (!Array.isArray(c.announced) || !c.announced.length) err(`"${label}" announced must be a non-empty list`);
    else {
      let total = 0;
      // An English-language site (owner 2026-12-04: "why are these names in hebrew?!"): labels and names in Latin letters,
      // accents composed. A name the organizer prints only in another script is recorded as none (scripts/RESULTS-BRIEF.md).
      const latinOnly = s => /^[\p{Script=Latin}\p{M}\p{N}\p{P}\p{Zs}\p{Sc}\p{Sm}]*$/u.test(s) && s === s.normalize('NFC');
      c.announced.forEach((g, i) => {
        if (g && typeof g.label === 'string' && !latinOnly(g.label)) err(`"${label}" announced[${i}] label "${g.label}" is not in English — write the heading in English`);
        if (!g || typeof g.label !== 'string') err(`"${label}" announced[${i}] has no label string`);
        else if (/^\p{Ll}/u.test(g.label)) err(`"${label}" announced[${i}] label "${g.label}" must start with a capital letter (owner 2026-11-28: "the 27" read as a mistake)`);
        else if (/:\s*$/.test(g.label) || g.label.length > 100 || g.label !== g.label.trim()) err(`"${label}" announced[${i}] label "${g.label}" must be the heading as printed: no colon at the end, at most 100 characters`);
        // TONE.md 'Capitals' (owner 2026-12-02: "now you're screaming with caps lock in winners"): a label is in the site's
        // sentence case and house style like every heading — never in capitals as an organizer's page sets it.
        else if (labelCase && labelCase.shouts(g.label)) err(`"${label}" announced[${i}] label "${g.label}" is in capitals — write it in sentence case ("Honorable mention", "First place"; a prize's own name keeps its capitals: "Mayor of Waverley Prize")`);
        else if (labelCase && labelCase.houseStyle(g.label) !== g.label) err(`"${label}" announced[${i}] label "${g.label}" is not in the house style — write "${labelCase.houseStyle(g.label)}"`);
        if (!g || !isValidHttpUrl(g.url)) err(`"${label}" announced[${i}] url must be an http(s) URL`);
        if (!g || !Array.isArray(g.names) || !g.names.length || g.names.some(n => typeof n !== 'string' || !n.trim())) { err(`"${label}" announced[${i}] needs names`); return; }
        const low = g.names.map(n => n.trim().toLowerCase());
        if (new Set(low).size !== low.length) err(`"${label}" announced[${i}] repeats a name`);
        g.names.forEach(n => {
          if (!latinOnly(n)) err(`"${label}" announced name "${n}" is not in Latin letters \u2014 the organizer's own Latin form, or no names`);
          if (/[A-Za-z]/.test(n) && /[\u0370-\u03ff\u0400-\u04ff]/.test(n)) err(`"${label}" announced name "${n}" mixes Latin with Cyrillic or Greek letters`);
          if (/https?:|www\.|@/i.test(n)) err(`"${label}" announced name "${n}" holds an address or link`);
          if (nameCase(n) !== n) err(`"${label}" announced name "${n}" must be written "${nameCase(n)}" (owner: capital first letters)`);
        });
        total += g.names.length;
      });
      if (total > 150) err(`"${label}" announces ${total} names — more than 150 is a mass-award contest: record none`);
    }
  }
  if (c.winners !== undefined) err(`"${label}" has "winners": the announced names go in "announced"`);
  if (c.submitUrl && !isValidHttpUrl(c.submitUrl)) {
    err(`"${label}" has invalid submitUrl: "${c.submitUrl}" — must be an http(s) URL`);
  }
  // For OPEN calls, if submitVia names a SaaS submission platform a submitUrl is
  // mandatory — otherwise the rendered link can only fall back to email/website,
  // never the platform the label promises. (Closed calls render label-only, no
  // link, so they're exempt. Generic labels like "Official website" are exempt:
  // the renderer falls those back to the call's official url, never to mailto.)
  if (c.submitVia && !c.submitUrl && isCallOpen(c.deadline) && submitViaIsPlatform(c.submitVia)) {
    err(`"${label}" submitVia is "${c.submitVia}" (a submission platform) but has no submitUrl — add the platform URL or relabel (e.g. "Official website").`);
  }

  // Eligibility tag format
  (c.eligibility || []).forEach(e => {
    if (e.length > 30 || /[^a-z0-9-]/.test(e)) {
      err(`"${label}" has invalid eligibility tag: "${e}" — lowercase alphanumeric and hyphens only`);
    }
  });

  // Prize: warn if has value but derives no category (might be missing a pattern)
  if (c.prize && c.prize !== '') {
    const pCats = derivePrizeCategories(c.prize);
    if (pCats.length === 0) {
      err(`"${label}" has prize "${c.prize}" that matches no prize category. Update derivePrizeCategories().`);
    }
  }

  // ── TAGS AND LENGTH — owner 2026-11-16: "tags is for 1 or sometimes 2 words not whole
  // sentences" and descriptions "started as 2-3 sentences now is 2-3 screens full of text".
  // These limits are the owner's, not a style preference: do not loosen them, and do not
  // get round them (no " + " tricks, no moving text into another chip). Put detail into
  // the description, within its own limit.
  // Applies to every call added from 2026-11-16 on (owner: change the rule, don't rewrite
  // the existing ones). Older calls keep their text; their long tags are shortened on
  // display by the chip fallbacks in shared.js.
  const strictRow = (c.dateAdded || '') >= '2026-11-16';
  if (strictRow) {
    if (c.prize) {
      const pparts = splitPrizeParts(c.prize);
      if (pparts.length > 3) err(`"${label}" prize has ${pparts.length} tags — at most 3 (split on " + ")`);
      pparts.forEach(p => {
        if (!tagFits(p) || /[()–;:]/.test(p)) err(`"${label}" prize tag "${p}" is too long — a tag is 1-2 words and at most ${TAG_MAX_CHARS} characters (an amount like "$1,000" counts as one word), with no brackets, dashes or colons. Put the detail in the description.`);
      });
    }
    cardTagTexts(c).forEach(t => {
      const maxW = t.kind === 'location' ? 3 : TAG_MAX_WORDS;
      if (t.kind !== 'prize' && t.kind !== 'fee' && !tagFits(t.text, maxW)) err(`"${label}" ${t.kind} tag "${t.text}" is too long — tags are 1-2 words (a place 3), at most ${TAG_MAX_CHARS} characters.`);
    });
    const dWords = (c.description || '').trim().split(/\s+/).filter(Boolean).length;
    const dSent = (c.description || '').replace(/\b(e\.g|i\.e|etc|St|Dr|Mr|Mrs|Ms|No|vs|approx|incl|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec|U\.S|U\.K|Inc|Ltd|Co|Ave|Mt|ca)\./g, '$1').trim().split(/(?<=[.!?])\s+(?=[A-Z0-9"“(])/).filter(Boolean).length;
    if (dWords > 75 || dSent > 3) err(`"${label}" description is ${dWords} words / ${dSent} sentences — at most 3 sentences and 75 words (aim for 2-3 sentences, 40-60 words). Keep what is offered, who can apply, and the one catch; the tags already show deadline, fee and prize.`);
    if (/\n/.test(c.description || '')) err(`"${label}" description has a line break — one short paragraph only`);
    // Details list (owner, 2026-11-23): every value fits on one line on a desktop screen.
    // The text column stops growing at a 1440 px window (rows 1352 px, a value gets 75%,
    // about 98 characters); 90 keeps 1280 px laptops on one line too. New calls only,
    // from 2026-11-23 19:00 UTC: older calls keep their text.
    if ((c.dateAdded || '') >= '2026-11-23T19') {
      for (const [field, v] of [['fee', c.fee], ['requirements', c.requirements], ['ai', c.ai], ['resultsDate', c.resultsDate], ['location', c.location]]) {
        if (v && v.length > 90) err(`"${label}" ${field} is ${v.length} characters — a details value is at most 90 (one line on a desktop screen). Keep the core fact (for a fee: the basic entry price) and put the rest in the description.`);
      }
    }
  }
  // SUMMARY, every call (2026-12-02: all 1,539 summaries that broke it were rewritten as one sentence by the editors;
  // owner "you decide"). One sentence (TONE.md 'Length'): the summary is the card line and the call page's meta
  // description. Abbreviations and a person's initial ("James J. Richey") do not end a sentence.
  {
    const sWords = (c.summary || '').trim().split(/\s+/).filter(Boolean).length;
    const sSent = (c.summary || '').replace(/\b(e\.g|i\.e|etc|St|Dr|Mr|Mrs|Ms|No|vs|approx|incl|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec|U\.S|U\.K|Inc|Ltd|Co|Ave|Mt|ca)\./g, '$1').replace(/\b([A-Z])\.(?= [A-Z])/g, '$1').trim().split(/(?<=[.!?])\s+(?=[A-Z0-9"“(])/).filter(Boolean).length;
    if (sWords > 25 || (c.summary || '').length > 140 || sSent > 1) err(`"${label}" summary is ${sWords} words / ${(c.summary || '').length} chars / ${sSent} sentences — one sentence, at most 25 words and 140 characters; the tags already show deadline, fee and prize`);
  }
  // RESULTS (owner, 2026-11-25, the Results due pages): a new call's results date is one the Results pages can place —
  // "December 23, 2026", "Around December 9, 2026", "December 11–13, 2026", "By December 1, 2026", "December 2026",
  // "Late December 2026", "Within 2 weeks of the deadline" — or a season ("Spring 2027"). Calls added from 2026-11-26.
  if ((c.dateAdded || '') >= '2026-11-26' && c.resultsDate && !resultsWhen(c) && !/^(?:(?:early|mid-?|late) )?(?:spring|summer|fall|autumn|winter) \d{4}$|^Announced(?: [A-Z][a-z]+ \d{1,2}, \d{4})?$|^Cancelled$|^To be announced$/i.test(c.resultsDate.trim()))
    err(`"${label}" resultsDate "${c.resultsDate}" cannot be placed in a month — write "December 23, 2026", "Late December 2026", "By December 1, 2026", "Within 2 weeks of the deadline" or a season ("Spring 2027"); once out, "Announced" or "Announced October 30, 2026"; "Cancelled"; "To be announced"`);
  // FEES AND MEMBERSHIP: every call, open or closed (owner, 2026-11-25: "every call must be accurate").
  // FEES (owner, 2026-11-25: "if something is paid at the end its not free"): `fee` is what it costs to enter; every
  // other payment the artist must make — if selected or accepted, a membership or subscription needed to enter, more
  // images beyond free ones, a deposit — goes in `additionalFees`, saying what it is and when it is paid. Not fees:
  // sales commission, the artist's own shipping, travel, materials or framing, optional donations. Every call.
  if (c.fee && /\bif (?:selected|accepted|chosen|shortlisted)\b|\bon (?:acceptance|selection)\b|\bper (?:accepted|selected)\b|\b(?:membership|subscription) (?:is )?required\b/i.test(c.fee))
    err(`"${label}" fee "${c.fee}" carries a cost that is not the entry fee — move it to additionalFees, saying what it is and when it is paid`);
  if (c.fee && /^free/i.test(c.fee.trim()) && /(?:[£$€¥]|\b(?:CAD|AUD|NZD|USD|GBP|EUR|CHF|SEK|DKK|NOK|ISK|PLN|CZK|JPY|INR|ZAR|MXN|BRL)\b|\b[A-Z]{1,3}\$)\s?\d/.test(c.fee) && !/optional|voluntary|non-compulsory|suggested/i.test(c.fee))
    err(`"${label}" fee "${c.fee}" says Free but carries an amount — a cost goes in additionalFees (or the entry is not free)`);
  if (c.additionalFees !== undefined && (typeof c.additionalFees !== 'string' || !c.additionalFees.trim() || /^free\b/i.test(c.additionalFees.trim())))
    err(`"${label}" additionalFees must name a cost ("$150 hanging fee if selected", "$45/year WEAD membership"); leave the field out when there is none`);
  // ONE FORMAT (owner, 2026-11-25: "whatever format you have you must stick to that one"; TONE.md "Fees"):
  // amount first, then what it is, then when ("if selected"); items joined by "; "; never "required".
  const FEE_AMT = /^(?:[£$€¥₹]|R(?=\d)|[A-Z]{1,3}\$|(?:CHF|SEK|DKK|NOK|ISK|PLN|CZK|HUF|RON|JPY|INR|ZAR|MXN|BRL|ARS|TWD|MYR|KRW|THB|PHP|IDR|TRY|ILS|AED) )\d/;
  if (c.fee && !/^(?:Free\b|Pay what you can\b|Fee \(amount not stated\)|Not stated$)/.test(c.fee) && !FEE_AMT.test(c.fee))
    err(`"${label}" fee "${c.fee}" must start with Free, the amount ("$30", "CA$65", "DKK 100"), "Pay what you can" or "Fee (amount not stated)"`);
  if (c.fee && /\baddl\b|\bper (?:extra|additional)\b|\beach extra\b|\/\s?\d+ ?(?:images|works|photos)|^PWYC|^From |\+\s?[£$€][\d.,]+ each/i.test(c.fee))
    err(`"${label}" fee "${c.fee}" — write "$35 for 5 images, $5 each additional" (not addl, per extra, /5 images, + $5 each, PWYC, From)`);
  // MEMBERSHIP, both or neither: the tag membership-required (who can apply) and a fee item naming the membership or
  // subscription needed to apply (no "if selected") always come together. The call page shows it once, under
  // Additional fees; the card shows the tag.
  const memberTag = (c.eligibility || []).includes('membership-required');
  const memberFee = (c.additionalFees || '').split('; ').some(i => /\b(?:membership|subscription)\b/i.test(i) && !/\bif (?:selected|shortlisted)\b/i.test(i));
  if (memberTag && !memberFee) err(`"${label}" is tagged membership-required but additionalFees names no membership ("$45/year WEAD membership", or "HCP membership (amount not stated)")`);
  if (memberFee && !memberTag) err(`"${label}" additionalFees names a membership needed to apply ("${c.additionalFees}") — add the eligibility tag membership-required (a member DISCOUNT is not a fee)`);
  if (c.additionalFees) for (const item of c.additionalFees.split('; ')) {
    if (!FEE_AMT.test(item) && !/^[A-Z][^;]*\((?:[^)]*, )?(?:amount not stated|pay what you can)\)$/.test(item))
      err(`"${label}" additional fee "${item}" must start with the amount ("$150 hanging fee if selected", "$45/year WEAD membership") or end "(amount not stated)"`);
    if (/\brequired\b|\bif accepted\b|\bon acceptance\b|\bnot published\b/i.test(item))
      err(`"${label}" additional fee "${item}" — no "required" (every additional fee must be paid), "if selected" not "if accepted", "(amount not stated)"`);
  }
  if (c.additionalFees && c.additionalFees.length > 90)
    err(`"${label}" additionalFees is ${c.additionalFees.length} characters — a details value is at most 90 (one line on a desktop screen)`);
  // ONE FORMAT, every call (owner, 2026-11-25: "whatever format you have you must stick to that one"; TONE.md "Fees").
  // The whole fee is read, not only how it starts: amount, then "per …" or "for N …", then ", $5 each additional" /
  // ", $45 for 10" / ", $80 per series", then one bracket note (commas inside). Ranges with an en dash; CA$ not "$20 CAD".
  // A range: the symbol on both ends ("€15–€35"); a currency code once ("SEK 250–500").
  const SYM = String.raw`(?:(?:CA|A|NZ|S|HK)?\$|£|€|¥|₹|R(?=\d))\d[\d,]*(?:\.\d\d?)?`, NUM = String.raw`\d[\d,]*(?:\.\d\d?)?`;
  const AR = String.raw`(?:${SYM}(?:–${SYM})?|[A-Z]{3} ${NUM}(?:–${NUM})?)\+?`, U = String.raw`[a-z][a-z\- ]*`, N = String.raw`\d+(?:–\d+)?`;
  const FEE_SHAPE = new RegExp(String.raw`^(?:Not stated|Pay what you can|Fee \(amount not stated\)|Free(?: \((?:\d+|one) [a-z ]+\)| \(voluntary(?: ${AR})? donation\))?|${AR}(?: per ${U}| for (?:up to )?${N}(?: ${U})?)?(?:, ${AR} (?:each additional(?: ${U})?|per ${U}|for (?:up to )?${N}(?: ${U})?))*(?: \([^();]*\))?)$`);
  if (c.fee && !FEE_SHAPE.test(c.fee))
    err(`"${label}" fee "${c.fee}" is not in the one format (TONE.md "Fees"): "$30", "$30 per image", "$35 for 5 images, $5 each additional", "$40 for 5 images, $45 for 10", "$35 ($25 members, $45 after Dec 1)", "Free (1 image)", "Free (voluntary €10 donation)" — one bracket note at the end, commas inside`);
  for (const [field, v] of [['fee', c.fee], ['additionalFees', c.additionalFees]]) {
    if (v && /\d\s?-\s?(?:[£$€¥₹]|[A-Z]{1,3}\$)?\d/.test(v)) err(`"${label}" ${field} "${v}" — a range takes an en dash with the symbol on both ends ("$35–$55")`);
    if (v && /\d\s?(?:CAD|AUD|USD|NZD|SGD|HKD)\b|\b(?:CAD|AUD|USD|NZD)\s?\$/.test(v)) err(`"${label}" ${field} "${v}" — write CA$20, A$35, $95 (not "$20 CAD", "AUD$35", "$95 USD")`);
  }
});
if (hasErrors) { console.error('\nFix errors above before generating.'); process.exit(1); }

// Auto-fill dateAdded for entries missing it, then write back
const dateAddedToday = new Date().toISOString();
let dateAddedCount = 0;
data.calls.forEach(c => {
  if (!c.dateAdded) { c.dateAdded = dateAddedToday; dateAddedCount++; }
});
if (dateAddedCount > 0) {
  // PRIVACY: no organiser address belongs on a call row (contacts stay in the private scripts/outreach store and are
  // never read to build pages). The replacer is a guard: any `email` key a job wrote is dropped from the PUBLIC
  // data.json.
  fs.writeFileSync('data.json', JSON.stringify(data, (k, v) => k === 'email' ? undefined : v, 2) + '\n');
  console.log(`  Auto-filled dateAdded="${dateAddedToday}" on ${dateAddedCount} entries`);
}

const SITE = 'https://opencalls.monographica.com';
const YEAR = new Date().getFullYear();
const TITLE_SUFFIX = ' - Monographica';
const RESERVED = ['index', 'style', 'data', 'favicon', 'apple-touch-icon', 'og-image', 'bg', 'call-detail', 'cards', 'generate-pages', 'sitemap', 'CNAME', 'robots', '404', 'photography', 'exhibitions', 'grants', 'residencies', 'zines', 'education', 'categories', 'locations', 'organizations', 'free', 'paid', 'fees', 'prize', 'united-states', 'eligibility', 'browse', 'deadlines', 'submit', 'submit-via', 'about', 'entry-fee', 'requirements', 'ai-policy', 'archive', 'new', 'page', 'past', 'search-index', 'results', 'jury', 'legal', 'search', 'search-core', 'search-page', 'contact', 'artists'];
const MANUAL_FILES = ['index.html', '404.html'];
const _now = new Date();
const TODAY = _now.getFullYear() + '-' + String(_now.getMonth() + 1).padStart(2, '0') + '-' + String(_now.getDate()).padStart(2, '0');
const openCalls = data.calls.filter(c => c.deadline === 'Continuous' || c.deadline >= TODAY);
function isOpen(c) { return c.deadline === 'Continuous' || c.deadline >= TODAY; }

// === HOUSE STYLE GATE (owner, 2026-11-30: one editorial voice, "american 100%", dates "use it consistently") — the
// mechanical part of TONE.md 'House style' (American spelling, "January 31, 2027", dashes, numbers, %, times, straight
// quotes) holds for every title, summary, description and prose: the rules (scripts/house-style/, private, by the copy
// editor) must find nothing left to change. Names, quotations and sizes are held back by the rules. The jobs run
// `node scripts/house-style.js` before every build, which applies them. A checkout without the private scripts skips it.
{
  let hs = null;
  try { hs = require('./scripts/house-style/mechanical.js'); } catch (e) { console.warn('  House style gate: skipped (no scripts/house-style/)'); }
  if (hs) {
    const { edits } = hs.run(data);
    if (edits.length) {
      console.error(`\nFATAL: HOUSE STYLE — ${edits.length} text(s) not in the house style (TONE.md 'House style'). Run: node scripts/house-style.js, then build again.`);
      edits.slice(0, 20).forEach(e => console.error(`  - ${e.slug} ${e.field} (${e.rule}): "${e.old}" → "${e.new}"`));
      process.exit(1);
    }
    console.log(`  House style gate: ${data.calls.length} calls' titles, summaries, descriptions and prose in the house style`);
  }
}

// === FACT GATE (owner, 2026-11-30: "if factual mistakes are real then change them") — TONE.md 'Facts — one value,
// settled'. An editorial read of every call found 184 factual errors no job had caught; what a build can measure is
// refused here on every call: a date that does not exist, a weekday that is not its date's, a summary whose closing date
// is not the deadline, one call listed twice (scripts/fact-gate.js, private). A checkout without it skips the gate.
{
  let fg = null;
  try { fg = require('./scripts/fact-gate.js'); } catch (e) { console.warn('  Fact gate: skipped (no scripts/fact-gate.js)'); }
  if (fg) {
    const errs = fg.check(data, TODAY);
    if (errs.length) {
      console.error(`\nFATAL: FACT GATE — ${errs.length} fact(s) that cannot be true (TONE.md 'Facts — one value, settled'). Settle each on the organizer's page, fix every field that states it, then build again.`);
      errs.slice(0, 30).forEach(e => console.error(`  - ${e}`));
      process.exit(1);
    }
    console.log(`  Fact gate: ${data.calls.length} calls — every date exists, every weekday matches, summaries close on the deadline, one listing per call`);
  }
}

// === JURY GATE (data) — a wrong link shows a person as juror of a call they did not judge; the build refuses every
// state that could print one. Every call, every person, every build. Gate numbers are the SPEC's (D-build/SPEC.md §5).
{
  const errs = [];
  const fold = s => personSlug(s);
  const linkedCalls = new Map(juryData.people.map(p => [p.id, []]));
  // What a job does about it (the update and verify jobs read these lines): jury and juryPeople change together.
  const TOGETHER = `jury and juryPeople change together, one value per entry at the same place: a person id (node scripts/jury-match.js 'Name', then scripts/jury-add.js or scripts/jury-link.js) or not-person for a group; every person entry is linked (TONE.md 'Jury')`;
  // G1 shape, G2 ids, G3 the name is in the entry
  data.calls.forEach(c => {
    const at = `${c.slug}`;
    if (c.jury !== undefined && !(Array.isArray(c.jury) && c.jury.every(j => typeof j === 'string' && j.trim()))) errs.push(`G1 ${at}: jury must be a list of non-empty texts, or absent`);
    const n = Array.isArray(c.jury) ? c.jury.length : 0;
    if (!n) { if (c.juryPeople !== undefined) errs.push(`G1 ${at}: juryPeople without a jury`); return; }
    if (!Array.isArray(c.juryPeople)) { errs.push(`G1 ${at}: jury has ${n} entries but no juryPeople — ${TOGETHER}`); return; }
    if (c.juryPeople.length !== n) {
      errs.push(`G1 ${at}: jury has ${n} entries, juryPeople ${c.juryPeople.length} — ${TOGETHER}`);
      c.juryPeople.forEach(v => { if (linkedCalls.has(v)) linkedCalls.get(v).push(c); });   // not also "no call names them" (G5)
      return;
    }
    const seen = new Set();
    c.juryPeople.forEach((v, i) => {
      if (JURY_PLAIN.includes(v)) return;
      const p = juryById.get(v);
      if (!p) { errs.push(`G2 ${at}#${i}: "${v}" is neither a person in jury.json nor not-person — a name on a call is linked, or it is not on the call; ${TOGETHER}`); return; }
      if (seen.has(v)) errs.push(`G2 ${at}#${i}: ${v} (${p.name}) is linked twice in one jury`);
      seen.add(v);
      if (!juryNameSpan(c.jury[i], p.names)) errs.push(`G3 ${at}#${i}: "${c.jury[i]}" does not name ${v} (${p.names.join(' / ')}) — a shifted juryPeople (an entry edited, added or removed without its value), or the same person spelt anew (add the spelling: node scripts/jury-link.js); ${TOGETHER}`);
      linkedCalls.get(v).push(c);
    });
  });
  // G4 the register itself
  const KEYS = new Set(['id', 'slug', 'name', 'names', 'distinguish', 'formerSlugs', 'summary', 'summaryCalls']);
  const ids = new Set(), slugs = new Map();
  let retired = new Set();
  // retired-slugs.txt is written by jury-prune.js on the first retirement: no file with the store present means none yet;
  // no store at all means the G4 retired-slug check cannot run, and the build says so (as G10 does).
  try { retired = new Set(fs.readFileSync(`${JURY_PRIVATE_DIR}/retired-slugs.txt`, 'utf8').split('\n').map(s => s.trim()).filter(Boolean)); }
  catch (e) { if (!fs.existsSync(`${JURY_PRIVATE_DIR}/evidence.tsv`)) console.log(`  Jury retired-slug check: SKIPPED — ${JURY_PRIVATE_DIR}/ not linked into this checkout`); }
  const claim = (slug, who) => { if (slugs.has(slug)) errs.push(`G4 slug "${slug}" is used by ${slugs.get(slug)} and ${who}`); else slugs.set(slug, who); };
  juryData.people.forEach(p => {
    const who = `${p.id} (${p.name})`;
    // G9 only what a page shows: no other key, no address, link or phone number in any value
    Object.keys(p).forEach(k => { if (!KEYS.has(k)) errs.push(`G9 ${who}: key "${k}" — jury.json holds only ${[...KEYS].join(', ')}; research stays in ${JURY_PRIVATE_DIR}/`); });
    const vals = [p.name, p.distinguish, ...(p.names || [])].filter(v => v !== undefined);
    vals.forEach(v => { if (typeof v !== 'string' || /@|https?:|www\.|\d[\d ()+.-]{6,}\d/.test(v)) errs.push(`G9 ${who}: "${v}" is not a plain name`); });
    // the written summary: page text only — no address, link or number; summaryCalls: the calls it was written for
    if (p.summary !== undefined && (typeof p.summary !== 'string' || !p.summary.trim() || /@|https?:|www\.|\d[\d ()+.-]{6,}\d/.test(p.summary))) errs.push(`G9 ${who}: summary must be plain page text`);
    // a slug that is no call any more (a call removed) makes the summary STALE, not an error: the page falls back
    if (p.summary !== undefined && !(Array.isArray(p.summaryCalls) && p.summaryCalls.length && p.summaryCalls.every(sl => typeof sl === 'string' && /^[a-z0-9-]+$/.test(sl)))) errs.push(`G9 ${who}: summary needs summaryCalls, the list of the slugs of the calls it was written for`);
    if (p.summaryCalls !== undefined && p.summary === undefined) errs.push(`G9 ${who}: summaryCalls without a summary`);
    if (!/^p\d{5}$/.test(p.id || '')) errs.push(`G4 ${who}: id must be p + 5 digits`);
    if (ids.has(p.id)) errs.push(`G4 ${who}: id used twice`);
    ids.add(p.id);
    if (!Array.isArray(p.names) || !p.names.length || !p.names.includes(p.name)) errs.push(`G4 ${who}: names must list every spelling the calls print, the name included`);
    const base = personSlug(p.name || '');
    if (!(p.slug === base || new RegExp(`^${base}-[2-9]\\d*$`).test(p.slug || ''))) errs.push(`G4 ${who}: slug "${p.slug}" must be "${base}" (or "${base}-2", "-3" for a second person of this name)`);
    if (['page', 'past'].includes(p.slug)) errs.push(`G4 ${who}: slug "${p.slug}" is a list path`);
    claim(p.slug, who);
    (p.formerSlugs || []).forEach(f => { if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(f)) errs.push(`G4 ${who}: former slug "${f}" is not a slug`); claim(f, `${who} (former)`); });
    [p.slug, ...(p.formerSlugs || [])].forEach(sl => { if (retired.has(sl)) errs.push(`G4 ${who}: slug "${sl}" was retired (a removed person's page) and is never given again`); });
    // G5 no person without a call
    if (!linkedCalls.get(p.id).length) errs.push(`G5 ${who}: no jury entry links to this person — run node scripts/jury-prune.js (removes the record; a published person's slug is retired in ${JURY_PRIVATE_DIR}/retired-slugs.txt)`);
  });
  // G6 one name, two people: each carries the organiser that tells them apart, from our own data
  const byName = new Map();
  juryData.people.forEach(p => { const k = fold(p.name || ''); if (!byName.has(k)) byName.set(k, []); byName.get(k).push(p); });
  byName.forEach(group => {
    if (group.length < 2) return;
    const labels = new Set();
    group.forEach(p => {
      const orgs = new Set(linkedCalls.get(p.id).map(c => c.org));
      if (!p.distinguish) errs.push(`G6 ${p.id} (${p.name}): ${group.length} people share this name — each needs distinguish, an organiser of their own calls`);
      else if (!orgs.has(p.distinguish)) errs.push(`G6 ${p.id} (${p.name}): distinguish "${p.distinguish}" is not an organiser of this person's calls (${[...orgs].join(', ')})`);
      if (labels.has(juryLabel(p))) errs.push(`G6 ${p.id}: "${juryLabel(p)}" does not tell this person apart`);
      labels.add(juryLabel(p));
    });
  });
  // G10 evidence (private): every link has a source row; a person on 2+ calls has an identity row. Skipped, and said
  // so, where the private store is not there (a checkout without scripts/jury/).
  const evPath = `${JURY_PRIVATE_DIR}/evidence.tsv`;
  if (fs.existsSync(evPath)) {
    const rows = fs.readFileSync(evPath, 'utf8').split('\n').slice(1).filter(Boolean).map(l => l.split('\t'));
    const has = new Map(rows.map(r => [`${r[0]}\t${r[1]}`, (r[3] || '').trim()]));
    juryData.people.forEach(p => {
      const calls = linkedCalls.get(p.id);
      calls.forEach(c => { if (!has.get(`${c.slug}\t${p.id}`)) errs.push(`G10 ${c.slug} → ${p.id} (${p.name}): no evidence row with a URL in ${evPath}`); });
      if (calls.length > 1 && !has.get(`*\t${p.id}`)) errs.push(`G10 ${p.id} (${p.name}) is on ${calls.length} calls: no identity row ('*') with a URL that links them beyond the name`);
    });
    console.log(`  Jury evidence gate: ${rows.length} rows checked`);
  } else console.log(`  Jury evidence gate: SKIPPED — ${evPath} not found (private store not linked into this checkout)`);
  // G11 the URL space
  ['jury', 'legal'].forEach(r => { if (!RESERVED.includes(r)) errs.push(`G11 "${r}" must be in RESERVED`); });
  if (errs.length) {
    console.error(`\nFATAL: JURY — ${errs.length} problem(s); nothing was written:`);
    errs.slice(0, 40).forEach(e => console.error('  - ' + e));
    if (errs.length > 40) console.error(`  …and ${errs.length - 40} more`);
    process.exit(1);
  }
  const linked = [...linkedCalls.values()].reduce((n, l) => n + l.length, 0);
  console.log(`  Jury gate: ${juryData.people.length} people, ${linked} linked entries, every jury lined up`);
}

// Product-reset index policy: keep user browsing pages live, but only ask
// Google to index strong, current pages instead of every generated facet.
const INDEX_POLICY = {
  minCategoryOpenCalls: 5,
  minCountryOpenCalls: 5,
  minStateOpenCalls: 5
};
function robotsFor(indexable) {
  return indexable ? 'index, follow' : 'noindex, follow';
}
function shouldIndexCategoryPage(openCount) {
  return openCount >= INDEX_POLICY.minCategoryOpenCalls;
}
function shouldIndexCountryPage(country, openCount) {
  return !!country && openCount >= INDEX_POLICY.minCountryOpenCalls;
}
function shouldIndexStatePage(openCount) {
  return openCount >= INDEX_POLICY.minStateOpenCalls;
}
function shouldIndexFeePage(slug, openCount) {
  return slug === 'fees/free' && openCount >= INDEX_POLICY.minCategoryOpenCalls;
}
function setRobotsMeta(html, directive) {
  if (/<meta name="robots" content="[^"]*">/.test(html)) {
    return html.replace(/<meta name="robots" content="[^"]*">/, `<meta name="robots" content="${directive}">`);
  }
  return html.replace('<meta charset="UTF-8">', `<meta charset="UTF-8">\n  <meta name="robots" content="${directive}">`);
}

// Shared head snippets — change once, applies everywhere
const THEME_LIGHT = '#e6e6e6';   // the light page colour (--bg); was #f5f2ed, so iPhone Safari's bar sat lighter than the page
const THEME_DARK = '#151515';
// Analytics: Cloudflare Web Analytics, added at Cloudflare's edge (owner, 2026-11-26: "ok, CF" — cookie-free, no consent
// banner). Google Analytics and /analytics.js are gone; the site itself loads no analytics script.
const GA_SNIPPET = '';
// No page preloads or fetches data.json: it carries every audit note (~36 MB)
// and is for the build and the scheduled jobs only. Listing pages are complete
// static HTML; search loads the slim /search-index.js on first use.
const DATA_JSON_PRELOAD_RE = /\s*<link rel="preload" href="\/data\.json"[^>]*>/g;
const DATA_JSON_FETCH_SCRIPT_RE = /\n  <script>(?:(?!<\/script>)[\s\S])*?fetch\('\/data\.json'\)[\s\S]*?<\/script>\n/g;
const PRELOAD = `<link rel="alternate" type="application/rss+xml" title="Open Calls for Artists — Monographica" href="/feed.xml">`;
const ICONS = `<link rel="icon" href="/favicon.ico" sizes="16x16 32x32 48x48">
  <link rel="icon" href="/favicon.png" type="image/png" sizes="48x48">
  <link rel="apple-touch-icon" href="/apple-touch-icon.png">`;
const FONTS = `<link rel="preload" href="/fonts/source-serif-4-latin.woff2" as="font" type="font/woff2" crossorigin>`;
// Build BreadcrumbList JSON-LD from array of {name, url} items
function buildBreadcrumbJsonLd(items) {
  const list = [{ name: 'Home', url: SITE + '/' }, ...items];
  const ld = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    "itemListElement": list.map((item, i) => ({
      "@type": "ListItem",
      "position": i + 1,
      "name": item.name,
      "item": item.url
    }))
  };
  // "<" escaped: a scraped name holding "</script>" must not end the JSON-LD block early (as buildJsonLd does).
  return JSON.stringify(ld, null, 2).replace(/</g, '\\u003c');
}

function HEAD(opts) {
  const cssVersion = opts.cssVersion;
  const canonical = opts.canonical.endsWith('/') ? opts.canonical : opts.canonical + '/';
  const jsonLdBlocks = [];
  if (opts.jsonLd) jsonLdBlocks.push(opts.jsonLd);
  if (opts.breadcrumbs) jsonLdBlocks.push(buildBreadcrumbJsonLd(opts.breadcrumbs));
  const jsonLdHtml = jsonLdBlocks.map(ld => `<script type="application/ld+json">\n  ${ld}\n  </script>`).join('\n  ');
  // Order matters for first paint: charset first, then the render-blocking
  // stylesheet as early as possible so the CSSOM is ready before the browser
  // paints. Scripts (GA) come LAST and are deferred — a blocking script ahead
  // of the stylesheet causes a flash of unstyled content.
  return `<meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=5.0">
  <link rel="stylesheet" href="/style.css?v=${cssVersion}">
  ${FONTS}
  <meta name="theme-color" content="${THEME_LIGHT}" media="(prefers-color-scheme: light)">
  <meta name="theme-color" content="${THEME_DARK}" media="(prefers-color-scheme: dark)">
  <title>${opts.title}${TITLE_SUFFIX}</title>
  <meta name="description" content="${opts.description}">
  <link rel="canonical" href="${canonical}">
  ${ICONS}
  <meta property="og:title" content="${opts.title}${TITLE_SUFFIX}">
  <meta property="og:description" content="${opts.description}">
  <meta property="og:image" content="${SITE}/og-image.png">
  <meta property="og:url" content="${canonical}">
  <meta property="og:type" content="${opts.ogType || 'website'}">
  <meta property="og:site_name" content="Monographica">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="robots" content="${opts.robots || 'index, follow'}">
  ${jsonLdHtml}
  ${PRELOAD}
  ${GA_SNIPPET}`;
}

// Marks the current section in the header. /page/N/ is still "Open", and
// /archive/… and /new/… keep "Closed" and "New" on every page of the list.
const NAV_STATE_SCRIPT = `<script>(function(){var p=location.pathname,n=p==='/'||/^\\/page\\/\\d+\\/?$/.test(p)?'open':p.indexOf('/archive/')===0?'closed':p.indexOf('/new/')===0?'recent':p==='/browse/'||p==='/browse'?'browse':p.indexOf('/results/')===0?'results':p==='/submit/'||p==='/submit'?'submit':'';document.querySelectorAll('[data-nav]').forEach(function(a){a.classList.toggle('active',a.getAttribute('data-nav')===n)});})()</script>`;

// Shared header and footer
function buildHeader() {
  return `<header>
    <div class="header-inner">
      <a href="/" class="logo">Monographica</a>
      <nav>
        <a href="/" class="nav-link" data-nav="open">Open Calls</a>
        <a href="/new/" class="nav-link" data-nav="recent">Just Added</a>
        <a href="/results/" class="nav-link nav-desktop" data-nav="results">Results</a>
        <a href="/browse/" class="nav-link nav-desktop" data-nav="browse">Browse</a>
        <a href="/submit/" class="nav-link nav-desktop" data-nav="submit">Submit</a>
      </nav>
      <button class="search-toggle" id="searchToggle" type="button" aria-label="Search"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="square" stroke-linejoin="miter"><circle cx="11" cy="11" r="8"/><line x1="17" y1="17" x2="21" y2="21"/></svg></button>
      <button class="hamburger-click-area" type="button" aria-label="Menu" aria-expanded="false" aria-controls="mobileNav">
        <div class="hamburger"><i></i><i></i><i></i></div>
      </button>
    </div>
    <div class="mobile-nav" id="mobileNav" tabindex="-1" aria-label="Menu">
      <a href="/" data-nav="open">Open Calls</a>
      <a href="/new/" data-nav="recent">Just Added</a>
      <a href="/results/" data-nav="results">Results</a>
      <a href="/browse/" data-nav="browse">Browse</a>
      <a href="/submit/" data-nav="submit">Submit</a>
    </div>
  </header>
  <div class="global-search" id="globalSearchWrap">
    <button class="search-back" id="globalSearchBack" type="button" aria-label="Close search"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="square" width="20" height="20"><path d="M15 19l-7-7 7-7"/></svg></button>
    <input type="text" class="search-bar" id="globalSearchInput" placeholder="Search open calls&hellip;" aria-label="Search open calls" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false">
    <button class="search-clear" id="globalSearchClear" type="button" aria-label="Clear search"><svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M1 1l12 12M13 1L1 13"/></svg></button>
    <div id="globalSearchDropdown" class="global-search-dropdown search-dropdown"></div>
  </div>
  ${NAV_STATE_SCRIPT}`;
}
const HEADER = buildHeader();
// The two menus inside it (desktop row, phone sheet): kept old pages get them refreshed, and the menu gate checks every
// page against their order (owner 2026-11-28: Open Calls · Just Added · Results · Browse · Submit, the lists together).
const HEADER_NAV = HEADER.match(/<nav>[\s\S]*?<\/nav>/)[0];
const MOBILE_NAV = HEADER.match(/<div class="mobile-nav"[\s\S]*?<\/div>/)[0];
const NAV_ORDER = [...HEADER_NAV.matchAll(/data-nav="([a-z]+)"/g)].map(m => m[1]).join(' ');

// The footer links are a <nav> like the header menu, so the same rules style both: size, colour, hover, and bold on the page
// you are on (owner, 2026-11-25). The header's state script runs before the footer exists, so the footer marks its own link.
// It must not start "(function(){var p=location": the build strips scripts that do (duplicate header scripts).
const FOOTER_LINKS = `<nav class="footer-links" aria-label="Footer"><a href="/archive/">Archive</a><a href="/about/">About</a><a href="/legal/">Legal</a><a href="/feed.xml">RSS</a><a href="/submit/">Submit</a></nav>`;
const FOOTER_STATE_SCRIPT = `<script>(function(){var h=location.pathname;if(h.slice(-1)!=='/')h+='/';if(h.indexOf('/archive/')===0)h='/archive/';[].forEach.call(document.querySelectorAll('.footer-links a'),function(a){a.classList.toggle('active',a.getAttribute('href')===h)})})()</script>`;
// The copyright line carries the credit (owner, 2026-11-28): one line on desktop, "© 2026 Monographica. An independent project
// by HH."; on phones the credit is a line of its own under the copyright, without the full stop after Monographica (style.css).
const FOOTER_COPY = `<p class="footer-copy">&copy; ${YEAR} Monographica<span class="footer-stop">.</span> <span class="footer-credit">An independent project by <a href="https://hh.sh" target="_blank" rel="noopener">HH</a>.</span></p>`;
const FOOTER = `<footer class="about-section" id="footer">
      ${FOOTER_LINKS}
      ${FOOTER_STATE_SCRIPT}
      ${FOOTER_COPY}
    </footer>`;
function CARDS_SCRIPT(cssVersion) { return `<script src="/shared.js?v=${cssVersion}"></script>\n  <script src="/search-core.js?v=${cssVersion}"></script>\n  <script src="/cards.js?v=${cssVersion}"></script>\n  <script src="/search.js?v=${cssVersion}"></script>`; }

function buildBreadcrumbs(section, sectionUrl) {
  const url = sectionUrl.endsWith('/') ? sectionUrl : sectionUrl + '/';
  return `<nav class="breadcrumbs"><a href="/">All open calls</a> / <a href="${url}">${section}</a></nav>`;
}

function buildHero(breadcrumbs, title, subtitle) {
  return `<section class="hero">
      ${breadcrumbs ? breadcrumbs + '\n      ' : ''}<h1>${title}</h1>${subtitle ? `\n      <h2 class="subtitle">${subtitle}</h2>` : ''}
    </section>`;
}

// CollectionPage JSON-LD for the listing/landing pages (category, fees, eligibility,
// prize, requirements, submit-via, locations, deadlines, browse, org). Same shape
// everywhere — only name/description/url differ.
function collectionPageLd(name, description, url) {
  return JSON.stringify({ "@context": "https://schema.org", "@type": "CollectionPage", "name": name, "description": description, "url": url, "publisher": { "@type": "Organization", "name": "Monographica", "url": "https://monographica.com" } }, null, 2).replace(/</g, '\\u003c');
}

// === LISTING RULE (one rule, every listing page) ===
// 1. A listing covers every call in its facet, split across pages — open calls
//    on /x/ (soonest deadline first), past calls on /x/past/ (see PAGED LISTS).
// 2. The hero says "M accepting submissions, K closed." for the whole facet (statLine). The number shown
//    next to the page in ANY index is what its first page lists: the open
//    calls, or, when nothing is open, the past ones — listedCount().
// 3. Robots/sitemap decisions still use the OPEN count only (a page of dead
//    calls is not a search landing page). Content ≠ indexability.
// listStats() is the single place those numbers come from.
function listStats(calls) {
  const open = calls.filter(isOpen).length;
  return { total: calls.length, open, past: calls.length - open };
}

function listedCount({ total, open }) {
  return open > 0 ? open : total;
}

// The one-line count that every listing page prints under its title, so a
// visitor arriving from an index sees the same number they clicked plus the
// split. Deliberately uniform — no special-casing that could drift.
// Owner 2026-11-27: "317 calls, 69 open" mixed "open call", what every listing is, with "open", taking entries. The
// line says how many accept submissions and how many have closed, in the words the call pages use ("Submissions
// closed"); a count of nought is left out. The Count gate reads it back (STAT_LINE_RE).
function statLine({ total, open }) {
  if (!total) return '';
  const parts = [];
  if (open) parts.push(`${open} accepting submissions`);
  if (total - open) parts.push(`${total - open} closed`);
  return `${parts.join(', ')}.`;
}
// The count line follows the page sentence after any sentence end: "… organized by NEU! 1 closed." (2026-12-02: an organizer's
// name can end the sentence on "!" or "?"; the pattern read only ". ").
const STAT_LINE_RE = /(?:^|[.?!]["')]? )(?:(\d+) accepting submissions(?:, (\d+) closed)?|(\d+) closed)\.$/;
function readStatLine(text) {
  const m = String(text).trim().match(STAT_LINE_RE);
  if (!m) return null;
  return m[3] !== undefined ? { total: Number(m[3]), open: 0 } : { total: Number(m[1]) + Number(m[2] || 0), open: Number(m[1]) };
}

// Hero subtitle for a listing page: the page's prose (also its meta
// description) followed by the count line.
function listSubtitle(desc, stats) {
  const line = statLine(stats);
  return line ? `${escapeHtml(desc)} ${line}` : escapeHtml(desc);
}

// The words a page sentence is built from (2026-12-02, page descriptions): house style (TONE.md 'Numbers'), one to nine
// in words before a count noun, 10 and up in digits; lists joined "A, B and C", no serial comma.
const NUM_WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const countWord = n => n >= 0 && n < 10 ? NUM_WORDS[n] : String(n);
const countNoun = (n, one, many) => `${countWord(n)} ${n === 1 ? one : many}`;
const andList = xs => xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;
const capFirst = s => s ? s[0].toUpperCase() + s.slice(1) : s;
// A sentence's full stop, unless it already ends on one (a title ending "?", a role ending "Inc.").
const endSentence = s => /[.?!]["')]?$/.test(s) ? s : s + '.';
// A country in running text, with "the" where it takes one (TONE.md 'Names and terms').
const countryNames = {
  'USA': 'the United States', 'UK': 'the United Kingdom', 'United Kingdom': 'the United Kingdom', 'UAE': 'the United Arab Emirates', 'United Arab Emirates': 'the United Arab Emirates', 'Netherlands': 'the Netherlands', 'Czech Republic': 'the Czech Republic', 'Philippines': 'the Philippines'
};
// What a list of calls holds, counted at each build from the calls the list shows (owner 2026-11-27, the month pages):
// its kinds of call, most common first, in the site's own categories ("Exhibitions, competitions and grants").
const KIND_WORDS = { exhibition: 'exhibitions', grant: 'grants', zine: 'publications', photography: 'competitions', residency: 'residencies', education: 'education programs' };
function callKinds(calls) {
  const n = {};
  calls.forEach(c => { const w = KIND_WORDS[c.category] || 'open calls'; n[w] = (n[w] || 0) + 1; });
  return andList(Object.keys(n).sort((a, b) => (n[b] - n[a]) || a.localeCompare(b)));
}
// "from five organizers across three countries", "from 12 organizers across 4 countries": the organizers as the site
// prints them; the countries of the calls' locations (getCountry, as the country pages count them), "Online" not a
// country; one country or none: no country clause. Numbers in one series take one form (TONE.md 'Numbers'): either count
// at 10 or more puts both in digits.
function callSources(calls, { countries = true } = {}) {
  const orgs = new Set(calls.map(c => c.org).filter(Boolean)).size;
  const places = new Set(calls.map(c => getCountry(c.location)).filter(x => x && x !== 'Online')).size;
  const across = countries && places > 1;
  const digits = orgs >= 10 || (across && places >= 10);
  const n = (k, one, many) => digits ? `${k} ${k === 1 ? one : many}` : countNoun(k, one, many);
  return `from ${n(orgs, 'organizer', 'organizers')}` + (across ? ` across ${n(places, 'country', 'countries')}` : '');
}

// === INDEX RULE (one rule, every index page) ===
// Entries whose page still has an open call are listed first, with their open
// count; entries with nothing open drop into a labelled archive section at the
// bottom, with their past count. Either way the count is listedCount(): exactly
// what the first page of that listing shows. `hideArchived` leaves the archive
// section out (the organizations and locations hubs) — those pages stay live
// and are still linked from every call that names them.
const ARCHIVE_HEADING = 'Closed';   // the status pair is "accepting submissions" / "closed" (owner, 2026-11-27)

function indexItem(href, labelHtml, count) {
  return `      <a href="${href}" class="index-item"><span class="index-item-name">${labelHtml}</span><span class="dots"></span><span class="index-item-count">${count}</span></a>\n`;
}

// The letter an index files a name under: A–Z without accents ("Łukasz", "Øster" under L, O), "0-9" for the rest.
const INDEX_LETTER_BASE = { 'Ł': 'L', 'Ø': 'O', 'Æ': 'A', 'Œ': 'O', 'Đ': 'D' };   // letters NFD does not take apart
function indexLetter(label) {
  const c = label.normalize('NFD')[0].toUpperCase();
  const l = INDEX_LETTER_BASE[c] || c;
  return l >= 'A' && l <= 'Z' ? l : '0-9';
}
// A letter as a reader sees it, on /browse/ and in the headings: "0–9" with an en dash.
const letterText = l => l.replace('-', '–');

// entries: [{ href, label, total, open }] — `open` decides which section the
// entry lands in, and listedCount() is the number printed.
//   letters:  A, B, C as headings (owner 2026-11-26 20:45: "group them by ABC" / "A, B, C as headings"): the site's
//             section heading before each letter's first row, "0–9" first, then A–Z, the sort kept inside a letter;
//             the heading carries the letter's id, so /browse/'s letters (/organizations/#a) land on it.
//   allCalls: one list, no archive section, each row counting all the calls of its page — for pages that list every
//             call on one list, open first (juror pages, writePagedListing allCalls): the number is what the page lists.
function buildIndexItems(entries, opts = {}) {
  const fmt = opts.labelHtml || (l => escapeHtml(l));
  const count = e => opts.allCalls ? e.total : listedCount(e);
  const byCount = (a, b) => listedCount(b) - listedCount(a) || a.label.localeCompare(b.label);
  const byLabel = (a, b) => a.label.localeCompare(b.label);
  const sort = opts.sort === 'label' ? byLabel : opts.sort === 'given' ? null : byCount;   // 'given': keep the order passed in
  const live = opts.allCalls ? [...entries] : entries.filter(e => e.open > 0); if (sort) live.sort(sort);
  const archived = opts.allCalls ? [] : entries.filter(e => !e.open); if (sort) archived.sort(sort);
  let html = '';
  if (opts.letters) {
    const rank = l => l === '0-9' ? 0 : l.charCodeAt(0);
    live.sort((a, b) => rank(indexLetter(a.label)) - rank(indexLetter(b.label)));   // stable: the order above holds inside a letter
    let current = null;
    live.forEach(e => {
      const l = indexLetter(e.label);
      if (l !== current) { current = l; html += `      <h3 class="section-header" id="${l.toLowerCase()}">${letterText(l)}</h3>\n`; }
      html += indexItem(e.href, fmt(e.label), count(e));
    });
  } else live.forEach(e => { html += indexItem(e.href, fmt(e.label), count(e)); });
  if (archived.length && !opts.hideArchived) {
    html += `      <h3 class="section-header">${ARCHIVE_HEADING}</h3>\n`;
    archived.forEach(e => { html += indexItem(e.href, fmt(e.label), listedCount(e)); });
  }
  return html;
}

// Track generated files for cleanup at the end
const generatedFiles = new Set();
function writeFileTracked(filepath, content) {
  const dir = path.dirname(filepath);
  if (dir !== '.' && !fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(filepath, content);
  generatedFiles.add(filepath);
}

// A listing page's HTML carries a PAGED-LIST placeholder (from
// buildStaticCallList); it is written as its whole set of pages.
function writeGenerated(filepath, content) {
  const m = content.match(PAGED_LIST_RE);
  if (m) return writePagedListing(filepath, content, pagedLists[Number(m[1])]);
  writeFileTracked(filepath, content);
}

function escapeHtml(str) {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function safeJsStr(str) {
  if (!str) return '';
  return str.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/</g, '\\x3c').replace(/>/g, '\\x3e').replace(/\n/g, '\\n').replace(/\r/g, '\\r');
}

function formatDeadline(deadline) {
  if (deadline === 'Continuous') return 'Continuous';
  const d = new Date(deadline + 'T00:00:00');
  return d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
}

// A call page's meta description: the call's summary, the one sentence written to describe it (TONE.md 'Length': at most 25
// words and 140 characters; the card's text), then its deadline. 2026-12-02: it was the description's first two
// sentences cut at 157 characters — 2,527 of 2,661 call pages ended mid-sentence on "…", and a split on ". " cut "Juried
// by Dr." and "historic downtown St." into sentences of their own.
function metaDescription(call) {
  const deadline = call.deadline === 'Continuous' ? 'Rolling deadline.' : `Deadline: ${formatDeadline(call.deadline)}.`;
  return escapeHtml(endSentence(String(call.summary || call.description).trim()) + ' ' + deadline);
}

// === PAGED LISTS (one rule, every listing page) ===
// No list shows everything it ever covered on one page:
//   • /x/, /x/page/2/, … — the OPEN calls, PAGE_SIZE per page, soonest deadline
//     first, under the Ending Today / Ending Tomorrow / month headers.
//   • /x/past/, /x/past/page/2/, … — the closed ones, newest-closed first.
//     Every open page links to them.
//   • A listing with nothing open lists its past calls on /x/ itself; it has no
//     separate /past/.
// Every page is complete static HTML with the full card (tags included), so no
// listing page needs call data in the browser.
//
// Generators keep writing one HTML string per listing: buildStaticCallList()
// registers the calls and returns a placeholder, and writeGenerated() expands
// it into the pages. pagedListings records which files make up each listing,
// for the count gate.
const PAGE_SIZE = 30;
const PAGED_LIST_RE = /<!-- PAGED-LIST:(\w+) -->/;
const pagedLists = [];
const pagedListings = new Map(); // '/x/' -> { total, open, files }

// The results date as a second event in the call page's "Add to calendar" file (owner, 2026-11-28): an all-day event on the
// day the organiser named, or on the last day the words allow ("Late December 2026" → Dec 31), titled "<call> - Results",
// the organiser's words in it. None when the date names no day or month, or falls before the deadline.
// Returns page JS: '' or " + '<event text>'".
function resultsIcsEvent(call) {
  const w = resultsWhen(call);
  if (!w || w.kind === 'announced') return '';
  const day = w.kind === 'day' ? w.day : w.last;
  if (!day || call.deadline === 'Continuous' || day <= call.deadline) return '';
  const next = new Date(day + 'T00:00:00Z'); next.setUTCDate(next.getUTCDate() + 1);
  const ymd = s => s.replace(/-/g, '');
  return ` + 'BEGIN:VEVENT\\r\\nDTSTART;VALUE=DATE:${ymd(day)}\\r\\nDTEND;VALUE=DATE:${ymd(next.toISOString().slice(0, 10))}\\r\\nSUMMARY:' + icsE(t) + ' - Results\\r\\nDESCRIPTION:' + icsE('Results: ${safeJsStr(call.resultsDate)}') + '\\r\\nURL:' + u + '\\r\\nEND:VEVENT\\r\\n'`;
}

function buildStaticCallList(calls, opts = {}) {
  pagedLists.push({ calls, opts });
  return `<!-- PAGED-LIST:${pagedLists.length - 1} -->`;
}

const MONTHS_CAP = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// computeUrgency() lives in shared.js (one contract for server + client).

// Same markup as renderCard() in cards.js, which renders search results.
// note: a line under the title for this page only — on an artist page, the labels that call gave the person
// ("Honorable mention"), so the person's result shows with its call.
function renderStaticCard(call, u, mode, note) {
  const slug = call.slug || slugify(call.title);
  const title = escapeHtml(call.title) + (!call.orgInTitle ? ' · ' + escapeHtml(call.org) : '');
  return `      <div class="call-card">
        <h4 class="call-title"><a href="/${slug}/">${title}</a></h4>
        ${note ? `<p class="call-description">${escapeHtml(note)}</p>\n        ` : ''}${renderCardBody(call, { esc: escapeHtml, urgency: u, mode })}
      </div>\n`;
}

// Soonest deadline first, Continuous last.
function sortOpenCalls(calls) {
  return calls.filter(isOpen).sort((a, b) => {
    if (a.deadline === 'Continuous' && b.deadline === 'Continuous') return 0;
    if (a.deadline === 'Continuous') return 1;
    if (b.deadline === 'Continuous') return -1;
    return a.deadline.localeCompare(b.deadline);
  });
}

// Newest-closed first.
function sortPastCalls(calls) {
  return calls.filter(c => !isOpen(c)).sort((a, b) => b.deadline.localeCompare(a.deadline));
}

// Cards for one page, with a header wherever the section changes. A page that
// starts mid-section repeats that section's header at its top.
function renderSectionedCards(calls, sectionOf, mode) {
  const now = new Date();
  let html = '';
  let current = '';
  calls.forEach(c => {
    const u = computeUrgency(c, now);
    const section = sectionOf ? sectionOf(c, u) : '';
    if (section && section !== current) { current = section; html += `      <h3 class="section-header">${section}</h3>\n`; }
    html += renderStaticCard(c, u, mode);
  });
  return html;
}

// One page of an open-then-past list. "Closed" heads the first closed card, and a page that starts among the closed
// calls starts with it; with nothing open, page 1 starts straight with the closed calls. The site's status words are one
// pair everywhere, the count line's: "accepting submissions" and "closed" (owner, 2026-11-27: "we mix terms").
function renderOpenThenPast(chunk, anyOpen, k, notes) {
  const now = new Date();
  let html = '';
  let current = '', inPast = false;
  chunk.forEach(c => {
    const u = computeUrgency(c, now);
    const past = !isOpen(c);
    if (past && !inPast) { inPast = true; current = ''; if (anyOpen) html += `      <h2 class="list-heading">Closed</h2>\n`; }
    const section = past ? pastSection(c, u) : openSection(c, u);
    if (section !== current) { current = section; html += `      <h3 class="section-header">${section}</h3>\n`; }
    html += renderStaticCard(c, u, undefined, notes && notes.get(c.slug));
  });
  return html;
}

function monthSection(u) {
  return MONTHS_CAP[u.deadlineDate.getMonth()] + ' ' + u.deadlineDate.getFullYear();
}

function openSection(c, u) {
  if (c.deadline === 'Continuous') return 'Continuous';
  if (u.daysLeft === 0) return 'Ending today';
  if (u.daysLeft === 1) return 'Ending tomorrow';
  return monthSection(u);
}

function pastSection(c, u) {
  return u.daysLeft === -1 ? 'Ended yesterday' : monthSection(u);
}

function chunkCalls(calls) {
  const chunks = [];
  for (let i = 0; i < calls.length; i += PAGE_SIZE) chunks.push(calls.slice(i, i + PAGE_SIZE));
  return chunks.length ? chunks : [[]];
}

// Page k of a list rooted at `root` ('/x/' or '/x/past/').
function pageUrl(root, k) {
  return k > 1 ? `${root}page/${k}/` : root;
}

// The page links of a list: shared.js paginationHtml (one function for the built lists and /search/, owner 2026-11-28).
function paginationNav(root, current, count) {
  return paginationHtml(k => pageUrl(root, k), current, count);
}

// One page of a listing: the list in place of the placeholder, and the head
// pointed at this page. `label` names the page in its title ("Page 2",
// "Closed", …); `robots` overrides the listing's directive.
function listingPageHtml(html, listHtml, { url, label, robots }) {
  let out = html.replace(PAGED_LIST_RE, () => listHtml);
  if (label) {
    const abs = SITE + url;
    // The page's JSON-LD names the page itself, as its canonical does (2026-11-27, R1: 1,046 pages named page 1);
    // the breadcrumbs ("item") still lead to the list.
    const first = (out.match(/<link rel="canonical" href="([^"]*)"/) || [])[1];
    // Only in the page's own CollectionPage/WebPage block (its first "@type"); the WebSite block names the site.
    if (first && first !== abs) out = out.replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/g, blk =>
      /^(CollectionPage|WebPage)$/.test((blk.match(/"@type": "([^"]+)"/) || [])[1] || '') ? blk.split(`"url": "${first}"`).join(`"url": "${abs}"`) : blk);
    // Its description says which page it is, as its title does (pages 2… repeated page 1's word for word): "Page 2.", and on
    // a list's closed pages "Closed calls." and "Closed calls, page 2." (2026-12-02: a bare "Closed." read as a fragment).
    const descLabel = label.replace(/^Closed\b/, 'Closed calls');
    const redesc = (m, a, d, b) => `${a}${endSentence(d)} ${descLabel}.${b}`;
    out = out.replace(/(<meta name="description" content=")([^"]*)(")/, redesc);
    out = out.replace(/(<meta property="og:description" content=")([^"]*)(")/, redesc);
    out = out.replace(/(<link rel="canonical" href=")[^"]*(")/, (m, a, b) => a + abs + b);
    out = out.replace(/(<meta property="og:url" content=")[^"]*(")/, (m, a, b) => a + abs + b);
    const retitle = (m, a, t, b) => `${a}${t} — ${label}${TITLE_SUFFIX}${b}`;
    out = out.replace(/(<title>)([\s\S]*?) - Monographica(<\/title>)/, retitle);
    out = out.replace(/(<meta property="og:title" content=")([^"]*?) - Monographica(")/, retitle);
  }
  if (robots) out = setRobotsMeta(out, robots);
  return out;
}

// Writes a list as pages under `root`: renderPage(chunk, k, count) returns the
// list HTML for page k. Returns the files written.
function writeListPages(html, root, calls, renderPage, { labelFor, robots }) {
  const chunks = chunkCalls(calls);
  return chunks.map((chunk, i) => {
    const k = i + 1;
    const url = pageUrl(root, k);
    const file = url.slice(1) + 'index.html';
    writeFileTracked(file, listingPageHtml(html, renderPage(chunk, k, chunks.length), { url, label: labelFor(k), robots }));
    return file;
  });
}

function writePagedListing(filepath, html, { calls, opts }) {
  const base = '/' + path.dirname(filepath) + '/';
  const pastRoot = base + 'past/';
  const sections = !opts.skipSections;
  const open = sortOpenCalls(calls);
  const past = sortPastCalls(calls);
  const files = [];

  if (opts.allCalls) {
    // Juror pages (Lara, 2026-11-26): every call the person judged on one list — the open ones first (soonest first,
    // under the usual headers), then "Closed" (newest first). Paged like every list.
    const anyOpen = open.length > 0;
    files.push(...writeListPages(html, base, [...open, ...past], (chunk, k, count) =>
      renderOpenThenPast(chunk, anyOpen, k, opts.notes) + paginationNav(base, k, count),
      { labelFor: k => k > 1 ? `Page ${k}` : '' }));
    pagedListings.set(base, { total: calls.length, open: open.length, files, allCalls: true, noHeroCounts: !!opts.noHeroCounts });
    return;
  }
  if (open.length) {
    files.push(...writeListPages(html, base, open, (chunk, k, count) =>
      renderSectionedCards(chunk, sections && openSection) + paginationNav(base, k, count),
      { labelFor: k => k > 1 ? `Page ${k}` : '' }));
    if (past.length) {
      files.push(...writeListPages(html, pastRoot, past, (chunk, k, count) =>
        `      <h2 class="list-heading">Closed</h2>\n` +
        `      <p class="browse-more list-switch"><a href="${base}">See the calls accepting submissions</a></p>\n` +
        renderSectionedCards(chunk, sections && pastSection) + paginationNav(pastRoot, k, count),
        { labelFor: k => k > 1 ? `Closed, page ${k}` : 'Closed', robots: 'noindex, follow' }));
    }
  } else {
    files.push(...writeListPages(html, base, past, (chunk, k, count) =>
      renderSectionedCards(chunk, sections && pastSection) + paginationNav(base, k, count),
      { labelFor: k => k > 1 ? `Page ${k}` : '' }));
  }
  pagedListings.set(base, { total: calls.length, open: open.length, files });
}

// === Helpers that pre-render detail pages into complete static HTML (Google reads without JS); the browser does
// not re-render them. Shared card/grid logic lives in shared.js. ===


// These get filled in once detail-page data is precomputed at the top of the script
let PRECOMPUTED_COUNTRY_PAGES = new Set();
let PRECOMPUTED_ORG_PAGES = new Set();
let PRECOMPUTED_STATE_PAGES = {};

function getStaticLocationLink(location, country) {
  if (country === 'USA') {
    const parts = location.split(',');
    const state = parts.length >= 3 ? parts[parts.length - 2].trim() : '';
    if (state && PRECOMPUTED_STATE_PAGES[state]) return '/' + PRECOMPUTED_STATE_PAGES[state] + '/';
  }
    const countrySlug = countrySlugs[country] || slugify(country || '');
  if (PRECOMPUTED_COUNTRY_PAGES.has(countrySlug)) return '/' + countrySlug + '/';
  return null;
}

// Pre-renders the "More like this" block (scoreSimilarity() from shared.js) so its internal links are visible to Google.
// Titles that join words with / : | ("diptych/triptych/multiples/collage", "periscope:project:space") are one word to a
// browser and pushed call pages sideways on phones (6 pages, 2026-11-24). A break opportunity after each join lets them wrap
// there; style.css's overflow-wrap on body catches any other word too long for the screen.
function breakAfterJoins(html) {
  return html.replace(/([\/:|])(?=\S)/g, '$1<wbr>');
}

// The open calls, filtered once per list (2026-11-27, R3: testing all 2,622 calls again for each call page was 44% of
// the build); same calls, same order.
const similarOpenPool = new WeakMap();
function buildStaticSimilarCalls(call, allCalls) {
  const currentSlug = call.slug || slugify(call.title);
  if (!similarOpenPool.has(allCalls)) similarOpenPool.set(allCalls, allCalls.filter(c => isCallOpen(c.deadline)));
  const candidates = similarOpenPool.get(allCalls).filter(c => (c.slug || slugify(c.title)) !== currentSlug);
  const scored = candidates.map(c => ({ call: c, score: scoreSimilarity(call, c) }));
  scored.sort((a, b) => b.score - a.score);
  const curElig = call.eligibility || [];
  const hasEligibility = curElig.length > 0;
  const top = scored.filter(s => {
    if (s.score < 5) return false;
    if (hasEligibility) {
      const othElig = s.call.eligibility || [];
      const sharedElig = curElig.some(t => othElig.includes(t));
      const sameCategory = s.call.category === call.category;
      if (!sharedElig && !sameCategory) return false;
    }
    return true;
  }).slice(0, 6);
  if (top.length < 2) return '';

  // The same card as the lists (owner, 2026-11-25): the date opens the description, fee / prize / who may enter under it.
  const now = new Date();
  let html = '<h2 class="section-header">More like this</h2>';
  top.forEach(s => {
    const c = s.call;
    const slug = c.slug || slugify(c.title);
    const title = c.orgInTitle ? escapeHtml(c.title) : escapeHtml(c.title) + ' &middot; ' + escapeHtml(c.org);
    html += `<div class="call-card"><h3 class="call-title"><a href="/${slug}/">${title}</a></h3>${renderCardBody(c, { esc: escapeHtml, urgency: computeUrgency(c, now) })}</div>`;
  });
  return html;
}

// Compute countries for landing pages (including Online)
const countryCounts = {};
const openCountryCounts = {};
data.calls.forEach(call => {
  const country = getCountry(call.location);
  if (country) {
    countryCounts[country] = (countryCounts[country] || 0) + 1;
    if (isCallOpen(call.deadline)) {
      openCountryCounts[country] = (openCountryCounts[country] || 0) + 1;
    }
  }
});

// Compute orgs for landing pages
const orgCounts = {};
const openOrgCounts = {};
data.calls.forEach(call => {
  orgCounts[call.org] = (orgCounts[call.org] || 0) + 1;
  if (isCallOpen(call.deadline)) {
    openOrgCounts[call.org] = (openOrgCounts[call.org] || 0) + 1;
  }
});

function buildJsonLd(call) {
  const pageUrl = `${SITE}/${call.slug || slugify(call.title)}/`;
  // CreativeWork is the closest Schema.org type for an open-call posting.
  // Event was misused: there is no public event with date+location — only an
  // application deadline. Using Event misled Google about the page's nature.
  const ld = {
    "@context": "https://schema.org",
    "@type": "CreativeWork",
    "name": call.title,
    "description": call.description,
    "url": pageUrl,
    "inLanguage": "en",
    "publisher": {
      "@type": "Organization",
      "name": "Monographica",
      "url": "https://monographica.com"
    },
    "creator": {
      "@type": "Organization",
      "name": call.org
    }
  };
  if (call.dateAdded) {
    ld.datePublished = call.dateAdded.split('T')[0];
  }
  const verifiedAt = getVerifiedAt(call.slug || slugify(call.title));
  if (verifiedAt) {
    ld.dateModified = verifiedAt.split('T')[0];
  } else if (call.dateAdded) {
    ld.dateModified = call.dateAdded.split('T')[0];
  }
  // Clean undefined values
  Object.keys(ld).forEach(k => { if (ld[k] === undefined) delete ld[k]; });
  return JSON.stringify(ld, null, 2).replace(/</g, '\\u003c');
}

// Phones only: the call's description shows 6 lines and a "Read more" line, which opens the text and goes. The whole
// (One way: no "Show less"; owner, 2026-11-26: "it should disappear... to get less, you refresh the page".)
// text stays in the HTML (search engines and no-JS readers get all of it); this only
// adds the class the CSS clamps on. It runs inline, right after the text, so the page
// never paints the long version first and jumps. It cuts only when that hides 3 lines
// or more (one or two hidden lines are not worth a "Read more" line), and decides again
// once the web font has loaded, since line breaks change with it.
const DESCRIPTION_COLLAPSE_SCRIPT = `(function () {
  var box = document.getElementById('detailText');
  if (!box || !box.firstElementChild || !window.matchMedia || !matchMedia('(max-width: 640px)').matches) return;
  var btn = document.createElement('button'), touched = false;
  btn.type = 'button'; btn.className = 'read-more'; btn.textContent = 'Read more';
  btn.setAttribute('aria-controls', 'detailText'); btn.setAttribute('aria-expanded', 'false');
  btn.onclick = function () {
    touched = true;
    box.classList.remove('is-collapsed', 'has-more');
    btn.remove();
  };
  function decide() {
    if (touched) return;
    box.classList.remove('is-collapsed', 'has-more');
    var full = box.offsetHeight;
    box.classList.add('is-collapsed');
    var line = parseFloat(getComputedStyle(box.firstElementChild).lineHeight) || 28;
    if (full - box.offsetHeight >= 3 * line) { box.classList.add('has-more'); if (!btn.parentNode) box.after(btn); }
    else { box.classList.remove('is-collapsed'); if (btn.parentNode) btn.remove(); }
  }
  decide();
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(decide);
})();`;

// The call page's Jury line: the same text as before, with each linked person's name (only the name, as this call
// prints it) a link to their page. Entries that are not a linked person stay plain. Where two people share a name, the
// link's title says which ("Anna Planas · Aperture").
function renderJuryLine(call) {
  return call.jury.map((text, i) => {
    const p = juryById.get((call.juryPeople || [])[i]);
    const span = p && juryNameSpan(text, p.names);
    if (!span) return escapeHtml(text);
    const title = p.distinguish ? ` title="${escapeHtml(juryLabel(p))}"` : '';
    return escapeHtml(text.slice(0, span.start)) + `<a href="/jury/${p.slug}/"${title}>${escapeHtml(text.slice(span.start, span.end))}</a>` + escapeHtml(text.slice(span.end));
  }).join(' · ');
}

function generatePage(call, cssVersion) {
  const slug = call.slug || slugify(call.title);
  const desc = metaDescription(call);
  const country = getCountry(call.location);
  const metaTitle = call.orgInTitle ? escapeHtml(call.title) : escapeHtml(call.title) + ' · ' + escapeHtml(call.org);

  const robotsDirective = isCallOpen(call.deadline) ? 'index, follow' : 'noindex, follow';
  // The info grid, prize block and "More like this" are pre-rendered below; call-detail.js reads CURRENT_CALL only for
  // the deadline stroke. Ship only these fields; do NOT trim further.
  const currentCallJson = JSON.stringify({ title: call.title, category: call.category, org: call.org, location: call.location || '', fee: call.fee || '', deadline: call.deadline, eligibility: call.eligibility || [] }).replace(/</g, '\\u003c');
  return `<!DOCTYPE html>
<html lang="en">
<head>
  ${HEAD({ title: metaTitle, description: desc, canonical: `${SITE}/${slug}`, ogType: 'article', jsonLd: buildJsonLd(call), breadcrumbs: [{ name: (categoryLabel[call.category] || call.category), url: `${SITE}/${call.category === 'zine' ? 'zines' : call.category === 'exhibition' ? 'exhibitions' : call.category === 'residency' ? 'residencies' : call.category === 'grant' ? 'grants' : call.category}/` }, { name: call.title, url: `${SITE}/${slug}/` }], cssVersion, robots: robotsDirective })}
</head>
<body>

  ${HEADER}

  <main>
    <section class="call-detail">
      <nav class="breadcrumbs"><a href="/">All open calls</a> / <a href="/${categorySlug[call.category] || call.category}/">${escapeHtml(categoryLabel[call.category] || call.category)} open call</a></nav>
      <h1 class="call-detail-title">${breakAfterJoins(escapeHtml(call.title))}</h1>

      <div class="call-detail-text" id="detailText">
${(() => { const state = makeLinkifyState(); return call.prose && call.prose.length
  ? call.prose.map(p => `      <p class="call-detail-description">${linkifyProse(p, call, state)}</p>`).join('\n')
  : `      <p class="call-detail-description">${linkifyProse(call.description, call, state)}</p>`; })()}
      </div>
      <script>${DESCRIPTION_COLLAPSE_SCRIPT}</script>

      <div class="call-detail-info" id="detailInfo">${renderInfoGrid(call, { esc: escapeHtml, locationLink: getStaticLocationLink })}</div>
${/* the announced artists right under the Results row they answer (owner 2026-11-28), then Jury, then Organized by. The label is
   plain text, grey as "Organized by": the organiser's page it came from (g.url, kept in the data) is not linked — organisers'
   pages go: 63 of 501 calls researched on 2026-11-28 had a page already gone (owner: "these pages will all be 404 soon"). */ ''}${(call.announced || []).map(g => `      <div class="call-detail-jury">
        <p class="call-detail-description">${escapeHtml(g.label || 'Announced')}: ${g.names.map(n => `<a href="/artists/${artistSlug(n)}/">${escapeHtml(n)}</a>`).join(' &middot; ')}</p>
      </div>
`).join('')}${call.jury && call.jury.length ? `
      <div class="call-detail-jury">
        <p class="call-detail-description"><a href="/jury/">Jury</a>: ${renderJuryLine(call)}</p>
      </div>
` : ''}
      <div class="call-detail-jury">
        <p class="call-detail-description">Organized by <a href="/${slugify(call.org)}/">${escapeHtml(call.org)}</a></p>
      </div>
      <div class="call-detail-actions" id="detailActions">
${isCallOpen(call.deadline) ? `        <a href="${escapeHtml(call.url)}" target="_blank" rel="nofollow noopener" class="call-detail-btn call-detail-apply" id="applyBtn">Go to submission</a>
${call.deadline !== 'Continuous' ? `        <a href="#" class="call-detail-btn call-detail-calendar" id="calBtn" onclick="downloadICS(event)">Add to calendar</a>` : ''}` : `        <span class="call-detail-btn call-detail-apply" style="opacity:0.4;pointer-events:none;cursor:default">Submissions closed</span>`}
      </div>
${(() => { const v = getVerifiedAt(slug); return v ? `      <div class="call-detail-jury"><span class="breadcrumbs">Verified by Monographica on ${formatVerifiedDate(v)}</span></div>` : ''; })()}
    </section>

    <section class="related-calls">
      <div id="similarCalls">${buildStaticSimilarCalls(call, data.calls)}</div>
    </section>

    ${FOOTER}
  </main>

  <script>
    const CURRENT_SLUG = '${slug}';
    const CURRENT_CALL = ${currentCallJson};
${isCallOpen(call.deadline) && call.deadline !== 'Continuous' ? `    function downloadICS(e) {
      e.preventDefault();
      function icsE(s){return s.replace(/\\\\/g,'\\\\\\\\').replace(/;/g,'\\\\;').replace(/,/g,'\\\\,').replace(/\\n/g,'\\\\n');}
      var d = '${call.deadline}'.replace(/-/g, '');
      var nd = new Date('${call.deadline}T00:00:00'); nd.setDate(nd.getDate() + 1); var de = String(nd.getFullYear()) + String(nd.getMonth()+1).padStart(2,'0') + String(nd.getDate()).padStart(2,'0');
      var t = '${safeJsStr(call.title)}';
      var u = '${safeJsStr(call.url)}';
      var o = '${safeJsStr(call.org)}';
      var dl = new Date('${call.deadline}T00:00:00').toLocaleDateString('en-US', {month: 'long', day: 'numeric', year: 'numeric'});
      var desc = 'Open call by ' + icsE(o) + '\\\\n\\\\nDeadline: ' + icsE(dl)${call.prize ? ` + '\\\\nPrize: ' + icsE('${safeJsStr(call.prize)}')` : ''}${call.fee ? ` + '\\\\nEntry fee: ' + icsE('${safeJsStr(call.fee)}')` : ''}${call.additionalFees ? ` + '\\\\nAdditional fees: ' + icsE('${safeJsStr(call.additionalFees)}')` : ''};
      var ics = 'BEGIN:VCALENDAR\\r\\nVERSION:2.0\\r\\nPRODID:-//Monographica//Open Calls//EN\\r\\nBEGIN:VEVENT\\r\\nDTSTART;VALUE=DATE:' + d + '\\r\\nDTEND;VALUE=DATE:' + de + '\\r\\nSUMMARY:' + icsE(t) + ' - Deadline\\r\\nDESCRIPTION:' + desc + '\\r\\nURL:' + u + '\\r\\nBEGIN:VALARM\\r\\nTRIGGER:-P1D\\r\\nACTION:DISPLAY\\r\\nDESCRIPTION:Deadline tomorrow: ' + icsE(t) + '\\r\\nEND:VALARM\\r\\nEND:VEVENT\\r\\n'${resultsIcsEvent(call)} + 'END:VCALENDAR';
      var blob = new Blob([ics], {type: 'text/calendar'});
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = CURRENT_SLUG + '.ics';
      a.click();
    }` : ''}
  </script>
  ${CARDS_SCRIPT(cssVersion)}
  <script src="/call-detail.js?v=${cssVersion}"></script>

</body>
</html>`;
}

// Get CSS version from index.html
const indexHtml = fs.readFileSync('index.html', 'utf8');
const cssVersionMatch = indexHtml.match(/style\.css\?v=([^"]+)/);
const cssVersion = cssVersionMatch ? cssVersionMatch[1] : '20260317b';

// Track slugs to detect collisions
const slugMap = {};
const sitemapEntries = [];
const createdOrgSlugs = [];
const linkedCountrySlugs = [];
let generated = 0;
let skipped = 0;

// --- Precompute strong country/state slug sets so detail pages can pre-render
//     only the location links we still want to promote from every call card.
//     Org pages remain live for users but are noindex and not prose-linked.
{
  // usStateNames + stateNameToAbbr come from shared.js (single source of truth).
  data.calls.forEach(c => {
    // Link to every location page that actually gets generated (one per country/
    // state that appears in any call), independent of the SEO index threshold —
    // a noindex page is still live and should never have its chip link dropped.
    const country = getCountry(c.location);
    if (country) {
      PRECOMPUTED_COUNTRY_PAGES.add(countrySlugs[country] || slugify(country));
    }
    if (c.location && c.location.endsWith('USA')) {
      const parts = c.location.split(',');
      let st = parts.length >= 3 ? parts[parts.length - 2].trim() : '';
      if (st && stateNameToAbbr[st]) st = stateNameToAbbr[st];
      if (st && usStateNames[st]) {
        PRECOMPUTED_STATE_PAGES[st] = 'united-states/' + slugify(usStateNames[st]);
      }
    }
  });
}

data.calls.forEach(call => {
  const slug = call.slug || slugify(call.title);

  if (RESERVED.includes(slug)) {
    console.warn(`SKIPPED (reserved name): ${slug} — "${call.title}"`);
    skipped++;
    return;
  }

  if (slugMap[slug]) {
    console.warn(`SKIPPED (duplicate slug): ${slug} — "${call.title}" collides with "${slugMap[slug]}"`);
    skipped++;
    return;
  }

  slugMap[slug] = call.title;
  const html = generatePage(call, cssVersion);
  writeGenerated(`${slug}/index.html`, html);
  // Only include open calls in the sitemap. Expired call pages remain
  // accessible (noindex, follow) but are excluded so Google does not keep
  // re-discovering low-value pages past their relevance window.
  if (isCallOpen(call.deadline)) {
    sitemapEntries.push(`${SITE}/${slug}`);
  }
  generated++;
});

// === Category landing pages ===
const categories = {
  'photography': { title: 'Photography Open Calls', desc: 'Photography competitions, awards and calls for entries: juried exhibitions, contests and portfolio reviews.'},
  'exhibition': { title: 'Exhibition Open Calls', desc: 'Calls for entries to group and solo exhibitions: gallery shows, curated exhibitions and art fairs.'},
  'grant': { title: 'Grants for Photographers & Visual Artists', desc: 'Funding for photographers and visual artists: project grants, production funds and artist support programs.'},
  'residency': { title: 'Artist Residencies for Photographers', desc: 'Residency programs for photographers and visual artists: studio residencies, international programs and retreats.'},
  'zine': { title: 'Zine & Photobook Open Calls', desc: 'Calls for work to publish in magazines, zines and photobooks, and awards for photobooks and book dummies.'},
  'education': { title: 'Photography Workshops & Education', desc: 'Workshops, masterclasses, portfolio reviews and mentoring programs for photographers and visual artists.'}
};

Object.entries(categories).forEach(([cat, info]) => {
  const catSlug = categorySlug[cat] || cat;
  const slug = catSlug;
  // LISTING RULE: every call in this category — open first, past below.
  const catCalls = data.calls.filter(c => c.category === cat);
  const stats = listStats(catCalls);
  // Indexability still keys off OPEN calls only — an archive is not a landing page.
  const indexable = shouldIndexCategoryPage(stats.open);
  const robotsDirective = robotsFor(indexable);

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  ${HEAD({ title: `${info.title} ${YEAR}`, description: escapeHtml(info.desc), canonical: `${SITE}/${slug}`, jsonLd: collectionPageLd(`${info.title} ${YEAR}`, info.desc, `${SITE}/${slug}/`), breadcrumbs: [{ name: 'Categories', url: `${SITE}/categories/` }, { name: info.title, url: `${SITE}/${slug}/` }], cssVersion, robots: robotsDirective })}
</head>
<body>

  ${buildHeader()}

  <main>
    ${buildHero(buildBreadcrumbs('Categories', '/categories'), info.title, listSubtitle(info.desc, stats))}

    <section class="calls-list" id="callsList">
${buildStaticCallList(catCalls)}
    </section>

    ${FOOTER}
  </main>

  ${CARDS_SCRIPT(cssVersion)}

</body>
</html>`;

  writeGenerated(`${slug}/index.html`, html);
  if (indexable) sitemapEntries.push(`${SITE}/${slug}`);
  console.log(`  Category page: ${slug} (${stats.total} calls, ${stats.open} open, ${robotsDirective})`);
});

// === Special filter pages (Free, Prize) ===
const filterPages = [
  {
    slug: 'fees/free',
    feeKey: 'free',
    title: 'Free Open Calls for Artists',
    desc: 'Open calls that cost nothing at any stage: no entry fee, no fee if selected and no paid membership.'
  },
  {
    slug: 'fees/free-entry',
    feeKey: 'free-entry',
    title: 'Free Entry, Additional Fees',
    desc: 'Open calls that are free to enter but have other costs: a fee if selected, a membership needed to enter or a charge for more images.'
  },
  {
    slug: 'fees/entry-fee',
    feeKey: 'entry-fee',
    title: 'Open Calls with Entry Fees',
    desc: 'Open calls that charge a fee to enter.'
  }
];

// The three fee pages, read by feeKind() (shared.js), so a page and a chip can never disagree.
const feeFilters = {
  'free': c => feeKind(c) === 'free',
  'free-entry': c => feeKind(c) === 'free-entry',
  'entry-fee': c => feeKind(c) === 'entry'
};

filterPages.forEach(fp => {
  // LISTING RULE: every call with this fee type — open first, past below.
  const fpCalls = data.calls.filter(c => feeFilters[fp.feeKey](c));
  const stats = listStats(fpCalls);
  const indexable = shouldIndexFeePage(fp.slug, stats.open);
  const robotsDirective = robotsFor(indexable);

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  ${HEAD({ title: `${fp.title} ${YEAR}`, description: escapeHtml(fp.desc), canonical: `${SITE}/${fp.slug}`, jsonLd: collectionPageLd(`${fp.title} ${YEAR}`, fp.desc, `${SITE}/${fp.slug}/`), breadcrumbs: [{ name: 'Fees', url: `${SITE}/fees/` }, { name: fp.title, url: `${SITE}/${fp.slug}/` }], cssVersion, robots: robotsDirective })}
</head>
<body>

  ${buildHeader()}

  <main>
    ${buildHero('<nav class="breadcrumbs"><a href="/">All open calls</a> / <a href="/fees/">Fees</a></nav>', fp.title, listSubtitle(fp.desc, stats))}

    <section class="calls-list" id="callsList">
${buildStaticCallList(fpCalls)}
    </section>

    ${FOOTER}
  </main>

  ${CARDS_SCRIPT(cssVersion)}

</body>
</html>`;

  writeGenerated(`${fp.slug}/index.html`, html);
  if (indexable) sitemapEntries.push(`${SITE}/${fp.slug}`);
  console.log(`  Filter page: ${fp.slug} (${stats.total} calls, ${stats.open} open, ${robotsDirective})`);
});

// === Fees index page ===
// INDEX RULE: the count is what the page lists (all calls), not just the open ones.
const feeIndexItems = buildIndexItems([
  { href: '/fees/free/', label: 'Free', ...listStats(data.calls.filter(feeFilters['free'])) },
  { href: '/fees/free-entry/', label: 'Free entry, additional fees', ...listStats(data.calls.filter(feeFilters['free-entry'])) },
  { href: '/fees/entry-fee/', label: 'Entry fee', ...listStats(data.calls.filter(feeFilters['entry-fee'])) }
], { sort: 'given' });   // Free, Free entry, Entry fee: from nothing to pay to paying (owner, 2026-11-25)
const FEES_INDEX_DESC = 'Open calls for photographers and visual artists, grouped by cost.';
const feesIndexHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  ${HEAD({ title: `Open Calls by Entry Fee ${YEAR}`, description: FEES_INDEX_DESC, canonical: `${SITE}/fees`, jsonLd: collectionPageLd(`Open Calls by Entry Fee ${YEAR}`, FEES_INDEX_DESC, `${SITE}/fees/`), cssVersion, robots: 'noindex, follow' })}
</head>
<body>

  ${buildHeader()}

  <main>
    ${buildHero('', 'Fees', FEES_INDEX_DESC)}

    <section class="index-list" id="indexList">
${feeIndexItems}    </section>

    <p class="browse-more"><a href="/browse/">Browse by category, location, organization</a></p>

    ${FOOTER}
  </main>

  ${CARDS_SCRIPT(cssVersion)}

</body>
</html>`;

writeGenerated('fees/index.html', feesIndexHtml);
console.log(`  Fees index page`);

// === Eligibility pages ===
const eligibilityGroups = {
  'women': { short: 'Women', title: 'Open Calls for Women Photographers', desc: 'Open calls restricted to women, nonbinary and gender-diverse photographers and visual artists.' },
  'parents': { short: 'Parents', title: 'Open Calls for Artist Parents', desc: 'Open calls restricted to photographers and visual artists who are parents.' },
  'non-binary': { short: 'Non-binary', title: 'Open Calls for Non-binary Photographers', desc: 'Open calls for non-binary and gender-diverse photographers and visual artists.' },
  'united-states': { short: 'United States', title: 'US-Only Open Calls', desc: 'Open calls restricted to photographers and artists based in the United States.' },
  'europe': { short: 'Europe', title: 'Europe-Only Open Calls', desc: 'Open calls restricted to photographers and artists based in Europe.' },
  'europe-mediterranean': { short: 'Europe & Mediterranean', title: 'Open Calls for Europe & the Mediterranean', desc: 'Open calls restricted to photographers and artists based in Europe or in a country bordering the Mediterranean.' },
  'italy': { short: 'Italy', title: 'Italy-Only Open Calls', desc: 'Open calls restricted to photographers and artists based in Italy.' },
  'emerging': { short: 'Emerging artists', title: 'Open Calls for Emerging Artists', desc: 'Open calls for emerging, early-career and student photographers and visual artists.' },
  'under-25': { short: 'Under 25', title: 'Open Calls for Artists Under 25', desc: 'Open calls restricted to photographers and artists under 25.' },
  '25-and-under': { short: 'Ages 25 and under', title: 'Open Calls for Artists Aged 25 and Under', desc: 'Open calls restricted to photographers and artists aged 25 and under.' },
  'under-30': { short: 'Under 30', title: 'Open Calls for Artists Under 30', desc: 'Open calls restricted to photographers and artists under 30.' },
  'under-35': { short: 'Under 35', title: 'Open Calls for Artists Under 35', desc: 'Open calls restricted to photographers and artists under 35.' },
  'under-36': { short: 'Under 36', title: 'Open Calls for Artists Under 36', desc: 'Open calls restricted to photographers and artists under 36.' },
  'under-40': { short: 'Under 40', title: 'Open Calls for Artists Under 40', desc: 'Open calls restricted to photographers and artists under 40.' },
  'under-45': { short: 'Under 45', title: 'Open Calls for Artists Under 45', desc: 'Open calls restricted to photographers and artists under 45.' },
  'lgbtq': { short: 'LGBTQ+', title: 'LGBTQ+ Open Calls', desc: 'Open calls for LGBTQ+ photographers and visual artists.' },
  'analog-photography': { short: 'Analog & film', title: 'Analog & Film Photography Open Calls', desc: 'Open calls restricted to analog, film and non-digital photography.' },
  'alternative-process': { short: 'Alternative process', title: 'Alternative Process Open Calls', desc: 'Open calls for alternative and historic photographic processes, such as cyanotype, anthotype and wet plate.' },
  'professional': { short: 'Professional', title: 'Professional Photographers Only', desc: 'Open calls restricted to professional photographers.' },
  'membership-required': { short: 'Membership required', title: 'Membership Required', desc: 'Open calls restricted to members or subscribers of the organizing body.' },
  'puerto-rico': { short: 'Puerto Rico', title: 'Puerto Rico Focus', desc: 'Open calls for projects related to Puerto Rico and its diaspora.' },
  'asian-american': { short: 'Asian American', title: 'Asian American Focus', desc: 'Open calls for projects exploring Asian American identity and experience.' },
  'south-asian': { short: 'South Asian', title: 'South Asian Focus', desc: 'Open calls for South Asian artists or projects connected to South Asia.' },
  'african-diaspora': { short: 'African diaspora', title: 'African Diaspora Focus', desc: 'Open calls for projects by or about African and diaspora artists.' },
  'black': { short: 'Black artists', title: 'Open Calls for Black Artists', desc: 'Open calls for Black photographers and visual artists.' },
  'neurodivergent-disabled': { short: 'Neurodivergent & disabled', title: 'Open Calls for Neurodivergent & Disabled Artists', desc: 'Open calls for neurodivergent, disabled and chronically ill photographers and visual artists.' },
  'immigrant': { short: 'Immigrant artists', title: 'Open Calls for Immigrant Artists', desc: 'Open calls for immigrant photographers and visual artists born outside their country of residence.' },
  'jewish': { short: 'Jewish community', title: 'Open Calls for Jewish Artists', desc: 'Open calls for photographers and visual artists with connections to Jewish culture and community.' },
  'poland': { short: 'Poland', title: 'Poland-Only Open Calls', desc: 'Open calls restricted to photographers and artists who are Polish citizens or who live and work in Poland.' },
  'portugal': { short: 'Portugal', title: 'Portugal-Only Open Calls', desc: 'Open calls restricted to photographers and artists who are Portuguese citizens or residents of Portugal.' },
  'portugal-lusophone-africa': { short: 'Portugal & Lusophone Africa', title: 'Portugal & Lusophone Africa Open Calls', desc: 'Open calls restricted to photographers and artists from Portugal and the Portuguese-speaking nations of Africa: Angola, Mozambique, Guinea-Bissau, Cape Verde, and Sao Tome and Principe.' },
  'taiwan': { short: 'Taiwan', title: 'Taiwan-Only Open Calls', desc: 'Open calls restricted to photographers and artists who are Taiwanese nationals or residents of Taiwan.' },
  'latin-america': { short: 'Latin America', title: 'Latin America Focus', desc: 'Open calls for Latin American artists or projects connected to Latin America.' },
  'morocco': { short: 'Morocco', title: 'Morocco-Only Open Calls', desc: 'Open calls restricted to photographers and artists based in Morocco.' },
  'algeria': { short: 'Algeria', title: 'Algeria-Only Open Calls', desc: 'Open calls restricted to photographers and artists based in Algeria.' },
  'non-european': { short: 'Non-European', title: 'Non-European Artists Only', desc: 'Open calls restricted to artists from outside Europe — Africa, the Americas, Asia and Oceania.' },
  'australia': { short: 'Australia', title: 'Australia-Only Open Calls', desc: 'Open calls restricted to photographers and artists who are Australian citizens or permanent residents.' },
  'south-australia': { short: 'South Australia', title: 'South Australia Open Calls', desc: 'Open calls restricted to photographers and artists based in South Australia.' },
  'nsw-act': { short: 'NSW & ACT', title: 'New South Wales & ACT Open Calls', desc: 'Open calls restricted to photographers and artists who are permanent residents of New South Wales or the Australian Capital Territory.' },
  'australia-new-zealand': { short: 'Australia & NZ', title: 'Australia & New Zealand Open Calls', desc: 'Open calls restricted to photographers and artists based in Australia or Aotearoa New Zealand.' },
  'new-zealand': { short: 'New Zealand', title: 'New Zealand-Only Open Calls', desc: 'Open calls restricted to photographers and artists based in Aotearoa New Zealand.' },
  'baltics-finland': { short: 'Baltics & Finland', title: 'Open Calls for Baltic & Finnish Artists', desc: 'Open calls restricted to photographers and artists from the Baltic states — Estonia, Latvia and Lithuania — and Finland.' },
  'finland-west-africa': { short: 'Finland & West Africa', title: 'Finland & West Africa Open Calls', desc: 'Open calls restricted to artists based in Finland or in West Africa.' },
  'baltic-states': { short: 'Baltic states', title: 'Open Calls for Baltic Artists', desc: 'Open calls restricted to photographers and artists based in the Baltic states — Estonia, Latvia and Lithuania.' },
  'argentina': { short: 'Argentina', title: 'Argentina-Only Open Calls', desc: 'Open calls restricted to photographers and artists based in Argentina.' },
  'commonwealth': { short: 'Commonwealth', title: 'Commonwealth-Only Open Calls', desc: 'Open calls restricted to citizens or residents of Commonwealth nations.' },
  'canada': { short: 'Canada', title: 'Canada-Only Open Calls', desc: 'Open calls restricted to photographers and artists who are Canadian citizens or permanent residents.' },
  'us-canada': { short: 'US & Canada', title: 'US & Canada Open Calls', desc: 'Open calls restricted to photographers and artists based in the United States or Canada.' },
  'north-america': { short: 'US, Canada & Mexico', title: 'US, Canada & Mexico Open Calls', desc: 'Open calls restricted to photographers and artists resident in the United States, Canada or Mexico.' },
  'ireland': { short: 'Ireland', title: 'Ireland-Only Open Calls', desc: 'Open calls restricted to photographers and artists resident on the island of Ireland.' },
  'switzerland': { short: 'Switzerland', title: 'Switzerland-Only Open Calls', desc: 'Open calls restricted to photographers and artists with Swiss citizenship or based in Switzerland.' },
  'caribbean': { short: 'Caribbean', title: 'Caribbean Focus', desc: 'Open calls for Caribbean artists or projects connected to the Caribbean.' },
  'nordic': { short: 'Nordic', title: 'Nordic-Only Open Calls', desc: 'Open calls restricted to citizens or residents of the Nordic countries: Denmark, Finland, Iceland, Norway and Sweden.' },
  'cologne': { short: 'Cologne', title: 'Cologne-Only Open Calls', desc: 'Open calls restricted to photographers and artists from Cologne.' },
  'copenhagen': { short: 'Copenhagen', title: 'Copenhagen-Only Open Calls', desc: 'Open calls restricted to photographers and artists resident in Copenhagen.' },
  'germany-austria-switzerland': { short: 'Germany, Austria & Switzerland', title: 'Open Calls for Germany, Austria & Switzerland', desc: 'Open calls restricted to residents of, or students enrolled in, Germany, Austria or Switzerland.' },
  'germany': { short: 'Germany', title: 'Germany-Only Open Calls', desc: 'Open calls restricted to photographers and artists based in Germany.' },
  'sweden': { short: 'Sweden', title: 'Sweden-Only Open Calls', desc: 'Open calls restricted to photographers and artists based in Sweden.' },
  'malta': { short: 'Malta', title: 'Malta-Only Open Calls', desc: 'Open calls restricted to photographers and artists who are Maltese nationals or based in Malta.' },
  'bulgaria': { short: 'Bulgaria', title: 'Bulgaria-Only Open Calls', desc: 'Open calls restricted to artists based in Bulgaria or to Bulgarian nationals, including those living abroad.' },
  'lithuania': { short: 'Lithuania', title: 'Lithuania-Only Open Calls', desc: 'Open calls restricted to artists living and working in Lithuania, or Lithuanian citizens based abroad.' },
  'lakewood-co': { short: 'Lakewood, CO', title: 'Lakewood, Colorado Open Calls', desc: 'Open calls restricted to residents of Lakewood, Colorado.' },
  '8-18': { short: 'Ages 8–18', title: 'Open Calls for Ages 8–18', desc: 'Open calls for young photographers ages 8 to 18.' },
  '6-21': { short: 'Ages 6–21', title: 'Open Calls for Ages 6–21', desc: 'Open calls for young photographers and artists ages 6 to 21.' },
  '8-22': { short: 'Ages 8–22', title: 'Open Calls for Ages 8–22', desc: 'Open calls for young photographers ages 8 to 22.' },
  '10-18': { short: 'Ages 10–18', title: 'Open Calls for Ages 10–18', desc: 'Open calls for young photographers ages 10 to 18.' },
  '14-18': { short: 'Ages 14–18', title: 'Open Calls for Ages 14–18', desc: 'Open calls for young photographers ages 14 to 18.' },
  '12-25': { short: 'Ages 12–25', title: 'Open Calls for Ages 12–25', desc: 'Open calls for young photographers ages 12 to 25.' },
  '13-25': { short: 'Ages 13–25', title: 'Open Calls for Ages 13–25', desc: 'Open calls for young photographers ages 13 to 25.' },
  'singapore': { short: 'Singapore', title: 'Singapore-Only Open Calls', desc: 'Open calls restricted to photographers and artists who are Singapore citizens or based in Singapore.' },
  'philippines': { short: 'Philippines', title: 'Philippines-Only Open Calls', desc: 'Open calls restricted to Filipino photographers and artists, including Filipinos living abroad.' },
  'hong-kong-macau': { short: 'Hong Kong & Macau', title: 'Hong Kong & Macau Open Calls', desc: 'Open calls restricted to photographers and artists based in Hong Kong and Macau.' },
  'mid-atlantic-us': { short: 'Mid-Atlantic US', title: 'Mid-Atlantic US Open Calls', desc: 'Open calls restricted to photographers and artists in the Mid-Atlantic region — Delaware, Maryland, New Jersey, New York, Pennsylvania, Virginia, West Virginia and Washington DC; each call names the states and counties it covers.' },
  'oh-ky-in': { short: 'OH, KY & IN', title: 'Ohio, Kentucky & Indiana Open Calls', desc: 'Open calls restricted to photographers and artists living in Ohio, Kentucky or Indiana.' },
  'va-wv-md-dc-nc': { short: 'VA, WV, MD, DC & NC', title: 'Virginia, West Virginia, Maryland, DC & North Carolina Open Calls', desc: 'Open calls restricted to photographers and artists residing in Virginia, West Virginia, Maryland, Washington DC or North Carolina.' },
  'de-pa-md-nj-va-dc': { short: 'DE/PA/MD/NJ/VA/DC', title: 'Delaware, Pennsylvania, Maryland, New Jersey, Virginia & DC Open Calls', desc: 'Open calls restricted to photographers and artists living in Delaware, Pennsylvania, Maryland, New Jersey, Virginia or Washington DC.' },
  'washington-dc': { short: 'Washington, DC', title: 'Washington, DC Open Calls', desc: 'Open calls restricted to photographers and artists who are legal residents of Washington, DC.' },
  'dc-maryland-virginia': { short: 'DC, Maryland & Virginia', title: 'DC, Maryland & Virginia Open Calls', desc: 'Open calls restricted to photographers and artists based in the DMV — Washington DC, Maryland and Virginia.' },
  'new-york-city': { short: 'New York City', title: 'New York City Open Calls', desc: 'Open calls restricted to photographers and artists based in New York City.' },
  'new-york-state': { short: 'New York State', title: 'New York State Open Calls', desc: 'Open calls restricted to photographers and artists residing in New York State (outside New York City).' },
  'central-new-york': { short: 'Central New York', title: 'Central New York Open Calls', desc: 'Open calls restricted to photographers and artists living and working within 75 miles of Syracuse, in Central New York.' },
  'western-new-york': { short: 'Western New York', title: 'Western New York Open Calls', desc: 'Open calls restricted to photographers and artists residing in Western New York, the Buffalo and Niagara region.' },
  'san-ramon': { short: 'San Ramon', title: 'San Ramon Open Calls', desc: 'Open calls restricted to photographers and artists who live in San Ramon, California.' },
  'san-diego': { short: 'San Diego County', title: 'San Diego County Open Calls', desc: 'Open calls restricted to photographers and artists who live in San Diego County, California.' },
  'greensboro': { short: 'Greensboro', title: 'Greensboro Open Calls', desc: 'Open calls restricted to photographers and artists who are full-time residents of Greensboro, North Carolina.' },
  'alaska': { short: 'Alaska', title: 'Alaska-Only Open Calls', desc: 'Open calls restricted to photographers and artists residing in Alaska.' },
  'hawaii-island': { short: 'Hawaiʻi Island', title: 'Hawaiʻi Island Open Calls', desc: 'Open calls restricted to photographers and artists residing on Hawaiʻi Island (the Big Island).' },
  'hawaii': { short: 'Hawaiʻi', title: 'Hawaiʻi Open Calls', desc: 'Open calls restricted to photographers and artists based in the state of Hawaiʻi, across all islands.' },
  'pacific-northwest': { short: 'Pacific Northwest', title: 'Pacific Northwest Open Calls', desc: 'Open calls restricted to photographers and artists living and working in the Pacific Northwest.' },
  'oregon-washington': { short: 'Oregon & Washington', title: 'Oregon & Washington Open Calls', desc: 'Open calls restricted to photographers and artists living in Oregon or Washington.' },
  'michigan': { short: 'Michigan', title: 'Michigan-Only Open Calls', desc: 'Open calls restricted to photographers and artists residing in Michigan.' },
  'detroit-area': { short: 'Metro Detroit', title: 'Metro Detroit Open Calls', desc: 'Open calls restricted to photographers and artists residing in metropolitan Detroit — Wayne, Oakland and Macomb counties, Michigan.' },
  'west-michigan': { short: 'West Michigan', title: 'West Michigan Open Calls', desc: 'Open calls restricted to photographers and artists living in the 42 counties of lower West Michigan, west and north of Detroit, from Berrien and Branch up through Kent, Ottawa and Grand Traverse. Metropolitan Detroit and the Upper Peninsula are outside it.' },
  'minnesota': { short: 'Minnesota', title: 'Minnesota-Only Open Calls', desc: 'Open calls restricted to photographers and artists residing in Minnesota.' },
  'minnesota-nyc': { short: 'Minnesota & NYC', title: 'Minnesota & NYC Open Calls', desc: 'Open calls restricted to photographers and artists living in Minnesota or the five boroughs of New York City.' },
  'indiana': { short: 'Indiana', title: 'Indiana-Only Open Calls', desc: 'Open calls restricted to photographers and artists residing in Indiana.' },
  'ohio': { short: 'Ohio', title: 'Ohio-Only Open Calls', desc: 'Open calls restricted to photographers and artists residing in Ohio.' },
  'kentucky': { short: 'Kentucky', title: 'Kentucky-Only Open Calls', desc: 'Open calls restricted to photographers and artists residing in Kentucky.' },
  'alabama': { short: 'Alabama', title: 'Alabama-Only Open Calls', desc: 'Open calls restricted to photographers and artists residing in Alabama.' },
  '18-26': { short: 'Ages 18–26', title: 'Open Calls for Ages 18–26', desc: 'Open calls for photographers ages 18 to 26.' },
  '18-28': { short: 'Ages 18–28', title: 'Open Calls for Ages 18–28', desc: 'Open calls for photographers and artists ages 18 to 28.' },
  '16-25': { short: 'Ages 16–25', title: 'Open Calls for Ages 16–25', desc: 'Open calls for photographers and artists ages 16 to 25.' },
  '14-24': { short: 'Ages 14–24', title: 'Open Calls for Ages 14–24', desc: 'Open calls for photographers and artists ages 14 to 24.' },
  '14-29': { short: 'Ages 14–29', title: 'Open Calls for Ages 14–29', desc: 'Open calls for photographers and artists ages 14 to 29.' },
  '18-35': { short: 'Ages 18–35', title: 'Open Calls for Ages 18–35', desc: 'Open calls for photographers and artists ages 18 to 35.' },
  'ontario': { short: 'Ontario', title: 'Ontario-Only Open Calls', desc: 'Open calls restricted to photographers and artists residing in Ontario, Canada.' },
  'wisconsin': { short: 'Wisconsin', title: 'Wisconsin-Only Open Calls', desc: 'Open calls restricted to photographers and artists residing in Wisconsin.' },
  'chippewa-valley': { short: 'Chippewa Valley', title: 'Chippewa Valley Open Calls', desc: 'Open calls restricted to photographers and artists in the Chippewa Valley region of Wisconsin.' },
  'california': { short: 'California', title: 'California-Only Open Calls', desc: 'Open calls restricted to photographers and artists residing in California.' },
  'florida': { short: 'Florida', title: 'Florida-Only Open Calls', desc: 'Open calls restricted to photographers and artists residing in Florida.' },
  'ark-la-tex': { short: 'ArkLaTex', title: 'ArkLaTex (AR/LA/OK/TX) Open Calls', desc: 'Open calls restricted to photographers and artists residing in Arkansas, Louisiana, Oklahoma or Texas.' },
  'south-central-us': { short: 'South Central US', title: 'South Central US (AR/LA/NM/OK/TX) Open Calls', desc: 'Open calls restricted to photographers and artists residing in Arkansas, Louisiana, New Mexico, Oklahoma or Texas.' },
  'central-us': { short: 'Central US', title: 'Central US Open Calls', desc: 'Open calls restricted to photographers and artists residing in Missouri, Kansas, Iowa, Nebraska, Arkansas, Oklahoma or Texas.' },
  'colorado': { short: 'Colorado', title: 'Colorado-Only Open Calls', desc: 'Open calls restricted to photographers and artists residing in Colorado.' },
  'colorado-western-nc': { short: 'CO/western NC', title: 'Colorado & Western North Carolina Open Calls', desc: 'Open calls restricted to photographers and artists living and working in Colorado or western North Carolina.' },
  'new-jersey': { short: 'New Jersey', title: 'New Jersey-Only Open Calls', desc: 'Open calls restricted to photographers and artists residing in New Jersey.' },
  'ks-ne-mo-ok-co': { short: 'KS/NE/MO/OK/CO', title: 'Kansas, Nebraska, Missouri, Oklahoma & Colorado Open Calls', desc: 'Open calls restricted to photographers and artists residing in Kansas, Nebraska, Missouri, Oklahoma or Colorado.' },
  'mn-ia-wi': { short: 'MN/IA/WI', title: 'Minnesota, Iowa & Wisconsin Open Calls', desc: 'Open calls restricted to photographers and artists from Minnesota, Iowa or Wisconsin.' },
  'wi-ia-mn-il-mi': { short: 'WI/IA/MN/IL/MI', title: 'Wisconsin, Iowa, Minnesota, Illinois & Michigan Open Calls', desc: 'Open calls restricted to photographers and artists living in Wisconsin, Iowa, Minnesota, Illinois or Michigan.' },
  'in-oh-il-mi-ky-mo-ia-wi-ks-ne': { short: 'IN/OH/IL/+7', title: 'Indiana, Ohio, Illinois, Michigan, Kentucky, Missouri, Iowa, Wisconsin, Kansas & Nebraska Open Calls', desc: 'Open calls restricted to photographers and artists living or working in Indiana, Ohio, Illinois, Michigan, Kentucky, Missouri, Iowa, Wisconsin, Kansas or Nebraska.' },
  'continental-us': { short: 'Continental US', title: 'Continental US Open Calls', desc: 'Open calls restricted to photographers and artists residing in the continental United States, excluding Alaska, Hawaii and the US territories.' },
  'montana': { short: 'Montana', title: 'Montana-Only Open Calls', desc: 'Open calls restricted to photographers and artists living and working in Montana.' },
  'wyoming': { short: 'Wyoming', title: 'Wyoming-Only Open Calls', desc: 'Open calls restricted to photographers and artists living and working in Wyoming.' },
  'texas': { short: 'Texas', title: 'Texas-Only Open Calls', desc: 'Open calls restricted to photographers and artists residing in Texas.' },
  'georgia': { short: 'Georgia', title: 'Georgia-Only Open Calls', desc: 'Open calls restricted to photographers and artists living and working in Georgia.' },
  'oklahoma': { short: 'Oklahoma', title: 'Oklahoma-Only Open Calls', desc: 'Open calls restricted to photographers and artists residing in Oklahoma.' },
  'south-dakota': { short: 'South Dakota', title: 'South Dakota-Only Open Calls', desc: 'Open calls restricted to photographers and artists residing in South Dakota.' },
  'washington': { short: 'Washington', title: 'Washington-Only Open Calls', desc: 'Open calls restricted to photographers and artists residing in Washington State.' },
  'oregon': { short: 'Oregon', title: 'Oregon-Only Open Calls', desc: 'Open calls restricted to photographers and artists residing in Oregon.' },
  'idaho': { short: 'Idaho', title: 'Idaho-Only Open Calls', desc: 'Open calls restricted to photographers and artists residing in Idaho.' },
  'great-lakes': { short: 'Great Lakes', title: 'Great Lakes Open Calls', desc: 'Open calls restricted to photographers and artists living in the Great Lakes region — Michigan, Illinois, Indiana, Minnesota, New York, Ohio, Pennsylvania, Wisconsin and Ontario, Canada.' },
  'virginia': { short: 'Virginia', title: 'Virginia-Only Open Calls', desc: 'Open calls restricted to photographers and artists living or working in Virginia.' },
  'arizona': { short: 'Arizona', title: 'Arizona-Only Open Calls', desc: 'Open calls restricted to photographers and artists living or working in Arizona.' },
  'utah': { short: 'Utah', title: 'Utah-Only Open Calls', desc: 'Open calls restricted to photographers and artists residing in Utah.' },
  'native-american': { short: 'Native American', title: 'Open Calls for Native American Artists', desc: 'Open calls for Native American photographers and artists, including enrolled members of US federally recognized tribes.' },
  'sonoma-county': { short: 'Sonoma County', title: 'Sonoma County Open Calls', desc: 'Open calls restricted to photographers and artists who live in Sonoma County, California.' },
  'central-valley-ca': { short: 'Central Valley, CA', title: 'Central Valley, California Open Calls', desc: 'Open calls restricted to photographers and artists who live in the 19 counties of California\u2019s Central Valley region.' },
  'sullivan-county': { short: 'Sullivan County, NY', title: 'Sullivan County, New York Open Calls', desc: 'Open calls restricted to photographers and artists who live in Sullivan County, New York.' },
  'boulder-area': { short: 'Boulder area', title: 'Boulder Area Open Calls', desc: 'Open calls restricted to photographers and artists who live and work in Boulder County, Colorado, or the surrounding area.' },
  'northern-california': { short: 'Northern California', title: 'Northern California Open Calls', desc: 'Open calls restricted to photographers and artists based in Northern California.' },
  'southern-california': { short: 'Southern California', title: 'Southern California Open Calls', desc: 'Open calls restricted to photographers and artists based in Southern California.' },
  'arkansas': { short: 'Arkansas', title: 'Arkansas-Only Open Calls', desc: 'Open calls restricted to photographers and artists residing in Arkansas.' },
  'maryland': { short: 'Maryland', title: 'Maryland-Only Open Calls', desc: 'Open calls restricted to photographers and artists residing in Maryland.' },
  'new-mexico': { short: 'New Mexico', title: 'New Mexico-Only Open Calls', desc: 'Open calls restricted to photographers and artists residing in New Mexico.' },
  'massachusetts': { short: 'Massachusetts', title: 'Massachusetts-Only Open Calls', desc: 'Open calls restricted to photographers and artists residing in Massachusetts.' },
  'massachusetts-rhode-island': { short: 'Massachusetts & Rhode Island', title: 'Massachusetts & Rhode Island Open Calls', desc: 'Open calls restricted to photographers and artists residing in Massachusetts or Rhode Island.' },
  'cape-cod-and-islands': { short: 'Cape Cod & Islands', title: 'Cape Cod & Islands Open Calls', desc: 'Open calls restricted to photographers and artists living on Cape Cod and the Islands \u2014 Barnstable, Dukes and Nantucket counties, Massachusetts. Artists elsewhere in Massachusetts, including Boston, are outside it.' },
  'berkshires': { short: 'Berkshires', title: 'Berkshires Open Calls', desc: 'Open calls restricted to photographers and artists living or working in Berkshire County, Massachusetts, and the surrounding area — including neighboring parts of eastern New York, northwest Connecticut and southern Vermont.' },
  'vermont': { short: 'Vermont', title: 'Vermont Open Calls', desc: 'Open calls restricted to photographers and artists based in Vermont.' },
  'new-hampshire-vermont': { short: 'New Hampshire & Vermont', title: 'New Hampshire & Vermont Open Calls', desc: 'Open calls restricted to photographers and artists residing in New Hampshire or Vermont.' },
  'midwest-us': { short: 'Midwest US', title: 'Midwest US Open Calls', desc: 'Open calls restricted to photographers and artists living or working in the US Midwest — Iowa, Illinois, Indiana, Kansas, Kentucky, Michigan, Minnesota, Missouri, North Dakota, Nebraska, Ohio, South Dakota and Wisconsin.' },
  'southeast-us': { short: 'Southeast US', title: 'Southeast US Open Calls', desc: 'Open calls restricted to photographers and artists living or working in the US Southeast — Alabama, Arkansas, Florida, Georgia, Kentucky, Louisiana, Mississippi, North Carolina, South Carolina, Tennessee, Virginia and West Virginia.' },
  'japan': { short: 'Japan', title: 'Japan-Only Open Calls', desc: 'Open calls restricted to photographers and artists based in Japan.' },
  'vietnam': { short: 'Vietnam', title: 'Vietnam-Only Open Calls', desc: 'Open calls restricted to photographers and artists living in Vietnam.' },
  'england': { short: 'England', title: 'England-Only Open Calls', desc: 'Open calls restricted to photographers and artists based in England.' },
  'south-yorkshire': { short: 'South Yorkshire', title: 'South Yorkshire Open Calls', desc: 'Open calls restricted to photographers and artists local to South Yorkshire and the counties around it — Derbyshire, Lincolnshire, Nottinghamshire and the rest of Yorkshire.' },
  'north-east-england': { short: 'North East England', title: 'North East England Open Calls', desc: 'Open calls restricted to photographers and artists based in the North East of England — Tyne and Wear, Northumberland, County Durham and Tees Valley.' },
  'wales': { short: 'Wales', title: 'Wales-Only Open Calls', desc: 'Open calls restricted to photographers and artists living and working in Wales.' },
  'london': { short: 'London', title: 'London-Only Open Calls', desc: 'Open calls restricted to photographers, artists and creatives based in London.' },
  'oxfordshire': { short: 'Oxfordshire', title: 'Oxfordshire-Only Open Calls', desc: 'Open calls restricted to photographers and artists based in Oxfordshire, England.' },
  'south-west-england': { short: 'South West England', title: 'South West England Open Calls', desc: 'Open calls restricted to photographers and artists based in the South West of England — Bristol, Somerset, Devon, Cornwall, Dorset, Gloucestershire and Wiltshire.' },
  'lower-austria': { short: 'Lower Austria', title: 'Lower Austria Open Calls', desc: 'Open calls restricted to photographers and artists with a connection to Lower Austria (Niederösterreich): residence, workplace or professional ties.' },
  'maritimes': { short: 'Maritimes', title: 'Maritime Canada Open Calls', desc: 'Open calls restricted to photographers and artists from the Maritime provinces of Canada — Nova Scotia, Prince Edward Island and New Brunswick.' },
  'metro-vancouver': { short: 'Metro Vancouver', title: 'Metro Vancouver Open Calls', desc: 'Open calls restricted to photographers and artists residing in Metro Vancouver — the Greater Vancouver Regional District in British Columbia, Canada.' },
  'western-us': { short: 'Western US', title: 'Western US Open Calls', desc: 'Open calls restricted to photographers and artists living in the western United States — Alaska, Arizona, California, Colorado, Hawaii, Idaho, Kansas, Montana, Nebraska, Nevada, New Mexico, North Dakota, Oregon, South Dakota, Texas, Utah, Washington and Wyoming.' },
  'southwest-us': { short: 'Southwest US', title: 'Southwest US Open Calls', desc: 'Open calls restricted to photographers and artists living or working in the American Southwest — Arizona, New Mexico, Texas, Colorado, Utah, Nevada and California.' },
  'bipoc': { short: 'BIPOC artists', title: 'Open Calls for BIPOC Artists', desc: 'Open calls for Black, Indigenous and People of Color (BIPOC) photographers and visual artists.' },
  'bay-area': { short: 'Bay Area', title: 'Bay Area Open Calls', desc: 'Open calls restricted to photographers and artists based in the San Francisco Bay Area.' },
  'chicago-area': { short: 'Chicago area', title: 'Chicago Area Open Calls', desc: 'Open calls restricted to photographers and artists based in the Chicago metropolitan area.' },
  'cincinnati-area': { short: 'Cincinnati area', title: 'Cincinnati Area Open Calls', desc: 'Open calls restricted to photographers and artists based in the greater Cincinnati area, including southwest Ohio, northern Kentucky and southeast Indiana.' },
  'dayton-area': { short: 'Dayton area', title: 'Dayton Area Open Calls', desc: 'Open calls restricted to photographers and artists living within roughly 40 miles of Dayton, Ohio — the Miami Valley and the neighboring corners of eastern Indiana, excluding Columbus and Cincinnati.' },
  'northeast-ohio': { short: 'Northeast Ohio', title: 'Northeast Ohio Open Calls', desc: 'Open calls restricted to photographers and artists based in the northeastern Ohio counties around Cleveland, Akron, Canton and Youngstown.' },
  'atlanta-area': { short: 'Atlanta area', title: 'Atlanta Area Open Calls', desc: 'Open calls restricted to photographers and artists based in Atlanta and the surrounding metro area of Georgia.' },
  'houston-area': { short: 'Houston area', title: 'Houston Area Open Calls', desc: 'Open calls restricted to photographers and artists based in Houston and the surrounding metro area of Texas.' },
  'boston-area': { short: 'Boston area', title: 'Boston Area Open Calls', desc: 'Open calls restricted to photographers and artists based in Boston and the surrounding eastern Massachusetts counties.' },
  'twin-cities-area': { short: 'Twin Cities area', title: 'Twin Cities Area Open Calls', desc: 'Open calls restricted to photographers and artists based in Minneapolis, Saint Paul and the surrounding Twin Cities metropolitan area.' },
  'waco-area': { short: 'Waco area', title: 'Waco Area Open Calls', desc: 'Open calls restricted to photographers and artists based in Waco and the surrounding counties of central Texas.' },
  'abilene-area': { short: 'Abilene area', title: 'Abilene Area Open Calls', desc: 'Open calls restricted to photographers and artists based in Abilene and the surrounding region of west central Texas.' },
  'sioux-falls-area': { short: 'Sioux Falls area', title: 'Sioux Falls Area Open Calls', desc: 'Open calls restricted to photographers and artists living within a short radius of Sioux Falls, South Dakota.' },
  'hudson-valley': { short: 'Hudson Valley', title: 'Hudson Valley Open Calls', desc: 'Open calls restricted to photographers and artists living in New York\'s Hudson Valley, near enough to deliver their work by hand to a venue on the Hudson.' },
  'kansas-region': { short: 'Kansas region', title: 'Kansas Region Open Calls', desc: 'Open calls a Kansas organizer limits to artists of its own region.' },
  'inland-empire': { short: 'Inland Empire', title: 'Inland Empire Open Calls', desc: 'Open calls restricted to photographers and artists living in California\'s Inland Empire \u2014 San Bernardino and Riverside counties, east of Los Angeles.' },
  'inland-northwest': { short: 'Inland Northwest', title: 'Inland Northwest Open Calls', desc: 'Open calls restricted to photographers and artists living in the Inland Northwest \u2014 eastern Washington and northern Idaho.' },
  'art-educators': { short: 'Art educators', title: 'Open Calls for Art Educators', desc: 'Open calls restricted to practicing and retired art teachers, lecturers and arts educators.' },
  'los-angeles': { short: 'Los Angeles', title: 'Los Angeles Open Calls', desc: 'Open calls restricted to photographers and artists based in the greater Los Angeles area.' },
  'philadelphia': { short: 'Philadelphia', title: 'Philadelphia Open Calls', desc: 'Open calls restricted to photographers and artists living in Philadelphia, Pennsylvania.' },
  'portland-area': { short: 'Portland area', title: 'Portland Area Open Calls', desc: 'Open calls restricted to photographers and artists based in the greater Portland, Oregon, area.' },
  'stamford-area': { short: 'Stamford area', title: 'Stamford Area Open Calls', desc: 'Open calls restricted to photographers and artists based in the greater Stamford, Connecticut, area.' },
  'providence-area': { short: 'Providence area', title: 'Providence Area Open Calls', desc: 'Open calls restricted to photographers and artists living in or within about ten miles of Providence, Rhode Island.' },
  'charlotte-area': { short: 'Charlotte area', title: 'Charlotte Area Open Calls', desc: 'Open calls restricted to photographers and artists based in Charlotte, North Carolina, and the surrounding area.' },
  'baltimore-region': { short: 'Baltimore region', title: 'Baltimore Region Open Calls', desc: 'Open calls restricted to photographers and artists based in Baltimore City and its surrounding Maryland counties.' },
  'frederick-county-md': { short: 'Frederick County, MD', title: 'Frederick County, Maryland Open Calls', desc: 'Open calls restricted to photographers and artists living in or attending school in Frederick County, Maryland.' },
  'palm-beach-county': { short: 'Palm Beach County, FL', title: 'Palm Beach County, Florida Open Calls', desc: 'Open calls restricted to photographers and artists who live in Palm Beach County, Florida.' },
  'monroe-county-fl': { short: 'Monroe County, FL', title: 'Monroe County, Florida Open Calls', desc: 'Open calls restricted to photographers and artists who live in Monroe County, Florida — the Florida Keys.' },
  'south-florida': { short: 'South Florida', title: 'South Florida Open Calls', desc: 'Open calls restricted to photographers and artists in South Florida.' },
  'ventura-county': { short: 'Ventura County, CA', title: 'Ventura County, California Open Calls', desc: 'Open calls restricted to photographers and artists living in Ventura County, California, or studying at a college there.' },
  'prince-georges-county-md': { short: "Prince George's County, MD", title: "Prince George's County, Maryland Open Calls", desc: "Open calls restricted to photographers and artists who live, work, study or hold a studio in Prince George's County, Maryland." },
  'mercer-county-nj': { short: 'Mercer County, NJ', title: 'Mercer County, New Jersey Open Calls', desc: 'Open calls restricted to photographers and artists who live in, or hold a permanent studio address in, Mercer County, New Jersey.' },
  'clark-county-nv': { short: 'Clark County, NV', title: 'Clark County, Nevada Open Calls', desc: 'Open calls restricted to photographers and artists who live in Clark County, Nevada, which includes Las Vegas.' },
  'st-joseph-region': { short: 'St. Joseph region', title: 'St. Joseph, Missouri Region Open Calls', desc: 'Open calls restricted to photographers and artists residing within roughly 100 miles of St. Joseph, Missouri — northwest Missouri and the neighboring corners of Kansas, Nebraska and Iowa.' },
  'roanoke-area': { short: 'Roanoke area', title: 'Roanoke, Virginia Area Open Calls', desc: 'Open calls restricted to photographers and artists living within roughly 200 miles of Roanoke, Virginia — western and central Virginia and the neighboring corners of North Carolina, West Virginia, Tennessee, Kentucky and Maryland.' },
  'richmond-area': { short: 'Richmond area', title: 'Richmond, Virginia Area Open Calls', desc: 'Open calls restricted to photographers and artists who live in the Richmond, Virginia, metropolitan area and can take part in gallery operations and events in person.' },
  'southern-illinois': { short: 'Southern Illinois', title: 'Southern Illinois Open Calls', desc: 'Open calls restricted to photographers and artists in named counties of southern Illinois.' },
  'st-louis-region': { short: 'St. Louis region', title: 'St. Louis Region Open Calls', desc: 'Open calls restricted to photographers and artists residing within roughly 150 miles of St. Louis, Missouri — eastern Missouri and neighboring southern Illinois.' },
  'tampa-bay': { short: 'Tampa Bay', title: 'Tampa Bay Open Calls', desc: 'Open calls restricted to photographers and artists based in the Tampa Bay region of Florida — Hillsborough, Manatee, Pasco, Pinellas and Sarasota counties.' },
  'tri-state': { short: 'Tri-State', title: 'Tri-State (NY/NJ/CT) Open Calls', desc: 'Open calls restricted to photographers, artists and curators based in the New York tri-state area — New York, New Jersey and Connecticut.' },
  'wana': { short: 'WANA region', title: 'WANA Region Open Calls', desc: 'Open calls restricted to photographers and artists residing in the Western Asia and North Africa (WANA) region.' },
  'southeast-asia': { short: 'Southeast Asia', title: 'Southeast Asia Open Calls', desc: 'Open calls restricted to photographers and artists from Southeast Asia, including those living or working elsewhere.' },
  'north-africa': { short: 'North Africa', title: 'North Africa Open Calls', desc: 'Open calls restricted to photographers and artists living in North Africa — Algeria, Egypt, Libya, Mauritania, Morocco, Sudan and Tunisia.' },
  'central-west-africa': { short: 'Central & West Africa', title: 'Central & West Africa Open Calls', desc: 'Open calls restricted to photographers, artists and curators who are nationals of and based in Central or West Africa.' },
  'qatar': { short: 'Qatar', title: 'Qatar Open Calls', desc: 'Open calls restricted to photographers and artists based in Qatar.' },
  'iraq': { short: 'Iraq', title: 'Iraq Open Calls', desc: 'Open calls restricted to photographers and artists from Iraq and the Kurdistan Region.' },
  'greece': { short: 'Greece', title: 'Greece-Only Open Calls', desc: 'Open calls restricted to photographers and artists who are Greek nationals or resident in Greece.' },
  'greece-bulgaria-cyprus': { short: 'GR/BG/CY', title: 'Greece, Bulgaria & Cyprus Open Calls', desc: 'Open calls restricted to photographers and artists who are from, or living in, Greece, Bulgaria or Cyprus.' },
  'croatia': { short: 'Croatia', title: 'Croatia-Only Open Calls', desc: 'Open calls restricted to photographers and artists who are Croatian citizens or who live and work in Croatia.' },
  'balkans': { short: 'Balkans', title: 'Balkans-Only Open Calls', desc: 'Open calls restricted to photographers and artists from, or living in, the Balkans — Albania, Bosnia and Herzegovina, Croatia, Kosovo, Montenegro, North Macedonia, Serbia and Slovenia.' },
  'gulf-coast': { short: 'Gulf Coast', title: 'Gulf Coast Open Calls', desc: 'Open calls restricted to photographers and artists residing in the US Gulf Coast states: Texas, Louisiana, Mississippi, Alabama, Georgia and Florida.' },
  'new-england': { short: 'New England', title: 'New England Open Calls', desc: 'Open calls restricted to photographers and artists based in the New England states — Maine, New Hampshire, Vermont, Massachusetts, Rhode Island and Connecticut.' },
  'connecticut': { short: 'Connecticut', title: 'Connecticut Open Calls', desc: 'Open calls restricted to photographers and artists based in Connecticut.' },
  'northeast-us': { short: 'Northeast US', title: 'Northeast US Open Calls', desc: 'Open calls restricted to photographers and artists living in the northeastern United States — the New England states plus New York, New Jersey and Pennsylvania.' },
  'spain': { short: 'Spain', title: 'Spain-Only Open Calls', desc: 'Open calls restricted to photographers and artists born or based in Spain.' },
  'catalonia-balearics': { short: 'Catalonia & Balearics', title: 'Open Calls for Catalonia & the Balearic Islands', desc: 'Open calls restricted to photographers and artists born in or resident in Catalonia or the Balearic Islands.' },
  'india': { short: 'India', title: 'India-Only Open Calls', desc: 'Open calls restricted to photographers and artists based in India.' },
  'south-africa': { short: 'South Africa', title: 'South Africa-Only Open Calls', desc: 'Open calls restricted to photographers and artists living and working in South Africa.' },
  'iranian': { short: 'Iranian artists', title: 'Open Calls for Iranian Artists', desc: 'Open calls for Iranian photographers and visual artists.' },
  'chinese-heritage': { short: 'Chinese heritage', title: 'Open Calls for Artists of Chinese Heritage', desc: 'Open calls for photographers and visual artists of Chinese heritage.' },
  'iraqi-heritage': { short: 'Iraqi heritage', title: 'Open Calls for Artists of Iraqi Heritage', desc: 'Open calls for photographers and visual artists of Iraqi heritage, in Iraq and across the diaspora.' },
  'nigerian-diaspora': { short: 'Nigerian diaspora', title: 'Open Calls for the Nigerian Diaspora', desc: 'Open calls restricted to Nigerian nationals and artists of Nigerian heritage living and working outside Nigeria.' },
  'nigeria': { short: 'Nigeria', title: 'Nigeria-Only Open Calls', desc: 'Open calls restricted to photographers and artists living and working in Nigeria.' },
  'israel': { short: 'Israel', title: 'Israel-Only Open Calls', desc: 'Open calls restricted to photographers and artists based in or professionally active in Israel.' },
  'palestine': { short: 'Palestine', title: 'Palestine Open Calls', desc: 'Open calls restricted to photographers and artists living in Palestine.' },
  '14-plus': { short: '14+', title: 'Open Calls for Artists 14+', desc: 'Open calls restricted to photographers and artists aged 14 or older.' },
  '15-plus': { short: '15+', title: 'Open Calls for Artists 15+', desc: 'Open calls restricted to photographers and artists aged 15 or older.' },
  '16-plus': { short: '16+', title: 'Open Calls for Artists 16+', desc: 'Open calls restricted to photographers and artists aged 16 or older.' },
  '18-plus': { short: '18+', title: 'Open Calls for Artists 18+', desc: 'Open calls restricted to photographers and artists aged 18 or older.' },
  '19-plus': { short: '19+', title: 'Open Calls for Artists 19+', desc: 'Open calls restricted to photographers and artists aged 19 or older.' },
  '21-plus': { short: '21+', title: 'Open Calls for Artists 21+', desc: 'Open calls restricted to photographers and artists aged 21 or older.' },
  '23-plus': { short: '23+', title: 'Open Calls for Artists 23+', desc: 'Open calls restricted to photographers and artists aged 23 or older.' },
  '25-plus': { short: '25+', title: 'Open Calls for Artists 25+', desc: 'Open calls restricted to photographers and artists aged 25 or older.' },
  '30-plus': { short: '30+', title: 'Open Calls for Artists 30+', desc: 'Open calls restricted to photographers and artists aged 30 or older.' },
  '40-plus': { short: '40+', title: 'Open Calls for Artists 40+', desc: 'Open calls restricted to photographers and artists aged 40 or older.' },
  '45-plus': { short: '45+', title: 'Open Calls for Artists 45+', desc: 'Open calls restricted to photographers and artists aged 45 or older.' },
  '50-plus': { short: '50+', title: 'Open Calls for Artists 50+', desc: 'Open calls restricted to photographers and artists aged 50 or older.' },
  '60-plus': { short: '60+', title: 'Open Calls for Artists 60+', desc: 'Open calls restricted to photographers and artists aged 60 or older.' },
  '65-plus': { short: '65+', title: 'Open Calls for Artists 65+', desc: 'Open calls restricted to photographers and artists aged 65 or older.' },
  'student': { short: 'Students', title: 'Open Calls for Students', desc: 'Open calls restricted to student photographers currently enrolled in a degree program.' },
  'ukraine': { short: 'Ukraine', title: 'Ukraine-Only Open Calls', desc: 'Open calls restricted to Ukrainian or Ukraine-based photographers and artists.' },
  'belarus': { short: 'Belarus', title: 'Belarus-Only Open Calls', desc: 'Open calls restricted to Belarusian photographers and artists or those based in Belarus.' },
  'flinta': { short: 'FLINTA', title: 'Open Calls for FLINTA Artists', desc: 'Open calls for FLINTA (female, lesbian, inter, non-binary, trans, agender) photographers and visual artists.' },
  'global-south': { short: 'Global South', title: 'Global South Open Calls', desc: 'Open calls for photographers and artists from the Global South — Africa, the Caribbean, Southeast Asia, Latin America and the Middle East.' },
  'france': { short: 'France', title: 'France-Only Open Calls', desc: 'Open calls restricted to photographers and artists who are French nationals or based in France.' },
  'mid-career': { short: 'Mid-career', title: 'Open Calls for Mid-Career Artists', desc: 'Open calls restricted to mid-career photographers and artists with significant professional experience and exhibition history.' },
  'united-kingdom': { short: 'United Kingdom', title: 'UK-Only Open Calls', desc: 'Open calls restricted to photographers and artists based in the United Kingdom.' },
  'uk-ireland': { short: 'UK & Ireland', title: 'UK & Ireland Open Calls', desc: 'Open calls restricted to photographers and artists based in the United Kingdom or Ireland.' },
  'uk-france': { short: 'UK & France', title: 'UK & France Open Calls', desc: 'Open calls restricted to photographers and artists based in the United Kingdom or France.' },
  'kazakhstan': { short: 'Kazakhstan', title: 'Kazakhstan-Only Open Calls', desc: 'Open calls restricted to photographers and artists from Kazakhstan.' },
  'netherlands': { short: 'Netherlands', title: 'Netherlands-Only Open Calls', desc: 'Open calls restricted to photographers and artists who are Dutch or based in the Netherlands.' },
  'belgium': { short: 'Belgium', title: 'Belgium-Only Open Calls', desc: 'Open calls restricted to photographers and artists who are Belgian or based in Belgium.' },
  'curators': { short: 'Curators & academics', title: 'Open Calls for Curators & Academics', desc: 'Open calls for curators, academics and researchers developing exhibitions or publications.' },
  'organizations': { short: 'Organizations only', title: 'Open Calls for Organizations', desc: 'Open calls where a gallery, art center or institution applies on an artist\'s behalf rather than the artist.' },
  'scientists': { short: 'Scientists', title: 'Open Calls for Scientists', desc: 'Open calls for working scientists and researchers at graduate level and above.' },
  'military-community': { short: 'Military community', title: 'Open Calls for the Military Community', desc: 'Open calls for active-duty service members, veterans and their families.' }
};

// Collect which eligibility tags actually exist in data
const eligibilityTags = {};
data.calls.forEach(c => {
  (c.eligibility || []).forEach(tag => {
    eligibilityTags[tag] = (eligibilityTags[tag] || 0) + 1;
  });
});
const openEligibilityTags = {};
openCalls.forEach(c => {
  (c.eligibility || []).forEach(tag => {
    openEligibilityTags[tag] = (openEligibilityTags[tag] || 0) + 1;
  });
});

// Validate every eligibility tag used in data has a chip label (eligibilityLabel,
// the single source of truth injected into cards.js) AND a facet-page config
// (eligibilityGroups). cards.js no longer keeps a second hand-maintained copy, so
// these two maps can't drift apart from each other the way they used to.
Object.keys(eligibilityTags).forEach(tag => {
  if (!eligibilityGroups[tag]) {
    console.error(`ERROR: Eligibility tag "${tag}" has no entry in eligibilityGroups (generate-pages.js). Add short, title, and desc.`);
    hasErrors = true;
  }
  if (!(tag in eligibilityLabel)) {
    console.error(`ERROR: Eligibility tag "${tag}" has no entry in eligibilityLabel (shared.js) — the chip would render as the raw slug. Add a display label.`);
    hasErrors = true;
  }
});
if (hasErrors) { console.error('Fix errors above before generating.'); process.exit(1); }

const eligibilityPageSlugs = [];
// Only tags some call carries, as the prize, requirements, submit-via and AI-policy facets do (and as the eligibility
// index and Browse list them): a configured tag with no call would be an empty page with no count line, which the
// Count gate refuses — so removing the last such tag from a call stopped every build (2026-11-27, R3).
Object.entries(eligibilityGroups).filter(([tag]) => eligibilityTags[tag]).forEach(([tag, info]) => {
  const tagCalls = data.calls.filter(c => c.eligibility && c.eligibility.includes(tag));
  const stats = listStats(tagCalls);
  const slug = `eligibility/${tag}`;
  // Facet pages stay useful for users but are intentionally not standalone
  // search landing pages during the product-reset test.
  const robotsDirective = 'noindex, follow';

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  ${HEAD({ title: `${escapeHtml(info.title)} ${YEAR}`, description: escapeHtml(info.desc), canonical: `${SITE}/${slug}`, jsonLd: collectionPageLd(`${info.title} ${YEAR}`, info.desc, `${SITE}/${slug}/`), breadcrumbs: [{ name: 'Eligibility', url: `${SITE}/eligibility/` }, { name: info.title, url: `${SITE}/${slug}/` }], cssVersion, robots: robotsDirective })}
</head>
<body>

  ${buildHeader()}

  <main>
    ${buildHero('<nav class="breadcrumbs"><a href="/">All open calls</a> / <a href="/eligibility/">Eligibility</a></nav>', escapeHtml(info.title), listSubtitle(info.desc, stats))}

    <section class="calls-list" id="callsList">
${buildStaticCallList(tagCalls)}
    </section>

    ${FOOTER}
  </main>

  ${CARDS_SCRIPT(cssVersion)}

</body>
</html>`;

  eligibilityPageSlugs.push(tag);
  writeGenerated(`${slug}/index.html`, html);
  console.log(`  Eligibility page: ${tag} (${stats.total} calls, ${stats.open} open)`);
});

// Eligibility index page
const eligibilityOrder = [
  { heading: 'Who can apply', tags: ['women', 'non-binary', 'flinta', 'black', 'bipoc', 'native-american', 'lgbtq', 'neurodivergent-disabled', 'immigrant', 'iranian', 'chinese-heritage', 'iraqi-heritage', 'emerging', 'mid-career', 'student', 'professional', 'curators', 'organizations', 'art-educators', 'scientists', 'military-community', 'parents', 'under-25', 'under-30', 'under-35', 'under-36', 'under-40', 'under-45', '14-plus', '15-plus', '16-plus', '18-plus', '19-plus', '21-plus', '23-plus', '25-plus', '30-plus', '40-plus', '45-plus', '50-plus', '60-plus', '65-plus', '10-18', '14-18', '12-25', '13-25', '18-26', '18-28', '8-18', '8-22', '14-24', '16-25', '14-29', '18-35', '6-21', '25-and-under'] },
  { heading: 'Where', tags: ['united-states', 'new-york-city', 'new-york-state', 'central-new-york', 'western-new-york', 'alaska', 'hawaii-island', 'hawaii', 'pacific-northwest', 'arkansas', 'california', 'colorado', 'colorado-western-nc', 'florida', 'south-florida', 'georgia', 'idaho', 'montana', 'wyoming', 'maryland', 'prince-georges-county-md', 'mercer-county-nj', 'clark-county-nv', 'palm-beach-county', 'monroe-county-fl', 'massachusetts', 'massachusetts-rhode-island', 'cape-cod-and-islands', 'connecticut', 'berkshires', 'michigan', 'detroit-area', 'minnesota', 'minnesota-nyc', 'indiana', 'ohio', 'northeast-ohio', 'lakewood-co', 'kentucky', 'oh-ky-in', 'alabama', 'new-hampshire-vermont', 'new-jersey', 'new-mexico', 'oklahoma', 'south-dakota', 'oregon', 'oregon-washington', 'texas', 'utah', 'virginia', 'arizona', 'washington', 'wisconsin', 'chippewa-valley', 'vermont', 'bay-area', 'san-ramon', 'san-diego', 'greensboro', 'chicago-area', 'cincinnati-area', 'dayton-area', 'atlanta-area', 'charlotte-area', 'houston-area', 'boston-area', 'twin-cities-area', 'waco-area', 'abilene-area', 'west-michigan', 'sioux-falls-area', 'hudson-valley', 'kansas-region', 'inland-empire', 'inland-northwest', 'los-angeles', 'philadelphia', 'portland-area', 'stamford-area', 'providence-area', 'baltimore-region', 'washington-dc', 'dc-maryland-virginia', 'frederick-county-md', 'st-joseph-region', 'st-louis-region', 'southern-illinois', 'roanoke-area', 'richmond-area', 'northern-california', 'southern-california', 'ventura-county', 'sonoma-county', 'central-valley-ca', 'sullivan-county', 'boulder-area', 'tampa-bay', 'tri-state', 'ark-la-tex', 'south-central-us', 'central-us', 'ks-ne-mo-ok-co', 'mn-ia-wi', 'wi-ia-mn-il-mi', 'in-oh-il-mi-ky-mo-ia-wi-ks-ne', 'continental-us', 'new-england', 'northeast-us', 'great-lakes', 'gulf-coast', 'mid-atlantic-us', 'va-wv-md-dc-nc', 'de-pa-md-nj-va-dc', 'midwest-us', 'western-us', 'southwest-us', 'southeast-us', 'canada', 'ontario', 'metro-vancouver', 'us-canada', 'north-america', 'europe', 'europe-mediterranean', 'australia', 'south-australia', 'nsw-act', 'australia-new-zealand', 'new-zealand', 'baltics-finland', 'finland-west-africa', 'baltic-states', 'lithuania', 'argentina', 'bulgaria', 'commonwealth', 'france', 'germany', 'india', 'ireland', 'israel', 'palestine', 'italy', 'japan', 'kazakhstan', 'lower-austria', 'germany-austria-switzerland', 'malta', 'maritimes', 'morocco', 'algeria', 'netherlands', 'belgium', 'nordic', 'copenhagen', 'cologne', 'sweden', 'poland', 'portugal', 'portugal-lusophone-africa', 'spain', 'catalonia-balearics', 'switzerland', 'taiwan', 'ukraine', 'belarus', 'united-kingdom', 'uk-ireland', 'uk-france', 'england', 'london', 'north-east-england', 'south-yorkshire', 'oxfordshire', 'south-west-england', 'wales', 'singapore', 'philippines', 'vietnam', 'southeast-asia', 'hong-kong-macau', 'non-european', 'wana', 'north-africa', 'qatar', 'iraq', 'central-west-africa', 'south-africa', 'nigeria', 'nigerian-diaspora', 'greece', 'greece-bulgaria-cyprus', 'croatia', 'balkans'] },
  { heading: 'Medium', tags: ['analog-photography', 'alternative-process'] },
  { heading: 'Focus', tags: ['african-diaspora', 'asian-american', 'caribbean', 'global-south', 'jewish', 'latin-america', 'puerto-rico', 'south-asian'] },
  { heading: 'Other', tags: ['membership-required'] }
];

// Validate all used eligibility tags appear in eligibilityOrder
const allOrderedTags = new Set(eligibilityOrder.flatMap(g => g.tags));
Object.keys(eligibilityTags).forEach(tag => {
  if (!allOrderedTags.has(tag)) {
    console.error(`ERROR: Eligibility tag "${tag}" exists in data but is not listed in eligibilityOrder. Add it to a group.`);
    process.exit(1);
  }
});

function buildEligibilityIndexItems() {
  // INDEX RULE, group-aware version: a tag with an open call stays in its
  // heading group; a tag whose calls have all closed collects into one archive
  // section at the bottom. Counts are listedCount() — what each page lists first.
  let html = '';
  const archived = [];
  const countOf = tag => listedCount({ total: eligibilityTags[tag] || 0, open: openEligibilityTags[tag] || 0 });
  const byCount = (a, b) => countOf(b) - countOf(a) ||
    eligibilityGroups[a].short.localeCompare(eligibilityGroups[b].short);
  const item = tag => indexItem(`/eligibility/${tag}/`, escapeHtml(eligibilityGroups[tag].short), countOf(tag));

  eligibilityOrder.forEach(group => {
    const present = group.tags.filter(t => eligibilityTags[t]);
    const live = present.filter(t => (openEligibilityTags[t] || 0) > 0).sort(byCount);
    present.filter(t => !(openEligibilityTags[t] || 0)).forEach(t => archived.push(t));
    if (!live.length) return;
    html += `<h3 class="section-header">${escapeHtml(group.heading)}</h3>\n`;
    live.forEach(tag => { html += item(tag); });
  });

  if (archived.length) {
    archived.sort(byCount);
    html += `<h3 class="section-header">${ARCHIVE_HEADING}</h3>\n`;
    archived.forEach(tag => { html += item(tag); });
  }
  return html;
}

const ELIGIBILITY_INDEX_DESC = 'Open calls for photographers and visual artists, grouped by who can apply and what work each call accepts.';
if (eligibilityPageSlugs.length) {
  const eligIndexHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  ${HEAD({ title: `Open Calls by Eligibility ${YEAR}`, description: ELIGIBILITY_INDEX_DESC, canonical: `${SITE}/eligibility`, jsonLd: collectionPageLd(`Open Calls by Eligibility ${YEAR}`, ELIGIBILITY_INDEX_DESC, `${SITE}/eligibility/`), cssVersion, robots: 'noindex, follow' })}
</head>
<body>

  ${buildHeader()}

  <main>
    ${buildHero('', 'Eligibility', ELIGIBILITY_INDEX_DESC)}

    <section class="index-list" id="indexList">
      ${buildEligibilityIndexItems()}
    </section>

    <p class="browse-more"><a href="/browse/">Browse by category, location, organization</a></p>

    ${FOOTER}
  </main>

  ${CARDS_SCRIPT(cssVersion)}

</body>
</html>`;

  writeGenerated('eligibility/index.html', eligIndexHtml);
  console.log(`  Eligibility index page (${eligibilityPageSlugs.length} groups)`);
}

// === Prize category pages ===
const prizeGroups = {
  'cash': { short: 'Cash prize', title: 'Open Calls with Cash Prizes', desc: 'Open calls whose prize includes cash, a grant, a stipend, a budget, a voucher, a subscription or equipment.' },
  'exhibition': { short: 'Exhibition', title: 'Open Calls with Exhibition Prizes', desc: 'Open calls whose prize includes a solo or group exhibition or gallery representation.' },
  'publication': { short: 'Publication', title: 'Open Calls with Publication Prizes', desc: 'Open calls whose prize includes publication: a photobook, a catalog, a magazine feature or a print edition.' },
  'residency': { short: 'Residency', title: 'Open Calls with Residency Prizes', desc: 'Open calls whose prize includes a residency, studio access or accommodation.' },
  'fellowship': { short: 'Fellowship', title: 'Open Calls with Fellowship Prizes', desc: 'Open calls whose prize includes a fellowship.' }
};

const prizeCatTags = {};
data.calls.forEach(c => {
  derivePrizeCategories(c.prize).forEach(tag => {
    prizeCatTags[tag] = (prizeCatTags[tag] || 0) + 1;
  });
});
const openPrizeCatTags = {};
openCalls.forEach(c => {
  derivePrizeCategories(c.prize).forEach(tag => {
    openPrizeCatTags[tag] = (openPrizeCatTags[tag] || 0) + 1;
  });
});

const prizeCatPageSlugs = [];
Object.entries(prizeCatTags).forEach(([tag]) => {
  const info = prizeGroups[tag];
  if (!info) return;
  const tagCalls = data.calls.filter(c => derivePrizeCategories(c.prize).includes(tag));
  const stats = listStats(tagCalls);
  const slug = `prize/${tag}`;
  const robotsDirective = 'noindex, follow';

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  ${HEAD({ title: `${escapeHtml(info.title)} ${YEAR}`, description: escapeHtml(info.desc), canonical: `${SITE}/${slug}`, jsonLd: collectionPageLd(`${info.title} ${YEAR}`, info.desc, `${SITE}/${slug}/`), breadcrumbs: [{ name: 'Prizes', url: `${SITE}/prize/` }, { name: info.title, url: `${SITE}/${slug}/` }], cssVersion, robots: robotsDirective })}
</head>
<body>

  ${buildHeader()}

  <main>
    ${buildHero('<nav class="breadcrumbs"><a href="/">All open calls</a> / <a href="/prize/">Prizes</a></nav>', escapeHtml(info.title), listSubtitle(info.desc, stats))}

    <section class="calls-list" id="callsList">
${buildStaticCallList(tagCalls)}
    </section>

    ${FOOTER}
  </main>

  ${CARDS_SCRIPT(cssVersion)}

</body>
</html>`;

  prizeCatPageSlugs.push(tag);
  writeGenerated(`${slug}/index.html`, html);
  console.log(`  Prize page: ${tag} (${stats.total} calls, ${stats.open} open)`);
});

// Prize index page
const PRIZE_INDEX_DESC = 'Open calls for photographers and visual artists, grouped by what the prize includes.';
const prizeOrder = ['cash', 'exhibition', 'publication', 'residency', 'fellowship'];

function buildPrizeIndexItems() {
  return buildIndexItems(prizeOrder.filter(t => prizeCatTags[t]).map(tag => ({
    href: `/prize/${tag}/`,
    label: prizeGroups[tag].short,
    total: prizeCatTags[tag] || 0,
    open: openPrizeCatTags[tag] || 0
  })));
}

if (prizeCatPageSlugs.length) {
  const prizeIndexHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  ${HEAD({ title: `Open Calls by Prize Type ${YEAR}`, description: PRIZE_INDEX_DESC, canonical: `${SITE}/prize`, jsonLd: collectionPageLd(`Open Calls by Prize Type ${YEAR}`, PRIZE_INDEX_DESC, `${SITE}/prize/`), cssVersion, robots: 'noindex, follow' })}
</head>
<body>

  ${buildHeader()}

  <main>
    ${buildHero('', 'Prizes', PRIZE_INDEX_DESC)}

    <section class="index-list" id="indexList">
      ${buildPrizeIndexItems()}
    </section>

    <p class="browse-more"><a href="/browse/">Browse by category, location, organization</a></p>

    ${FOOTER}
  </main>

  ${CARDS_SCRIPT(cssVersion)}

</body>
</html>`;

  writeGenerated('prize/index.html', prizeIndexHtml);
  console.log(`  Prize index page (${prizeCatPageSlugs.length} groups)`);
}

// === Requirements (submission) pages ===
const requirementGroups = {
  '1-image': { short: 'Single image', title: 'Open Calls Requiring a Single Image', desc: 'Open calls that ask for a single image.' },
  '2-5-images': { short: '2–5 images', title: 'Open Calls Requiring 2–5 Images', desc: 'Open calls accepting a set of 2–5 images.' },
  '6-10-images': { short: '6–10 images', title: 'Open Calls Requiring 6–10 Images', desc: 'Open calls accepting a set of 6–10 images.' },
  '11-20-images': { short: '11–20 images', title: 'Open Calls Requiring 11–20 Images', desc: 'Open calls accepting a set of 11–20 images.' },
  '21-plus-images': { short: '21+ images', title: 'Open Calls Requiring 21+ Images', desc: 'Open calls accepting more than 20 images.' },
  'unlimited': { short: 'Unlimited images', title: 'Open Calls With No Image Limit', desc: 'Open calls that place no cap on the number of images you can submit.' },
  'portfolio': { short: 'Portfolio / series', title: 'Open Calls Requiring a Portfolio', desc: 'Open calls asking for a portfolio, a cohesive series or a body of work rather than a fixed number of images.' },
  'photobook': { short: 'Photobook / dummy', title: 'Open Calls Requiring a Photobook', desc: 'Open calls asking for a photobook, a book dummy or a zine.' },
  'proposal': { short: 'Proposal / project', title: 'Open Calls Requiring a Proposal', desc: 'Open calls asking for a project proposal, a statement of intent or a budget alongside the work.' }
};
const requirementOrder = ['1-image', '2-5-images', '6-10-images', '11-20-images', '21-plus-images', 'unlimited', 'portfolio', 'photobook', 'proposal'];

const requirementTags = {};
const openRequirementTags = {};
data.calls.forEach(c => {
  const b = deriveRequirementBucket(c.requirements);
  if (!b) return;
  requirementTags[b] = (requirementTags[b] || 0) + 1;
  if (isCallOpen(c.deadline)) openRequirementTags[b] = (openRequirementTags[b] || 0) + 1;
});

const requirementPageSlugs = [];
requirementOrder.filter(tag => requirementTags[tag]).forEach(tag => {
  const info = requirementGroups[tag];
  const tagCalls = data.calls.filter(c => deriveRequirementBucket(c.requirements) === tag);
  const stats = listStats(tagCalls);
  const slug = `requirements/${tag}`;
  const robotsDirective = 'noindex, follow';

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  ${HEAD({ title: `${escapeHtml(info.title)} ${YEAR}`, description: escapeHtml(info.desc), canonical: `${SITE}/${slug}`, jsonLd: collectionPageLd(`${info.title} ${YEAR}`, info.desc, `${SITE}/${slug}/`), breadcrumbs: [{ name: 'Requirements', url: `${SITE}/requirements/` }, { name: info.title, url: `${SITE}/${slug}/` }], cssVersion, robots: robotsDirective })}
</head>
<body>

  ${buildHeader()}

  <main>
    ${buildHero('<nav class="breadcrumbs"><a href="/">All open calls</a> / <a href="/requirements/">Requirements</a></nav>', escapeHtml(info.title), listSubtitle(info.desc, stats))}

    <section class="calls-list" id="callsList">
${buildStaticCallList(tagCalls)}
    </section>

    ${FOOTER}
  </main>

  ${CARDS_SCRIPT(cssVersion)}

</body>
</html>`;

  requirementPageSlugs.push(tag);
  writeGenerated(`${slug}/index.html`, html);
  console.log(`  Requirements page: ${tag} (${stats.total} calls, ${stats.open} open)`);
});

// Requirements index page
const REQUIREMENTS_INDEX_DESC = 'Open calls for photographers and visual artists, grouped by what you submit.';
function buildRequirementIndexItems() {
  return buildIndexItems(requirementOrder.filter(t => requirementTags[t]).map(tag => ({
    href: `/requirements/${tag}/`,
    label: requirementGroups[tag].short,
    total: requirementTags[tag] || 0,
    open: openRequirementTags[tag] || 0
  })));
}

if (requirementPageSlugs.length) {
  const requirementsIndexHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  ${HEAD({ title: `Open Calls by Submission Requirements ${YEAR}`, description: REQUIREMENTS_INDEX_DESC, canonical: `${SITE}/requirements`, jsonLd: collectionPageLd(`Open Calls by Submission Requirements ${YEAR}`, REQUIREMENTS_INDEX_DESC, `${SITE}/requirements/`), cssVersion, robots: 'noindex, follow' })}
</head>
<body>

  ${buildHeader()}

  <main>
    ${buildHero('', 'Requirements', REQUIREMENTS_INDEX_DESC)}

    <section class="index-list" id="indexList">
      ${buildRequirementIndexItems()}
    </section>

    <p class="browse-more"><a href="/browse/">Browse by category, location, organization</a></p>

    ${FOOTER}
  </main>

  ${CARDS_SCRIPT(cssVersion)}

</body>
</html>`;

  writeGenerated('requirements/index.html', requirementsIndexHtml);
  console.log(`  Requirements index page (${requirementPageSlugs.length} groups)`);
}

// === Submit-via (submission method) pages ===
// One honest method per call (Website / Email / Post / WeTransfer / Instagram /
// Dropbox / Google Drive), grouped with the SAME submitViaLabel() the "Submit via"
// row links from. The label on every detail page points at /submit-via/.
const submitViaGroups = {
  'website':      { label: 'Website',      short: 'Website / form', title: 'Open Calls You Submit Online',           desc: 'Open calls you enter through the organizer\'s website, an online entry form or a submission platform.' },
  'email':        { label: 'Email',        short: 'Email',          title: 'Open Calls You Submit by Email',          desc: 'Open calls you enter by emailing your work directly to the organizer.' },
  'post':         { label: 'Post',         short: 'Post / mail',    title: 'Open Calls You Submit by Post',           desc: 'Open calls that ask for physical prints, books or materials sent by mail.' },
  'in-person':    { label: 'In person',    short: 'In person',      title: 'Open Calls You Submit in Person',         desc: 'Open calls where the work or the entry form is handed in at the venue.' },
  'wetransfer':   { label: 'WeTransfer',   short: 'WeTransfer',     title: 'Open Calls You Submit via WeTransfer',    desc: 'Open calls that collect files through WeTransfer or a similar file-transfer service.' },
  'instagram':    { label: 'Instagram',    short: 'Instagram',      title: 'Open Calls You Submit via Instagram',     desc: 'Open calls you enter through Instagram, by tagging, posting or sending a direct message.' },
  'dropbox':      { label: 'Dropbox',      short: 'Dropbox',        title: 'Open Calls You Submit via Dropbox',       desc: 'Open calls that collect files through a shared Dropbox folder or link.' },
  'google-drive': { label: 'Google Drive', short: 'Google Drive',   title: 'Open Calls You Submit via Google Drive',  desc: 'Open calls that collect files through a shared Google Drive folder or link.' }
};
const submitViaOrder = ['website', 'email', 'post', 'in-person', 'wetransfer', 'instagram', 'dropbox', 'google-drive'];
const submitViaSlugByLabel = {};
submitViaOrder.forEach(slug => { submitViaSlugByLabel[submitViaGroups[slug].label] = slug; });

const submitViaTags = {};
const openSubmitViaTags = {};
data.calls.forEach(c => {
  if (!c.submitVia) return;
  const slug = submitViaSlugByLabel[submitViaLabel(c.submitVia)];
  if (!slug) return;
  submitViaTags[slug] = (submitViaTags[slug] || 0) + 1;
  if (isCallOpen(c.deadline)) openSubmitViaTags[slug] = (openSubmitViaTags[slug] || 0) + 1;
});

// Build a sub-page for every method that has at least one call, open or past —
// the page lists its past calls under "Past", so it's never an empty page, and
// the submit-via index can link every method it counts.
const submitViaPageSlugs = [];
submitViaOrder.filter(slug => submitViaTags[slug]).forEach(slug => {
  const info = submitViaGroups[slug];
  const methodCalls = data.calls.filter(c => submitViaSlugByLabel[submitViaLabel(c.submitVia)] === slug);
  const stats = listStats(methodCalls);
  const pageSlug = `submit-via/${slug}`;

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  ${HEAD({ title: `${escapeHtml(info.title)} ${YEAR}`, description: escapeHtml(info.desc), canonical: `${SITE}/${pageSlug}`, jsonLd: collectionPageLd(`${info.title} ${YEAR}`, info.desc, `${SITE}/${pageSlug}/`), breadcrumbs: [{ name: 'Submit via', url: `${SITE}/submit-via/` }, { name: info.title, url: `${SITE}/${pageSlug}/` }], cssVersion, robots: 'noindex, follow' })}
</head>
<body>

  ${buildHeader()}

  <main>
    ${buildHero('<nav class="breadcrumbs"><a href="/">All open calls</a> / <a href="/submit-via/">Submit via</a></nav>', escapeHtml(info.title), listSubtitle(info.desc, stats))}

    <section class="calls-list" id="callsList">
${buildStaticCallList(methodCalls)}
    </section>

    ${FOOTER}
  </main>

  ${CARDS_SCRIPT(cssVersion)}

</body>
</html>`;

  submitViaPageSlugs.push(slug);
  writeGenerated(`${pageSlug}/index.html`, html);
  console.log(`  Submit-via page: ${slug} (${stats.total} calls, ${stats.open} open)`);
});

// Submit-via index (hub) page — the target of the "Submit via" detail-page label.
function buildSubmitViaIndexItems() {
  return buildIndexItems(submitViaPageSlugs.map(slug => ({
    href: `/submit-via/${slug}/`,
    label: submitViaGroups[slug].short,
    total: submitViaTags[slug] || 0,
    open: openSubmitViaTags[slug] || 0
  })));
}

if (submitViaPageSlugs.length) {
  const submitViaDesc = 'Open calls for photographers and visual artists, grouped by how you send your work.';
  const submitViaIndexHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  ${HEAD({ title: `Open Calls by Submission Method ${YEAR}`, description: submitViaDesc, canonical: `${SITE}/submit-via`, jsonLd: collectionPageLd(`Open Calls by Submission Method ${YEAR}`, submitViaDesc, `${SITE}/submit-via/`), cssVersion, robots: 'noindex, follow' })}
</head>
<body>

  ${buildHeader()}

  <main>
    ${buildHero('', 'Submit via', submitViaDesc)}

    <section class="index-list" id="indexList">
      ${buildSubmitViaIndexItems()}
    </section>

    <p class="browse-more"><a href="/browse/">Browse by category, location, organization</a></p>

    ${FOOTER}
  </main>

  ${CARDS_SCRIPT(cssVersion)}

</body>
</html>`;

  writeGenerated('submit-via/index.html', submitViaIndexHtml);
  console.log(`  Submit-via index page (${submitViaPageSlugs.length} methods)`);
}

// === AI policy pages ===
// The "AI policy" row on every detail page links here (owner, 2026-11-23). The
// stored wording stays as written on the call page; aiPolicyBucket() (shared.js)
// files it under one of three groups. Wordings it can't file stay unlinked.
const aiPolicyGroups = {
  'accepted':     { short: 'AI accepted',     title: 'Open Calls That Accept AI Work',        desc: 'Open calls that accept AI-generated or AI-assisted work — some ask you to disclose it; some keep a separate category for it.' },
  'editing-only': { short: 'AI editing only', title: 'Open Calls That Allow AI Editing Only', desc: 'Open calls that allow AI editing or assistance but not AI-generated work.' },
  'not-accepted': { short: 'No AI',           title: 'Open Calls That Do Not Accept AI',      desc: 'Open calls whose rules say AI is not accepted in the work you submit.' }
};
const aiPolicyOrder = ['accepted', 'editing-only', 'not-accepted'];

const aiPolicyTags = {};
const openAiPolicyTags = {};
data.calls.forEach(c => {
  const b = aiPolicyBucket(c.ai);
  if (!b) return;
  aiPolicyTags[b] = (aiPolicyTags[b] || 0) + 1;
  if (isCallOpen(c.deadline)) openAiPolicyTags[b] = (openAiPolicyTags[b] || 0) + 1;
});

const aiPolicyPageSlugs = [];
aiPolicyOrder.filter(tag => aiPolicyTags[tag]).forEach(tag => {
  const info = aiPolicyGroups[tag];
  const tagCalls = data.calls.filter(c => aiPolicyBucket(c.ai) === tag);
  const stats = listStats(tagCalls);
  const slug = `ai-policy/${tag}`;

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  ${HEAD({ title: `${escapeHtml(info.title)} ${YEAR}`, description: escapeHtml(info.desc), canonical: `${SITE}/${slug}`, jsonLd: collectionPageLd(`${info.title} ${YEAR}`, info.desc, `${SITE}/${slug}/`), breadcrumbs: [{ name: 'AI policy', url: `${SITE}/ai-policy/` }, { name: info.title, url: `${SITE}/${slug}/` }], cssVersion, robots: 'noindex, follow' })}
</head>
<body>

  ${buildHeader()}

  <main>
    ${buildHero('<nav class="breadcrumbs"><a href="/">All open calls</a> / <a href="/ai-policy/">AI policy</a></nav>', escapeHtml(info.title), listSubtitle(info.desc, stats))}

    <section class="calls-list" id="callsList">
${buildStaticCallList(tagCalls)}
    </section>

    ${FOOTER}
  </main>

  ${CARDS_SCRIPT(cssVersion)}

</body>
</html>`;

  aiPolicyPageSlugs.push(tag);
  writeGenerated(`${slug}/index.html`, html);
  console.log(`  AI policy page: ${tag} (${stats.total} calls, ${stats.open} open)`);
});

if (aiPolicyPageSlugs.length) {
  const aiPolicyDesc = "Open calls for photographers and visual artists, grouped by what each call's rules say about AI.";
  const aiPolicyIndexHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  ${HEAD({ title: `Open Calls by AI Policy ${YEAR}`, description: aiPolicyDesc, canonical: `${SITE}/ai-policy`, jsonLd: collectionPageLd(`Open Calls by AI Policy ${YEAR}`, aiPolicyDesc, `${SITE}/ai-policy/`), cssVersion, robots: 'noindex, follow' })}
</head>
<body>

  ${buildHeader()}

  <main>
    ${buildHero('', 'AI policy', aiPolicyDesc)}

    <section class="index-list" id="indexList">
      ${buildIndexItems(aiPolicyPageSlugs.map(tag => ({ href: `/ai-policy/${tag}/`, label: aiPolicyGroups[tag].short, total: aiPolicyTags[tag] || 0, open: openAiPolicyTags[tag] || 0 })))}
    </section>

    <p class="browse-more"><a href="/browse/">Browse by category, location, organization</a></p>

    ${FOOTER}
  </main>

  ${CARDS_SCRIPT(cssVersion)}

</body>
</html>`;

  writeGenerated('ai-policy/index.html', aiPolicyIndexHtml);
  console.log(`  AI policy index page (${aiPolicyPageSlugs.length} groups)`);
}

// === US state tallies ===
// usStateNames + stateNameToAbbr come from shared.js (single source of truth).
// Counted before the country pages because /united-states/ lists STATES rather
// than calls, and that index has to follow the same INDEX RULE as every other.
const stateCounts = {};
const openStateCounts = {};
// The state of a US call: the part before "USA" in its location, a full state name folded to its code (one page per
// state). The state counts and the state pages use this one rule (2026-11-27, R3: the pages matched ", WA," anywhere,
// so "Perth, WA, Australia" would have been listed under Washington).
function usStateOf(c) {
  if (!c.location || !c.location.endsWith('USA')) return '';
  const parts = c.location.split(',');
  const state = parts.length >= 3 ? parts[parts.length - 2].trim() : '';
  return state && stateNameToAbbr[state] ? stateNameToAbbr[state] : state;
}
data.calls.forEach(c => {
  const state = usStateOf(c);
  if (state) {
    stateCounts[state] = (stateCounts[state] || 0) + 1;
    if (isCallOpen(c.deadline)) {
      openStateCounts[state] = (openStateCounts[state] || 0) + 1;
    }
  }
});

// The state list shown ON /united-states/ (that page indexes states, not calls).
const usStateIndexItems = buildIndexItems(Object.keys(stateCounts).map(state => {
  const fullName = usStateNames[state] || state;
  return {
    href: `/united-states/${slugify(fullName)}/`,
    label: fullName,
    total: stateCounts[state] || 0,
    open: openStateCounts[state] || 0
  };
}));

// === Country landing pages ===
// countryNames: with the helpers above listSubtitle (the page sentences use it).
Object.entries(countryCounts)
  .forEach(([country]) => {
    const fullName = countryNames[country] || country;
    const countrySlug = countrySlugs[country] || slugify(country);
    const slug = countrySlug;
    // A call already has this address (a call slugged "japan" or "online"): writing the country page would replace it.
    if (slugMap[slug]) {
      console.error(`  ERROR: Country page "${slug}" collides with call "${slugMap[slug]}". Rename the call's slug.`);
      hasErrors = true;
      return;
    }
    const isOnline = country === 'Online';
    const countryCalls = data.calls.filter(c => getCountry(c.location) === country);
    const stats = listStats(countryCalls);
    const openCount = stats.open;
    const indexable = shouldIndexCountryPage(country, openCount);
    const robotsDirective = robotsFor(indexable);
    const title = isOnline ? 'Online Open Calls for Artists' : `Open Calls for Artists in ${fullName}`;
    // The page lists the calls whose location is in the country (getCountry), not calls open to its artists: the sentence
    // says what they are and where, counted from them ("Exhibitions, competitions and grants in Japan, from 12 organizers.").
    const desc = isOnline
      ? `Online ${callKinds(countryCalls)}, ${callSources(countryCalls, { countries: false })}.`
      : `${capFirst(callKinds(countryCalls))} in ${fullName}, ${callSources(countryCalls, { countries: false })}.`;

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  ${HEAD({ title: `${escapeHtml(title)} ${YEAR}`, description: escapeHtml(desc), canonical: `${SITE}/${slug}`, jsonLd: collectionPageLd(`${title} ${YEAR}`, desc, `${SITE}/${slug}/`), breadcrumbs: [{ name: 'Locations', url: `${SITE}/locations/` }, { name: country, url: `${SITE}/${slug}/` }], cssVersion, robots: robotsDirective })}
</head>
<body>

  ${buildHeader()}

  <main>
    ${buildHero(buildBreadcrumbs('Locations', '/locations'), escapeHtml(title), listSubtitle(desc, stats))}

    <section class="${country === 'USA' ? 'index-list' : 'calls-list'}" id="callsList">
${country === 'USA' ? usStateIndexItems : buildStaticCallList(countryCalls)}
    </section>

    ${FOOTER}
  </main>

  ${CARDS_SCRIPT(cssVersion)}
${country === 'USA' ? `  <!-- /united-states/ lists STATES, not calls. The list is build-time data,
       so it ships fully rendered and needs no hydration — nothing to drift. -->`
    : ''}

</body>
</html>`;

    slugMap[slug] = `country: ${fullName}`;
    // Every generated country page is linkable (noindex pages included); the
    // `indexable` flag only controls SEO robots + sitemap, not internal links.
    linkedCountrySlugs.push(slug);
    writeGenerated(`${slug}/index.html`, html);
    if (indexable) sitemapEntries.push(`${SITE}/${slug}`);
    console.log(`  Country page: ${slug} (${stats.total} calls, ${stats.open} open)`);
  });

// === US State landing pages ===
Object.entries(stateCounts).forEach(([state]) => {
  const fullStateName = usStateNames[state] || state;
  const stateSlug = slugify(fullStateName);
  const slug = `united-states/${stateSlug}`;
  const stateCalls = data.calls.filter(c => usStateOf(c) === state);
  const stats = listStats(stateCalls);
  const indexable = shouldIndexStatePage(stats.open);
  const robotsDirective = robotsFor(indexable);
  const title = `Open Calls for Artists in ${fullStateName}`;
  const desc = `${capFirst(callKinds(stateCalls))} in ${fullStateName}, ${callSources(stateCalls, { countries: false })}.`;

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  ${HEAD({ title: `${escapeHtml(title)} ${YEAR}`, description: escapeHtml(desc), canonical: `${SITE}/${slug}`, jsonLd: collectionPageLd(`${title} ${YEAR}`, desc, `${SITE}/${slug}/`), breadcrumbs: [{ name: 'Locations', url: `${SITE}/locations/` }, { name: 'United States', url: `${SITE}/united-states/` }, { name: state, url: `${SITE}/${slug}/` }], cssVersion, robots: robotsDirective })}
</head>
<body>

  ${buildHeader()}

  <main>
    ${buildHero('<nav class="breadcrumbs"><a href="/">All open calls</a> / <a href="/locations/">Locations</a> / <a href="/united-states/">United States</a></nav>', escapeHtml(title), listSubtitle(desc, stats))}

    <section class="calls-list" id="callsList">
${buildStaticCallList(stateCalls)}
    </section>

    ${FOOTER}
  </main>

  ${CARDS_SCRIPT(cssVersion)}

</body>
</html>`;

  slugMap[slug] = `state: ${fullStateName}`;
  writeGenerated(`${slug}/index.html`, html);
  if (indexable) sitemapEntries.push(`${SITE}/${slug}`);
  console.log(`  State page: ${slug} (${stats.total} calls, ${stats.open} open)`);
});

// === Org landing pages ===
Object.entries(orgCounts)
  .forEach(([org]) => {
    const orgSlug = slugify(org);
    const slug = orgSlug;
    const orgCalls = data.calls.filter(c => c.org === org);
    const stats = listStats(orgCalls);
    const robotsDirective = 'noindex, follow';
    const title = `${org} - Open Calls`;
    // What the organizer's calls are, counted from them, and who runs them, in the call page's words ("Organized by").
    const desc = endSentence(`${capFirst(callKinds(orgCalls))} organized by ${org}`);   // an organizer named "Association Sylvia S." ends it

    // Check for slug collision with reserved system pages or call/country pages
    if (RESERVED.includes(slug)) {
      console.error(`  ERROR: Org page "${slug}" collides with reserved system page. Rename the org.`);
      hasErrors = true;
      return;
    }
    if (slugMap[slug]) {
      console.error(`  ERROR: Org page "${slug}" collides with call "${slugMap[slug]}". Rename the call title (e.g. add year).`);
      hasErrors = true;
      return;
    }

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  ${HEAD({ title: escapeHtml(title), description: escapeHtml(desc), canonical: `${SITE}/${slug}`, jsonLd: collectionPageLd(`${org} - Open Calls`, desc, `${SITE}/${slug}/`), breadcrumbs: [{ name: 'Organizations', url: `${SITE}/organizations/` }, { name: org, url: `${SITE}/${slug}/` }], cssVersion, robots: robotsDirective })}
</head>
<body>

  ${buildHeader()}

  <main>
    ${buildHero(buildBreadcrumbs('Organizations', '/organizations'), escapeHtml(org), listSubtitle(desc, stats))}
    <section class="calls-list" id="callsList">
${buildStaticCallList(orgCalls)}
    </section>

    ${FOOTER}
  </main>

  ${CARDS_SCRIPT(cssVersion)}

</body>
</html>`;

    slugMap[slug] = `org: ${org}`;
    createdOrgSlugs.push(slug);
    writeGenerated(`${slug}/index.html`, html);
    console.log(`  Org page: ${slug} (${stats.total} calls, ${stats.open} open)`);
  });

if (hasErrors) { console.error('\nFix errors above before generating.'); process.exit(1); }

// === Juror pages (/jury/<slug>/) ===
// The organiser page, reused: hero (name, where they judged and under what title), the site's cards and pagination. Differences, each decided for
// jurors: every call the person judged on one list, open first (writePagedListing allCalls); the role stays on each
// call's own page; the breadcrumb "All open calls / Jury", as organiser pages lead back to /organizations/;
// a footnote on where the list comes from (Y2's words, without "linked in each row", which a juror page is not) that
// links the Legal page's section on people; noindex and out of the sitemap, like organisers.
// The subtitle (and meta description): where the person judged and under what title, from their linked entries only.
// An entry's role: what follows the name as published, without the separator ("Name (Role)" loses the brackets).
function juryRole(entry, span) {
  const after = entry.slice(span.end);
  if (/^\s*\(/.test(after) && /\)\s*$/.test(after)) return after.trim().slice(1, -1).trim();
  return after.replace(/^\s*[,;:|–—-]\s*/, '').trim();
}
// The person's linked entries, newest call first (Continuous counts as newest): organiser, role, the deadline's year.
function juryEntries(p) {
  const key = c => c.deadline === 'Continuous' ? '9999' : String(c.deadline || '');
  return juryCalls.get(p.id).map(c => {
    const t = c.jury[c.juryPeople.indexOf(p.id)];
    return { call: c, org: c.org, entry: t, role: juryRole(t, juryNameSpan(t, p.names)), year: /^\d{4}/.test(String(c.deadline)) ? c.deadline.slice(0, 4) : '' };
  }).sort((a, b) => key(b.call).localeCompare(key(a.call)));
}
// A one-call entry's role prints as a title only when it holds a job word (Lara 2026-11-26 21:11): "UK", "Newsweek
// Japan", "National Geographic" are a place or an organisation, not a title. Whole words, any case, plural allowed.
// Lara added painter … mentor at 21:13.
const JURY_JOB_WORDS = ['director', 'curator', 'editor', 'founder', 'photographer', 'artist', 'president', 'head', 'manager',
  'professor', 'chair', 'owner', 'publisher', 'producer', 'writer', 'critic', 'member', 'co-founder', 'lecturer', 'coordinator',
  'officer', 'judge', 'ceo', 'partner', 'consultant', 'designer', 'educator', 'researcher', 'historian', 'journalist',
  'teacher', 'associate', 'fellow', 'winner', 'ambassador', 'photojournalist', 'author', 'specialist', 'advisor', 'adviser',
  'collector', 'gallerist', 'filmmaker', 'dean', 'painter', 'sculptor', 'printmaker', 'illustrator', 'architect', 'instructor',
  'chairman', 'chairwoman', 'chairperson', 'storyteller', 'mentor'];   // 'juror' is not a title (Lara 21:13)
const JURY_JOB_RE = new RegExp(`\\b(?:${JURY_JOB_WORDS.join('|')})s?\\b`, 'i');
// andList: with the helpers above listSubtitle.
// Generated (owner's brief AC), one sentence in the form TONE.md 'Jury' gives and the written summaries use: "Juror for A,
// B and C, listed as T (2026) and as U (2025)." — distinct organisers as the site prints them, newest first, more than 4 →
// the newest 3 and "two other organizers"; each distinct title as published with the year of its newest call, newest
// first, more than 3 → the newest 3 and "under one other title"; counts one to nine in words (TONE.md 'Numbers'); no
// title, no "listed as"; on one call, a role with no job word (JURY_JOB_RE) is no title. "Listed as", never "is": a title
// is what that call printed, not a current job.
function jurySentence(p) {
  const es = juryEntries(p);
  const orgs = [...new Set(es.map(e => e.org))];
  const who = `Juror for ${andList(orgs.length > 4 ? [...orgs.slice(0, 3), countNoun(orgs.length - 3, 'other organizer', 'other organizers')] : orgs)}`;
  const titles = [];
  es.forEach(e => { if (e.role && (es.length > 1 || JURY_JOB_RE.test(e.role)) && !titles.some(t => t.role === e.role)) titles.push(e); });
  if (!titles.length) return endSentence(who);
  const items = titles.slice(0, 3).map(t => `as ${t.role}${t.year ? ` (${t.year})` : ''}`);
  // More than three: "listed as A (2026), as B (2025) and as C (2024), and under two other titles" (round 2: "as …, as …
  // and under …" was not a parallel series).
  const more = titles.length > 3 ? `, and under ${countNoun(titles.length - 3, 'other title', 'other titles')}` : '';
  return endSentence(`${who}, listed ${andList(items)}${more}`);
}
// A written summary holds while it was written for exactly the person's linked calls; otherwise it is STALE: the page
// prints the generated sentence and the build says so (the update and verify jobs rewrite it, SPEC §6). A person on 2+
// calls with no summary is STALE too: the job writes one.
const juryStale = [];
function juryDescription(p) {
  const calls = juryCalls.get(p.id);
  const fresh = typeof p.summary === 'string' && Array.isArray(p.summaryCalls) && p.summaryCalls.length === calls.length && calls.every(c => p.summaryCalls.includes(c.slug));
  if (!fresh && (p.summary !== undefined || calls.length > 1)) juryStale.push(p.id);
  return fresh ? p.summary : jurySentence(p);
}

const jurySlugsWritten = new Set();
const juryNamesakes = new Map();
juryData.people.forEach(p => { const k = personSlug(p.name); if (!juryNamesakes.has(k)) juryNamesakes.set(k, []); juryNamesakes.get(k).push(p); });
juryData.people.forEach(p => {
  const calls = juryCalls.get(p.id);
  const label = juryLabel(p);
  const url = `${SITE}/jury/${p.slug}/`;
  const desc = juryDescription(p);
  const others = juryNamesakes.get(personSlug(p.name)).filter(q => q !== p);
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  ${HEAD({ title: escapeHtml(`${label} - Jury`), description: escapeHtml(desc), canonical: url, jsonLd: collectionPageLd(`${label} - Jury`, desc, url), breadcrumbs: [{ name: 'Jury', url: `${SITE}/jury/` }, { name: label, url }], cssVersion, robots: 'noindex, follow' })}
</head>
<body>

  ${buildHeader()}

  <main>
    ${buildHero(buildBreadcrumbs('Jury', '/jury'), escapeHtml(nameCase(p.name)), escapeHtml(desc))}
    <section class="calls-list" id="callsList">
${others.map(q => `      <p class="browse-more list-switch">Another person with this name: <a href="/jury/${q.slug}/">${escapeHtml(juryLabel(q))}</a></p>\n`).join('')}${buildStaticCallList(calls, { allCalls: true, noHeroCounts: true })}
    </section>

    ${FOOTER}
  </main>

  ${CARDS_SCRIPT(cssVersion)}

</body>
</html>`;
  writeGenerated(`jury/${p.slug}/index.html`, html);
  jurySlugsWritten.add(p.slug);
  // A renamed person's old address: a redirect to the new one (switch), never another person's page (G4).
  if (JURY.formerSlugRedirects) (p.formerSlugs || []).forEach(f => {
    writeFileTracked(`jury/${f}/index.html`, redirectStubHtml(`/jury/${p.slug}/`, 'This page has moved to'));
    jurySlugsWritten.add(f);
  });
});
// The /jury/ index: every person, in the form of /organizations/ (hero, the index rows with their dotted leader, A, B, C
// headings), noindex and out of the sitemap like it. A row counts the calls on the person's page (allCalls).
const juryIndexEntries = juryData.people.map(p => ({ href: `/jury/${p.slug}/`, label: juryLabel(p), ...listStats(juryCalls.get(p.id)) }));
{
  const desc = 'People named on the juries of open calls for photographers and visual artists.';
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  ${HEAD({ title: 'Jury', description: escapeHtml(desc), canonical: `${SITE}/jury`, jsonLd: collectionPageLd('Jury', desc, `${SITE}/jury/`), breadcrumbs: [{ name: 'Jury', url: `${SITE}/jury/` }], cssVersion, robots: 'noindex, follow' })}
</head>
<body>

  ${buildHeader()}

  <main>
    ${buildHero('', 'Jury', escapeHtml(desc))}

    <section class="index-list" id="indexList">
${buildIndexItems(juryIndexEntries, { allCalls: true, sort: 'label', letters: true })}    </section>

    ${FOOTER}
  </main>

  ${CARDS_SCRIPT(cssVersion)}

</body>
</html>`;
  writeGenerated('jury/index.html', html);
}
console.log(`  Jury: ${juryData.people.length} juror pages, /jury/ index (everyone, A–Z)`);
juryStale.forEach(id => console.log(`JURY SUMMARY STALE: ${id}`));

// === Announced artists (owner, 2026-11-28: "promoting artists to orgs") ===
// Every name an organiser announced (call.announced) has a page, /artists/<artistSlug>/, in the juror pages' form: the
// name, a generated sentence (artistSentence: "Named in the results of an open call for …"), then the calls as the site's cards —
// newest results first under their results month, each card's date its results date and its text the labels that call
// gave the artist (linked to the organiser's list). One page per address: the spellings that fold to one address are one
// page, titled with the spelling most calls print (a tie: the newest call's). noindex, as juror pages.
const artistMap = new Map();
data.calls.forEach(c => (c.announced || []).forEach(g => g.names.forEach(n => {
  const s = artistSlug(n);
  if (!artistMap.has(s)) artistMap.set(s, { slug: s, spellings: new Map(), calls: new Map() });
  const a = artistMap.get(s);
  const sp = a.spellings.get(n) || [0, '']; sp[0]++; if ((c.deadline || '') > sp[1]) sp[1] = c.deadline || ''; a.spellings.set(n, sp);
  if (!a.calls.has(c.slug)) a.calls.set(c.slug, { call: c, groups: [] });
  a.calls.get(c.slug).groups.push(g);
})));
const artistName = a => [...a.spellings].sort((x, y) => (y[1][0] - x[1][0]) || y[1][1].localeCompare(x[1][1]))[0][0];
// The sentence under the name (owner 2026-12-02: "we cannot have description Announced by X.... announced what"): who the
// person is on the site and why the page exists, from the data only — named in the results of an open call. It names no
// call title and no organizer (owner 2026-12-02 16:49: "dont copy the titles of the calls.. what is someone won 5 calls
// you'll put all 5 in description and list them below?"): each card below carries the title, the organizer and the
// labels. No count either: the cards are the calls. One sentence that does not grow with the calls:
//   one call:   Named in the results of an open call for photographers and visual artists.
//   2+ calls:   Named in the results of open calls for photographers and visual artists.
// "for photographers and visual artists" is the site's own scope, as the /artists/ index says it.
const artistSentence = a => a.calls.size === 1
  ? 'Named in the results of an open call for photographers and visual artists.'
  : 'Named in the results of open calls for photographers and visual artists.';
const artistFiles = new Map();
{
  // The juror page's own template (owner 2026-11-28: "make this like jury page"): breadcrumb, name, sentence, then the
  // calls as on every list — open first, then "Closed" — with their usual cards.
  for (const a of artistMap.values()) {
    const name = artistName(a), desc = artistSentence(a), url = `${SITE}/artists/${a.slug}/`;
    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  ${HEAD({ title: escapeHtml(`${name} - Artists`), description: escapeHtml(desc), canonical: url, jsonLd: collectionPageLd(`${name} - Artists`, desc, url), breadcrumbs: [{ name: 'Artists', url: `${SITE}/artists/` }, { name, url }], cssVersion, robots: 'noindex, follow' })}
</head>
<body>

  ${buildHeader()}

  <main>
    ${buildHero(buildBreadcrumbs('Artists', '/artists'), escapeHtml(name), escapeHtml(desc))}
    <section class="calls-list" id="callsList">
${buildStaticCallList([...a.calls.values()].map(e => e.call), { allCalls: true, noHeroCounts: true, notes: new Map([...a.calls.values()].map(e => [e.call.slug, [...new Set(e.groups.map(g => g.label).filter(Boolean))].join(' · ')])) })}
    </section>

    ${FOOTER}
  </main>

  ${CARDS_SCRIPT(cssVersion)}

</body>
</html>`;
    writeGenerated(`artists/${a.slug}/index.html`, html);
    artistFiles.set(a.slug, (pagedListings.get(`/artists/${a.slug}/`) || {}).files || []);
  }
  // /artists/: everyone, A–Z, as /jury/ (noindex, reached from each artist page's breadcrumb).
  const entries = [...artistMap.values()].map(a => ({ href: `/artists/${a.slug}/`, label: artistName(a), ...listStats([...a.calls.values()].map(e => e.call)) }));
  const desc = 'People named in the results of open calls for photographers and visual artists.';
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  ${HEAD({ title: 'Artists', description: escapeHtml(desc), canonical: `${SITE}/artists`, jsonLd: collectionPageLd('Artists', desc, `${SITE}/artists/`), breadcrumbs: [{ name: 'Artists', url: `${SITE}/artists/` }], cssVersion, robots: 'noindex, follow' })}
</head>
<body>

  ${buildHeader()}

  <main>
    ${buildHero('', 'Artists', escapeHtml(desc))}

    <section class="index-list" id="indexList">
${entries.length ? buildIndexItems(entries, { allCalls: true, sort: 'label', letters: true }) : ''}    </section>

    ${FOOTER}
  </main>

  ${CARDS_SCRIPT(cssVersion)}

</body>
</html>`;
  writeGenerated('artists/index.html', html);
  console.log(`  Artists: ${artistMap.size} artist pages from ${data.calls.filter(c => c.announced).length} calls, /artists/ index`);
}

// === Deadline month pages ===
const MONTH_NAMES = ['january','february','march','april','may','june','july','august','september','october','november','december'];
const MONTH_LABELS = ['January','February','March','April','May','June','July','August','September','October','November','December'];

// Group all non-Continuous calls by month
const monthGroups = {};
data.calls.filter(c => c.deadline !== 'Continuous').forEach(c => {
  const d = new Date(c.deadline + 'T00:00:00');
  const key = `${MONTH_NAMES[d.getMonth()]}-${d.getFullYear()}`;
  if (!monthGroups[key]) monthGroups[key] = { month: d.getMonth(), year: d.getFullYear(), calls: [] };
  monthGroups[key].calls.push(c);
});

// Sort months chronologically
const sortedMonths = Object.keys(monthGroups).sort((a, b) => {
  const ga = monthGroups[a], gb = monthGroups[b];
  return (ga.year - gb.year) || (ga.month - gb.month);
});

// What a month holds, counted at each build from the calls its pages list (owner 2026-11-27: the old line, "Deadlines in
// November 2026.", was "very generic"): its kinds of call, most common first, in the site's own categories; its
// organizers; the countries of its calls (getCountry, as the country pages count them). "with deadlines in" is true of
// past, current and future months alike. The Month gate below reads it back from the pages.
// 2026-12-02: the kinds and sources are callKinds() and callSources() (with the helpers above listSubtitle), shared with
// the country, state, organizer and rolling pages; counts one to nine in words; "Online" is no country (it was counted as
// one); one country names no "across one country".
function monthSentence(calls, label, what = 'deadlines') {
  return `${capFirst(callKinds(calls))} with ${what} in ${label}, ${callSources(calls)}.`;
}

sortedMonths.forEach(key => {
  const g = monthGroups[key];
  const label = `${MONTH_LABELS[g.month]} ${g.year}`;
  const sentence = monthSentence(g.calls, label);
  const stats = listStats(g.calls);
  const count = stats.total;
  const openCount = stats.open;
  // Past-month pages where every call has closed → noindex + drop from sitemap.
  const robotsDirective = openCount > 0 ? 'index, follow' : 'noindex, follow';

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  ${HEAD({ title: `Open Calls — ${label}`, description: escapeHtml(sentence), canonical: `${SITE}/deadlines/${key}`, jsonLd: collectionPageLd(`Open Calls — ${label}`, sentence, `${SITE}/deadlines/${key}/`), breadcrumbs: [{ name: 'Deadlines', url: `${SITE}/deadlines/` }, { name: label, url: `${SITE}/deadlines/${key}/` }], cssVersion, robots: robotsDirective })}
</head>
<body>

  ${buildHeader()}

  <main>
    ${buildHero('<nav class="breadcrumbs"><a href="/">All open calls</a> / <a href="/deadlines/">Deadlines</a></nav>', label, listSubtitle(sentence, stats))}

    <section class="calls-list" id="callsList">
${buildStaticCallList(g.calls, { skipSections: true })}
    </section>

    ${FOOTER}
  </main>

  ${CARDS_SCRIPT(cssVersion)}

</body>
</html>`;

  writeGenerated(`deadlines/${key}/index.html`, html);
  if (openCount > 0) sitemapEntries.push(`${SITE}/deadlines/${key}`);
  console.log(`  Deadline page: ${label} (${count} calls, ${openCount} open)`);
});

// === Results month pages (owner, 2026-11-28: results dates linked as deadlines are; "same design like /results/") ===
// /results/<month>-<year>/: every call whose results date falls in that month (shared.js resultsWhen; resultsMonthSlug
// is the link every card and call page uses), drawn exactly as /results/ is: a one-line title, no subtitle, the cards
// in results order (the last day the words allow) under "Results Today", "Results Tomorrow" and the month, each card's
// date its results date — relative up to 30 days or absolute, the green stroke while still to come (cardDate
// 'results'). Calls accepting submissions are on it too (their results date links here); results out or the date passed
// read "Results announced", without the stroke (owner, 2026-11-30). Indexed while any call on it is open or still waiting; the meta
// description is the month's counted sentence. The Month gate proves the lists, the cards and every results link.
const resultsMonthGroups = {};
data.calls.forEach(c => {
  const key = resultsMonthSlug(c);
  if (!key) return;
  const w = resultsWhen(c);
  if (!resultsMonthGroups[key]) resultsMonthGroups[key] = { month: +w.month.slice(5, 7) - 1, year: +w.month.slice(0, 4), calls: [] };
  resultsMonthGroups[key].calls.push(c);
});
const sortedResultsMonths = Object.keys(resultsMonthGroups).sort((a, b) => {
  const ga = resultsMonthGroups[a], gb = resultsMonthGroups[b];
  return (ga.year - gb.year) || (ga.month - gb.month);
});
// Results order under each heading once: today's named days, tomorrow's, then the months in turn, each by the last day the
// words allow (2026-11-29: "end of November" calls, whose last day is tomorrow, sorted in among tomorrow's named days, and
// "Results Tomorrow" and "November 2026" alternated six times on a page). resultsSection is defined below; this runs later.
const resultsRank = c => { const s = resultsSection(c); return s === 'Results today' ? 0 : s === 'Results tomorrow' ? 1 : 2; };
const resultsOrder = (a, b) => (resultsRank(a) - resultsRank(b)) || (resultsRank(a) === 2 ? resultsWhen(a).month.localeCompare(resultsWhen(b).month) : 0)
  || resultsWhen(a).last.localeCompare(resultsWhen(b).last) || b.deadline.localeCompare(a.deadline) || a.title.localeCompare(b.title);
const resultsMonthLive = g => g.calls.some(c => isOpen(c) || resultsListed(c));
// The headings of a results list (/results/ and its months): Results Today, Results Tomorrow, then the month.
const resultsSectionNow = new Date();
const resultsSection = c => {
  const r = resultsText(c, resultsSectionNow);
  if (r && r.text === 'Results today') return 'Results today';
  if (r && r.text === 'Results tomorrow') return 'Results tomorrow';
  const m = resultsWhen(c).month;
  return MONTHS_CAP[+m.slice(5, 7) - 1] + ' ' + m.slice(0, 4);
};
const resultsMonthFiles = {};
sortedResultsMonths.forEach(key => {
  const g = resultsMonthGroups[key];
  const label = `${MONTH_LABELS[g.month]} ${g.year}`;
  const robots = resultsMonthLive(g) ? 'index, follow' : 'noindex, follow';
  // The deadline month page's head (owner, 2026-11-28: breadcrumbs "as /deadlines/november-2026/", and its description
  // "most suitable for that page … consistent"): the month as the title, the month's counted sentence with "results" and
  // the count line under it; the cards and their headings as on /results/.
  const sentence = monthSentence(g.calls, label, 'results'), stats = listStats(g.calls);
  const html = plainListHtml({ title: `Open Call Results — ${label}`, h1: label, desc: sentence, canonicalPath: `/results/${key}/`, robots, crumbs: [{ name: 'Results', url: '/results/' }], subtitle: listSubtitle(sentence, stats) });
  const root = `/results/${key}/`;
  resultsMonthFiles[key] = writeListPages(html, root, [...g.calls].sort(resultsOrder), (chunk, k, count) =>
    renderSectionedCards(chunk, resultsSection, 'results') + paginationNav(root, k, count),
    { labelFor: k => k > 1 ? `Page ${k}` : '' });
  // The Count gate reads its count line against every card of all its pages (in results order, not accepting-first).
  pagedListings.set(root, { total: stats.total, open: stats.open, files: resultsMonthFiles[key], allCalls: true, anyOrder: true });
  if (robots === 'index, follow') sitemapEntries.push(`${SITE}/results/${key}`);
});
console.log(`  Results month pages: ${sortedResultsMonths.length} (${sortedResultsMonths.filter(k => resultsMonthLive(resultsMonthGroups[k])).length} indexed)`);

// === Continuous (rolling) deadline page ===
// The "Continuous" deadline on a detail page links here (owner, 2026-11-23).
const continuousCalls = data.calls.filter(c => c.deadline === 'Continuous');
if (continuousCalls.length) {
  const stats = listStats(continuousCalls);
  // Counted as a month page is (monthSentence): the calls' kinds and sources, true while the list holds them; no count in
  // the meta description (it said "54 open calls", the owner's "N open", and was stale between builds).
  const desc = `${capFirst(callKinds(continuousCalls))} with no fixed deadline, ${callSources(continuousCalls)}.`;
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  ${HEAD({ title: 'Open Calls with Rolling Deadlines', description: escapeHtml(desc), canonical: `${SITE}/deadlines/continuous`, jsonLd: collectionPageLd('Open Calls With Rolling Deadlines', desc, `${SITE}/deadlines/continuous/`), breadcrumbs: [{ name: 'Deadlines', url: `${SITE}/deadlines/` }, { name: 'Continuous', url: `${SITE}/deadlines/continuous/` }], cssVersion, robots: stats.open > 0 ? 'index, follow' : 'noindex, follow' })}
</head>
<body>

  ${buildHeader()}

  <main>
    ${buildHero('<nav class="breadcrumbs"><a href="/">All open calls</a> / <a href="/deadlines/">Deadlines</a></nav>', 'Continuous', listSubtitle(desc, stats))}

    <section class="calls-list" id="callsList">
${buildStaticCallList(continuousCalls)}
    </section>

    ${FOOTER}
  </main>

  ${CARDS_SCRIPT(cssVersion)}

</body>
</html>`;
  writeGenerated('deadlines/continuous/index.html', html);
  if (stats.open > 0) sitemapEntries.push(`${SITE}/deadlines/continuous`);
  console.log(`  Deadline page: Continuous (${stats.total} calls, ${stats.open} open)`);
}

// === Deadlines index page ===
const currentMonth = new Date().getMonth();
const currentYear = new Date().getFullYear();

const currentMonths = sortedMonths.filter(k => monthGroups[k].month === currentMonth && monthGroups[k].year === currentYear);
const futureMonths = sortedMonths.filter(k => {
  const g = monthGroups[k];
  return (g.year > currentYear) || (g.year === currentYear && g.month > currentMonth);
});
const pastMonths = sortedMonths.filter(k => {
  const g = monthGroups[k];
  return (g.year < currentYear) || (g.year === currentYear && g.month < currentMonth);
}).reverse();

// INDEX RULE: the count is what the month page lists first (listedCount). Months
// are already grouped by Upcoming / Past below, so no extra archive section here.
function deadlineItem(key) {
  const g = monthGroups[key];
  return indexItem(`/deadlines/${key}/`, `${MONTH_LABELS[g.month]} ${g.year}`, listedCount(listStats(g.calls))).trimEnd();
}

const deadlinesIndexItems = [
  ...(continuousCalls.length ? [indexItem('/deadlines/continuous/', 'Continuous', listedCount(listStats(continuousCalls))).trimEnd()] : []),
  ...currentMonths.map(k => deadlineItem(k)),
  ...(futureMonths.length ? [`      <h3 class="section-header">Upcoming</h3>`] : []),
  ...futureMonths.map(k => deadlineItem(k)),
  ...(pastMonths.length ? [`      <h3 class="section-header">Past</h3>`] : []),
  ...pastMonths.map(k => deadlineItem(k))
].join('\n');

const DEADLINES_INDEX_DESC = 'Open calls by deadline month, upcoming and past, and open calls with no fixed deadline.';
const deadlinesIndexHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  ${HEAD({ title: `Open Calls by Deadline ${YEAR}`, description: DEADLINES_INDEX_DESC, canonical: `${SITE}/deadlines`, jsonLd: collectionPageLd(`Open Calls by Deadline ${YEAR}`, DEADLINES_INDEX_DESC, `${SITE}/deadlines/`), cssVersion })}
</head>
<body>

  ${buildHeader()}

  <main>
    ${buildHero('', 'Deadlines', DEADLINES_INDEX_DESC)}

    <section class="index-list" id="indexList">
${deadlinesIndexItems}
    </section>

    <p class="browse-more"><a href="/browse/">Browse by category, location, organization</a></p>

    ${FOOTER}
  </main>

  ${CARDS_SCRIPT(cssVersion)}

</body>
</html>`;

writeGenerated('deadlines/index.html', deadlinesIndexHtml);
sitemapEntries.push(`${SITE}/deadlines`);
console.log(`  Deadlines index page (${sortedMonths.length} months)`);


// === Submit page ===
// The search bar sits under the menu as on every other page (owner, 2026-11-25; it stood in the hero from 2026-11-23).
const SUBMIT_HEADER = buildHeader();
const submitHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  ${HEAD({ title: 'Submit an Open Call', description: 'Know an open call I should list? Submit it here. I review every suggestion.', canonical: `${SITE}/submit`, cssVersion })}
</head>
<body>

  ${SUBMIT_HEADER}

  <main>
    <section class="hero">
      <h1>Submit an open call for photographers and visual artists</h1>
    </section>

    <section class="submit-form">
      <form id="submitForm">
        <h3 class="section-header">Where to apply</h3>
        <input class="search-bar" type="text" name="url" id="url" placeholder="https://" required>

        <label for="category">Category</label>
        <select class="search-bar" name="category" id="category" required>
          <option value="">Choose category</option>
          <option value="photography">Photography</option>
          <option value="exhibition">Exhibition</option>
          <option value="grant">Grant</option>
          <option value="residency">Residency</option>
          <option value="zine">Zine / Book</option>
          <option value="education">Education</option>
        </select>

        <details class="submit-details">
          <summary>Add details (optional)</summary>

          <label for="deadline">Deadline</label>
          <input class="search-bar" type="text" name="deadline" id="deadline" placeholder="e.g. March 15, 2027">

          <label for="fee">Entry fee</label>
          <input class="search-bar" type="text" name="fee" id="fee" placeholder="e.g. Free, $25, €10">

          <label for="additionalFees">Additional fees</label>
          <input class="search-bar" type="text" name="additionalFees" id="additionalFees" placeholder="e.g. $150 hanging fee if selected, $45/year membership">

          <label for="prize">Prize</label>
          <input class="search-bar" type="text" name="prize" id="prize" placeholder="e.g. $5,000, exhibition, publication">

          <label for="location">Location</label>
          <input class="search-bar" type="text" name="location" id="location" placeholder="e.g. Berlin, Germany or Online">

          <label for="eligibility">Eligibility</label>
          <input class="search-bar" type="text" name="eligibility" id="eligibility" placeholder="e.g. International, 18+">

          <label for="org">Organization</label>
          <input class="search-bar" type="text" name="org" id="org" placeholder="Organization name">

          <label for="instagram">Instagram</label>
          <input class="search-bar" type="text" name="instagram" id="instagram" placeholder="@handle">

          <label for="description">Description <span class="char-count" id="charCount">0 / 250</span></label>
          <textarea class="search-bar" name="description" id="description" rows="5" maxlength="250" oninput="document.getElementById('charCount').textContent=this.value.length+' / 250'"></textarea>

        </details>

        <button type="submit" class="call-detail-btn call-detail-apply" id="submitBtn">Submit</button>
      </form>
      <div id="submitThanks" style="display:none">
        <a href="/submit/" class="call-detail-btn call-detail-apply" onclick="location.reload();return false;">Submit another</a>
      </div>
      <div class="submit-rules" id="what-gets-listed">
        <h2 class="section-header">What gets listed</h2>
        <p class="call-detail-description">Before submitting, search the site to check whether the call is already listed. Duplicate submissions aren’t needed.</p>
        <p class="call-detail-description submit-rules-lead">I add a call when:</p>
        <ul class="call-detail-description">
          <li>photographers can apply to it themselves, not only through a nomination or an organization;</li>
          <li>the organizer’s own website has a public page with the deadline, the fee and how to apply;</li>
          <li>the deadline hasn’t passed;</li>
          <li>selected artists get something real: an exhibition, a publication, a residency, a grant or prize money (a certificate or a social media feature alone isn’t enough);</li>
          <li>every fee is stated up front, including fees charged only to selected artists.</li>
        </ul>
        <p class="call-detail-description">If a call you sent isn’t on the site, one of these was missing when I checked. Once the organizer’s page has it, send the call again.</p>
      </div>
      <script>
        // The button stays greyed out and disabled until every required field is filled (owner, 2026-11-28).
        (function() { var f = document.getElementById('submitForm'), b = document.getElementById('submitBtn');
          function ready() { b.disabled = !f.checkValidity(); }
          f.addEventListener('input', ready); f.addEventListener('change', ready); ready(); })();
        document.getElementById('submitForm').addEventListener('submit', function(e) {
          e.preventDefault();
          var btn = document.getElementById('submitBtn');
          btn.textContent = 'Submitting...';
          btn.style.opacity = '0.5';
          fetch('https://formspree.io/f/xkoqaveq', {
            method: 'POST',
            body: new FormData(this),
            headers: { 'Accept': 'application/json' }
          }).then(function(r) {
            if (r.ok) {
              document.getElementById('submitForm').style.display = 'none';
              document.getElementById('submitThanks').style.display = '';
              document.querySelector('.hero h1').innerHTML = 'Thanks for submitting. I’ll check it against <a href="#what-gets-listed">what gets listed</a> and add it if it fits.';
            } else {
              btn.textContent = 'Something went wrong. Try again.';
              btn.style.opacity = '';
            }
          }).catch(function() {
            btn.textContent = 'Something went wrong. Try again.';
            btn.style.opacity = '';
          });
        });
      </script>
    </section>

    ${FOOTER}
  </main>

  ${CARDS_SCRIPT(cssVersion)}

</body>
</html>`;

writeGenerated('submit/index.html', submitHtml);
sitemapEntries.push(`${SITE}/submit`);
console.log('  Submit page');

// === Contact page (owner, 2026-11-27: "a new page, similar format to submit form page, but just for contacts, and it
// should say that if they want to submit a call use submit form") ===
// As quiet as possible (owner: "it should be there if someone really needs to get in touch but as little as possible"):
// linked only from the Legal page's Contact section, not in the footer or the sitemap, noindex.
// No address anywhere on the site: the form posts to its own Formspree form ("Contact", made by the owner 2026-11-27;
// /submit/ has another) from this page's script (no action attribute for bots to find), and Formspree mails it to the
// owner's Hide My Email address. `email` becomes the
// reply address; `_subject` names it a contact message; `_gotcha` is Formspree's trap field — hidden from people, a bot
// that fills it is dropped.
{
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  ${HEAD({ title: 'Contact', description: 'Send a message to Monographica Open Calls. To send an open call, use the submit form.', canonical: `${SITE}/contact`, cssVersion, robots: 'noindex, follow' })}
</head>
<body>

  ${buildHeader()}

  <main>
    <section class="hero">
      <h1>Contact</h1>
      <h2 class="subtitle">To send an open call, use the <a href="/submit/">submit form</a>.</h2>
    </section>

    <section class="submit-form">
      <form id="contactForm">
        <h3 class="section-header">Message</h3>
        <textarea class="search-bar" name="message" id="message" rows="8" required aria-label="Message"></textarea>

        <label for="email">Your email (only if you want a reply)</label>
        <input class="search-bar" type="email" name="email" id="email" autocomplete="email" placeholder="e.g. louis.daguerre@example.com">

        <input type="hidden" name="_subject" value="Contact message">
        <input class="form-trap" type="text" name="_gotcha" tabindex="-1" autocomplete="off" aria-hidden="true">

        <button type="submit" class="call-detail-btn call-detail-apply" id="contactBtn">Send</button>
      </form>
      <div id="contactThanks" style="display:none">
        <a href="/contact/" class="call-detail-btn call-detail-apply" onclick="location.reload();return false;">Send another</a>
      </div>
      <div class="submit-rules" id="before-you-write">
        <h2 class="section-header">Before you write</h2>
        <p class="call-detail-description submit-rules-lead">This reaches me, not the organizers.</p>
        <ul class="call-detail-description">
          <li>For anything about a call, ask its organizer: each call page links to their site.</li>
          <li>To send an open call or correct a listing, send the organizer’s page through the <a href="/submit/">submit form</a>.</li>
        </ul>
      </div>
      <script>
        // The button stays greyed out and disabled until every required field is filled (owner, 2026-11-28).
        (function() { var f = document.getElementById('contactForm'), b = document.getElementById('contactBtn');
          function ready() { b.disabled = !f.checkValidity(); }
          f.addEventListener('input', ready); f.addEventListener('change', ready); ready(); })();
        document.getElementById('contactForm').addEventListener('submit', function(e) {
          e.preventDefault();
          var btn = document.getElementById('contactBtn');
          btn.textContent = 'Sending...';
          btn.style.opacity = '0.5';
          fetch('https://formspree.io/f/xyewakkl', {
            method: 'POST',
            body: new FormData(this),
            headers: { 'Accept': 'application/json' }
          }).then(function(r) {
            if (r.ok) {
              document.getElementById('contactForm').style.display = 'none';
              document.getElementById('contactThanks').style.display = '';
              document.querySelector('.hero h1').textContent = 'Thanks for your message';
            } else {
              btn.textContent = 'Something went wrong. Try again.';
              btn.style.opacity = '';
            }
          }).catch(function() {
            btn.textContent = 'Something went wrong. Try again.';
            btn.style.opacity = '';
          });
        });
      </script>
    </section>

    ${FOOTER}
  </main>

  ${CARDS_SCRIPT(cssVersion)}

</body>
</html>`;
  writeGenerated('contact/index.html', html);
  console.log('  Contact page');
}

// === About / editorial process page ===
const aboutJsonLd = JSON.stringify({
  "@context": "https://schema.org",
  "@type": "AboutPage",
  "name": "About Monographica Open Calls",
  "description": "Editorial process and verification notes for Monographica Open Calls.",
  "url": `${SITE}/about/`,
  "publisher": {
    "@type": "Organization",
    "name": "Monographica",
    "url": "https://monographica.com"
  }
}, null, 2);

const aboutHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  ${HEAD({ title: 'About Open Calls', description: 'How Monographica curates, verifies and updates open calls for photographers and visual artists.', canonical: `${SITE}/about`, jsonLd: aboutJsonLd, breadcrumbs: [{ name: 'About', url: `${SITE}/about/` }], cssVersion })}
</head>
<body>

  ${buildHeader()}

  <main>
    <section class="hero">
      <h1>Monographica Open Calls is an editorial directory of opportunities for photographers and visual artists.</h1>
    </section>

    <p class="call-detail-description about-intro">It brings together exhibitions, grants, residencies, awards, publications, portfolio reviews and educational programs, with an emphasis on opportunities with clear deadlines or rolling application windows.</p>
    <p class="call-detail-description about-intro">The directory is curated and maintained by <a href="https://hh.sh" target="_blank" rel="noopener">HH</a>, a photographer and visual artist.</p>

    <section class="index-list about-list about-columns">
      <div class="about-block">
      <h2 class="section-header">How calls are selected</h2>
      <p class="call-detail-description">Calls are gathered from official organization pages, organizer announcements, newsletters, public listings and reader submissions. Priority is given to listings that provide enough practical information for artists to assess an opportunity: deadline, fee, prize or outcome, location, eligibility, submission requirements, organizer and application link.</p>
      </div>
      <div class="about-block">
      <h2 class="section-header">Verification</h2>
      <p class="call-detail-description">Before publication, details are checked against the official call page where possible. Where shown, the "Verified by Monographica" date indicates when the listing was last checked against its official source. Because organizers can change deadlines, fees, juries or eligibility after publication, each listing links to the official source.</p>
      </div>
      <div class="about-block">
      <h2 class="section-header">Updates and archives</h2>
      <p class="call-detail-description">The directory is updated regularly as new calls are found and existing calls are checked. Current opportunities take priority across the homepage and browse pages. Closed calls may remain accessible for reference, but expired listings are not promoted as current opportunities.</p>
      </div>
      <div class="about-block">
      <h2 class="section-header">Corrections</h2>
      <p class="call-detail-description">If a listing is wrong, outdated, duplicated, or missing important context, send the official source through the <a href="/submit/">submit form</a>. Corrections are handled from the official call information rather than from secondary summaries.</p>
      </div>
    </section>

    ${FOOTER}
  </main>

  ${CARDS_SCRIPT(cssVersion)}

</body>
</html>`;

writeGenerated('about/index.html', aboutHtml);

// === Legal page (/legal/) — owner 2026-11-26 16:02: one page "Legal" for privacy, the people named on the site and
// anything legal later. About's form (Y4): h1, a subtitle, two columns of short blocks, paragraphs with no gap between
// them. Text: Y3-privacy/TEXT.md adapted to today's site (Cloudflare Web Analytics, cookie-free, since Google Analytics
// was removed 2026-11-26 18:45), Y2's "People named on this site". A slot the facts cannot fill stays visible as
// [[OWNER: …]] so it is never published by accident; the build lists the slots it printed.
{
  const P = t => `      <p class="call-detail-description">${t}</p>`;
  // Owner 2026-11-26 20:16: "describing normal things that every website does... keep this short... this could be 3-4x
  // shorter". Four blocks: what the site does, the form, the people named, contact.
  const blocks = [
    ['privacy', 'Privacy', [
      'Monographica runs this site. It sets no cookies and stores nothing in your browser. Cloudflare counts visits without cookies and without identifying anyone. As with any website, Cloudflare and GitHub, which deliver the pages, see your IP address when you visit.']],
    ['submit-form', 'The submit form', [
      'It sends what you type to Formspree, which passes it on to me. It asks for no name or email.']],
    ['people', 'People named on this site', [
      'Jurors are named as organizers name them on their own call pages, with the role as published. A juror also has a page listing the calls they judged. Artists are named as organizers name them in their published results, with the label as published, and each has a page listing the calls they were announced in. Nothing else is published about them. If something is wrong, send the organizer’s page through the <a href="/submit/">submit form</a>.']],
    ['contact', 'Contact', [
      'The <a href="/contact/">contact form</a> sends your message, and your email address if you give one, to Formspree, which passes it on to me.']],
  ];
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  ${HEAD({ title: 'Legal', description: 'Monographica Open Calls sets no cookies and stores nothing in your browser. The submit form asks for no name or email.', canonical: `${SITE}/legal`, breadcrumbs: [{ name: 'Legal', url: `${SITE}/legal/` }], cssVersion })}
</head>
<body>

  ${buildHeader()}

  <main>
    <section class="hero">
      <h1>Legal</h1>
    </section>

    <section class="index-list about-list about-columns">
${blocks.map(([id, head, paras]) => `      <div class="about-block" id="${id}">
      <h2 class="section-header">${head}</h2>
${paras.map(P).join('\n')}
      </div>`).join('\n')}
    </section>

    ${FOOTER}
  </main>

  ${CARDS_SCRIPT(cssVersion)}

</body>
</html>`;
  writeGenerated('legal/index.html', html);
  sitemapEntries.push(`${SITE}/legal`);
  const slots = html.match(/\[\[[^\]]*\]\]/g) || [];
  console.log(`  Legal page: ${blocks.length} blocks${slots.length ? `; ${slots.length} slot(s) for the owner still open: ${slots.join(' ')}` : ''}`);
}
sitemapEntries.push(`${SITE}/about`);
console.log('  About page');

// === /search/ — the results page (owner, 2026-11-27: "make search as it should work on any normal website") ===
// The search box on top with the query in it, the results under it, nothing else. The page is one shell; search-page.js
// fills it from search-index.js with search-core.js, both written or kept by this build, so the jobs never touch search.
// noindex (a results page is not a landing page) and not in the sitemap.
{
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  ${HEAD({ title: 'Search', description: 'Search every open call on Monographica by any word in it.', canonical: `${SITE}/search`, cssVersion, robots: 'noindex, follow' })}
</head>
<body class="page-search">

  ${buildHeader()}

  <main>
    <section class="calls-list search-results" id="searchResults" aria-live="polite"></section>

    ${FOOTER}
  </main>

  ${CARDS_SCRIPT(cssVersion)}
  <script src="/search-page.js?v=${cssVersion}"></script>

</body>
</html>`;
  writeGenerated('search/index.html', html);
  console.log('  Search page');
}

// === Browse directory page (auto-generated hub linking all sections) ===
function midTruncateHtml(str, minLen) {
  minLen = minLen || 25;
  if (!str || str.length <= minLen) return escapeHtml(str);
  const words = str.split(' ');
  if (words.length <= 2) return escapeHtml(str);
  const splitAt = Math.ceil(words.length * 0.6);
  const front = words.slice(0, splitAt).join(' ');
  const back = words.slice(splitAt).join(' ');
  return `<span class="tag-front">${escapeHtml(front)}</span><span class="tag-back">&nbsp;${escapeHtml(back)}</span>`;
}

// /browse/ is the short index: a section with few rows is printed whole, a long
// one prints its first rows and a "See all" line to its own index page, which
// carries the rest. It lists only destinations that have something open right
// now; the count is the open count — what the page you land on lists first.
//   limit:     print only this many rows
//   keepOrder: the items come in their natural order (dates, image counts)
//   see:       [[href, text], …] — the lines under the rows
//   rowsHtml:  printed instead of rows (the organizations' letters)
function buildBrowseSection(heading, items, headingLink, opts = {}) {
  const live = items.filter(i => i.open > 0);
  if (!live.length) return '';
  const sorted = opts.keepOrder ? live : [...live].sort((a, b) => b.open - a.open || a.label.localeCompare(b.label));
  const rows = opts.rowsHtml || sorted.slice(0, opts.limit || sorted.length)
    .map(item => indexItem(item.href, midTruncateHtml(item.label), listedCount(item))).join('');
  const see = (opts.see || []).map(([href, text]) => `        <a href="${href}">${text}</a>\n`).join('');
  return `      <div class="browse-group" id="${slugify(heading)}">
      <h3 class="section-header"><a href="${headingLink}">${escapeHtml(heading)}</a></h3>
      <div class="browse-rows">
${rows}      </div>
${see ? `      <p class="browse-see">\n${see}      </p>\n` : ''}      </div>
`;
}

// A letter per initial that has an organization, each to that letter's heading
// on /organizations/ (the id is written there by buildIndexItems, letters).
function browseLetters(items, base = '/organizations/') {
  const letters = [...new Set(items.filter(i => i.open > 0).map(i => indexLetter(i.label)))]
    .sort((a, b) => (b === '0-9') - (a === '0-9') || a.localeCompare(b));   // "0–9" first, as the headings on the page
  return `        <p class="browse-letters">${letters.map(l =>
    `<a href="${base}#${l.toLowerCase()}">${letterText(l)}</a>`).join('')}</p>\n`;
}

const browseCategoryLabels = {
  'photography': 'Photography', 'exhibition': 'Exhibitions', 'grant': 'Grants',
  'residency': 'Residencies', 'zine': 'Zines & Books', 'education': 'Education'
};
const browseCategories = Object.entries(categories).map(([cat]) => {
  const catSlug = categorySlug[cat] || cat;
  return { label: browseCategoryLabels[cat] || cat, href: `/${catSlug}/`, ...listStats(data.calls.filter(c => c.category === cat)) };
});

const browseFees = [
  { label: 'Free', href: '/fees/free/', ...listStats(data.calls.filter(feeFilters['free'])) },
  { label: 'Free entry, additional fees', href: '/fees/free-entry/', ...listStats(data.calls.filter(feeFilters['free-entry'])) },
  { label: 'Entry fee', href: '/fees/entry-fee/', ...listStats(data.calls.filter(feeFilters['entry-fee'])) }
];
const browsePrizes = prizeOrder.filter(t => prizeCatTags[t]).map(tag => ({
  label: prizeGroups[tag].short, href: `/prize/${tag}/`, total: prizeCatTags[tag] || 0, open: openPrizeCatTags[tag] || 0
}));

const browseRequirements = requirementOrder.filter(t => requirementTags[t]).map(tag => ({
  label: requirementGroups[tag].short, href: `/requirements/${tag}/`, total: requirementTags[tag] || 0, open: openRequirementTags[tag] || 0
}));

const browseCountries = Object.entries(countryCounts).map(([country, total]) => {
  const countrySlug = countrySlugs[country] || slugify(country);
  const label = countryNames[country] ? countryNames[country].replace(/^the /, '') : country;
  return { label, href: `/${countrySlug}/`, total, open: openCountryCounts[country] || 0 };
});

// By date: the next five months that have an open call, then the calls without a date.
const browseDeadlines = [
  ...sortedMonths.map(k => ({ label: `${MONTH_LABELS[monthGroups[k].month]} ${monthGroups[k].year}`, href: `/deadlines/${k}/`, ...listStats(monthGroups[k].calls) }))
    .filter(m => m.open > 0).slice(0, 5),
  { label: 'Continuous', href: '/deadlines/continuous/', ...listStats(continuousCalls) }
];

const browseEligibility = [];
eligibilityOrder.forEach(group => {
  group.tags.filter(t => eligibilityTags[t]).forEach(tag => {
    browseEligibility.push({ label: eligibilityGroups[tag].short, href: `/eligibility/${tag}/`, total: eligibilityTags[tag], open: openEligibilityTags[tag] || 0 });
  });
});

const browseOrgs = Object.entries(orgCounts)
  .filter(([org]) => createdOrgSlugs.includes(slugify(org)))
  .map(([org, total]) => ({ label: org, href: `/${slugify(org)}/`, total, open: openOrgCounts[org] || 0 }));

// Its sections, in the page's order (owner 2026-12-02 brief: no "Find … worldwide").
const BROWSE_DESC = 'Open calls for photographers and visual artists, grouped by deadline, fee, category, location, eligibility, prize, requirements, AI policy and organization.';
const browseHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  ${HEAD({ title: `Browse All Open Calls ${YEAR}`, description: BROWSE_DESC, canonical: `${SITE}/browse`, jsonLd: collectionPageLd(`Browse All Open Calls ${YEAR}`, BROWSE_DESC, `${SITE}/browse/`), cssVersion })}
</head>
<body>

  ${buildHeader()}

  <main>
    ${buildHero('', 'Browse a growing collection of open calls for artists and photographers.', '')}   ${/* the owner's sentence as the title, no line under it, as Home and Just Added (2026-11-28) */ ''}

    <section class="index-list browse-list">
${buildBrowseSection('Deadlines', browseDeadlines, '/deadlines/', { keepOrder: true, see: [['/deadlines/', 'See all deadlines']] })}
${buildBrowseSection('Fees', browseFees, '/fees/', { keepOrder: true })}
${buildBrowseSection('Categories', browseCategories, '/categories/')}
${buildBrowseSection('Locations', browseCountries, '/locations/', { limit: 6, see: [['/locations/', 'See all locations']] })}
${buildBrowseSection('Eligibility', browseEligibility, '/eligibility/', { limit: 6, see: [['/eligibility/', 'See all eligibility rules']] })}
${buildBrowseSection('Prizes', browsePrizes, '/prize/')}
${buildBrowseSection('Requirements', browseRequirements, '/requirements/', { keepOrder: true })}
${buildBrowseSection('AI policy', aiPolicyPageSlugs.map(tag => ({ label: aiPolicyGroups[tag].short, href: `/ai-policy/${tag}/`, total: aiPolicyTags[tag] || 0, open: openAiPolicyTags[tag] || 0 })), '/ai-policy/')}
${buildBrowseSection('Organizations', browseOrgs, '/organizations/', { rowsHtml: browseLetters(browseOrgs), see: [['/organizations/', 'See all organizations']] })}
    </section>

    ${FOOTER}
  </main>

  ${CARDS_SCRIPT(cssVersion)}

</body>
</html>`;

writeGenerated('browse/index.html', browseHtml);
sitemapEntries.push(`${SITE}/browse`);
console.log(`  Browse directory page`);

// Add index pages to sitemap
sitemapEntries.push(`${SITE}/categories`);


// === Search index ===
// What search needs and nothing more: the fields the suggestion counts, the
// free-text match and the result cards read. ~4.5 MB (~1.5 MB compressed) against data.json's ~45 MB,
// and a .js file because Cloudflare caches scripts but not JSON. Loaded by
// loadSearchIndex() in cards.js the first time someone searches.
// resultsDate: a closed card in search says when results come (shared.js renderCardBody, owner 2026-11-26).
// jury: the Jury line as printed, so a name finds the calls that print it (linked or not).
// requirements, prose: the rest of the call page's text, so /search/ finds and quotes a word wherever the page has it.
const SEARCH_FIELDS = ['title', 'org', 'orgInTitle', 'slug', 'deadline', 'category', 'location', 'fee', 'additionalFees', 'prize', 'eligibility', 'summary', 'description', 'resultsDate', 'jury', 'requirements', 'prose', 'announced'];
// SEARCH_SUGGEST: the phrases the search box completes to while typing, best first (search-core.js suggestions: the calls'
// own words, names and places; owner, 2026-11-28 "live search suggestions like google").
const SearchCore = require('./search-core.js');
const suggestToday = (d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'))(new Date());
const searchRows = data.calls.map(c => {
  const row = {};
  SEARCH_FIELDS.forEach(k => { if (c[k] !== undefined && c[k] !== null) row[k] = c[k]; });
  return row;
});
const searchSuggest = SearchCore.suggestions(searchRows, shared, suggestToday);
const searchIndexJs = 'window.SEARCH_CALLS = ' + JSON.stringify(searchRows) + ';\nwindow.SEARCH_SUGGEST = ' + JSON.stringify(searchSuggest) + ';\n';
fs.writeFileSync('search-index.js', searchIndexJs);
const searchIndexVersion = require('crypto').createHash('sha1').update(searchIndexJs).digest('hex').slice(0, 10);
console.log(`  Search index: ${data.calls.length} calls, ${searchSuggest.length} suggestions, ${searchIndexJs.length} bytes`);

// SEARCH GATE — /search/ runs search-core.js over these same rows, so what passes here is what readers get. Every 40th
// call (all of them take 47 s; measured 2026-11-27: 0 misses in 2,624): it is in the first 10 results for its own title
// and organiser, and a word of its description that few calls use finds it with that word marked in the quoted sentence.
{
  const engine = SearchCore.create(searchRows, shared);
  const df = {};
  engine.docs.forEach(d => new Set(d.n.description.trim().split(' ')).forEach(w => { df[w] = (df[w] || 0) + 1; }));
  const bad = [];
  let checked = 0;
  engine.docs.forEach((d, i) => {
    if (i % 40) return;
    checked++;
    const r = d.row;
    const byTitle = engine.search(r.title + (r.orgInTitle ? '' : ' ' + (r.org || ''))).results.sort((a, b) => b.score - a.score).slice(0, 10);
    if (!byTitle.some(x => x.row === r)) bad.push(`${r.slug}: not in the first 10 results for its own title`);
    const w = d.n.description.trim().split(' ').find(x => x.length > 5 && /^[a-z]+$/.test(x) && df[x] <= 3);
    if (!w) return;
    const out = engine.search(w), hit = out.results.find(x => x.row === r);
    if (!hit) bad.push(`${r.slug}: "${w}" from its description does not find it`);
    else if (!/class="search-hit"/.test(SearchCore.snippet(hit, out.groups))) bad.push(`${r.slug}: "${w}" is not marked in its quoted sentence`);
  });
  // Every 20th suggestion finds a call (the box never suggests an empty page).
  let suggestChecked = 0;
  searchSuggest.forEach((p, i) => { if (i % 20) return; suggestChecked++; if (!engine.search(p).results.length) bad.push(`suggestion "${p}" finds no call`); });
  if (searchSuggest.length < 1000) bad.push(`only ${searchSuggest.length} suggestions`);
  if (bad.length) { console.error(`\n❌ SEARCH GATE: ${bad.length} failure(s) in ${checked} calls:\n  ` + bad.slice(0, 10).join('\n  ')); process.exit(1); }
  console.log(`  Search gate: ${checked} calls found by their title, and by a word of their description, marked where it is quoted; ${suggestChecked} suggestions each find a call`);
}

// Update page lists in cards.js (between markers) — only include actually created pages
// Only build-DERIVED data (which pages actually got generated) is injected.
// All shared LOGIC + static maps live in shared.js, loaded before cards.js.
const pageListsBlock = `// ==AUTO-GENERATED-START== (do not edit manually)
const countryPages = ${JSON.stringify(linkedCountrySlugs)};
const SEARCH_INDEX_VERSION = '${searchIndexVersion}';
// ==AUTO-GENERATED-END==`;
let cardsJs = fs.readFileSync('cards.js', 'utf8');
cardsJs = cardsJs.replace(
  /\/\/ ==AUTO-GENERATED-START==[\s\S]*?\/\/ ==AUTO-GENERATED-END==/,
  // Function replacement (not a string) so `$`-sequences in the injected
  // regex sources (e.g. `( fee)?$'`) aren't interpreted as replace patterns.
  () => pageListsBlock
);
fs.writeFileSync('cards.js', cardsJs);

// === HARD GATE 1: cards.js + shared.js integrity ===
// shared.js is the single source of truth for shared logic; cards.js consumes it
// and only gets build-derived DATA injected into its ==AUTO-GENERATED== block.
// Prove both parse, the markers/derived data are intact, shared logic is defined
// exactly once in shared.js, and is NOT re-declared (drifted) into cards.js.
{
  const written = fs.readFileSync('cards.js', 'utf8');
  const sharedSrc = fs.readFileSync('shared.js', 'utf8');
  const gateErrs = [];
  const countOf = (src, re) => (src.match(re) || []).length;
  if (countOf(written, /==AUTO-GENERATED-START==/g) !== 1) gateErrs.push('AUTO-GENERATED-START marker must appear exactly once in cards.js');
  if (countOf(written, /==AUTO-GENERATED-END==/g) !== 1) gateErrs.push('AUTO-GENERATED-END marker must appear exactly once in cards.js');
  // Shared SSOT functions: exactly once in shared.js, and ZERO copies in the
  // browser consumers (cards.js, call-detail.js) — they must use the shared one.
  const callDetailSrc = fs.readFileSync('call-detail.js', 'utf8');
  // scripts/ is gitignored local tooling — guard so the build works without it.
  const verifyBatchSrc = fs.existsSync('scripts/verify-batch.js') ? fs.readFileSync('scripts/verify-batch.js', 'utf8') : '';
  const updateStateSrc = fs.existsSync('scripts/update-verify-state.js') ? fs.readFileSync('scripts/update-verify-state.js', 'utf8') : '';
  for (const fn of ['function shortenFee(', 'function feeKind(', 'function feeChipText(', 'function feeChip(', 'function submitViaLink(', 'function derivePrizeCategory(', 'function derivePrizeCategories(', 'function isCallOpen(', 'function computeUrgency(', 'function slugify(', 'function splitPrizeParts(', 'function shortenLocation(', 'function deriveRequirementBucket(', 'function aiPolicyBucket(', 'function renderTags(', 'function renderInfoGrid(', 'function getCountry(', 'function scoreSimilarity(', 'function getState(', 'function isFree(', 'function personSlug(', 'function juryNameSpan(']) {
    const inShared = sharedSrc.split(fn).length - 1;
    if (inShared !== 1) gateErrs.push(`${fn} must be defined exactly once in shared.js (found ${inShared})`);
    for (const [consumer, csrc] of [['cards.js', written], ['call-detail.js', callDetailSrc], ['scripts/verify-batch.js', verifyBatchSrc], ['scripts/update-verify-state.js', updateStateSrc]]) {
      if (csrc.split(fn).length - 1 !== 0) gateErrs.push(`${fn} is re-declared in ${consumer} — it must live ONLY in shared.js`);
    }
  }
  // Shared data maps: defined once in shared.js, not re-declared in cards.js.
  for (const decl of ['const eligibilityLabel', 'const categoryLabel', 'const prizeCategoryLabel', 'const categorySlug', 'const shortCountry', 'const countrySlugs', 'const usStateNames', 'const stateNameToAbbr']) {
    if (sharedSrc.split(decl).length - 1 !== 1) gateErrs.push(`${decl} must be defined exactly once in shared.js`);
    if (written.split(decl).length - 1 !== 0) gateErrs.push(`${decl} is re-declared in cards.js — it must live ONLY in shared.js`);
  }
  // Hand-written core cards.js functions must not be duplicated.
  for (const fn of ['function renderCard', 'function esc', 'function processCall']) {
    const n = written.split(fn).length - 1;
    if (n !== 1) gateErrs.push(`${fn} must appear exactly once in cards.js (found ${n})`);
  }
  // Both files must be syntactically valid JS (compile, do not run).
  for (const [name, src] of [['cards.js', written], ['shared.js', sharedSrc]]) {
    try { new (require('vm').Script)(src, { filename: name }); }
    catch (e) { gateErrs.push(`${name} failed to parse: ${e.message}`); }
  }
  if (gateErrs.length) {
    console.error('FATAL: shared.js/cards.js integrity gate failed:');
    gateErrs.forEach(e => console.error('  - ' + e));
    process.exit(1);
  }
}

// === HARD GATE 2: fee chips must stay short ===
// Every fee renders through shortenFee(); a format it can't condense passes
// through raw and produces an ugly long chip. Fail the build so an unhandled
// fee format must be taught to shortenFee rather than silently shipped long.
{
  const MAX_FEE_CHIP = 12; // longest legit compact output is a range like "€150–€250" (9)
  const offenders = [];
  const seenFee = new Set();
  data.calls.forEach(c => {
    if (!c.fee || seenFee.has(c.fee)) return;
    seenFee.add(c.fee);
    const out = shortenFee(c.fee);
    if (out && out.length > MAX_FEE_CHIP && !['Pay what you can', 'Paid entry'].includes(out)) offenders.push(   // fixed words, not a shortened price
      `${out.length} chars: "${out}"  <=  "${c.fee}"`);
  });
  if (offenders.length) {
    console.error(`FATAL: ${offenders.length} fee chip(s) exceed ${MAX_FEE_CHIP} chars — extend shortenFee() to handle them:`);
    offenders.forEach(o => console.error('  - ' + o));
    process.exit(1);
  }
}

// Generate sitemap.xml with a restrained, high-value canonical set.
// Keep expired/noindex archives out, but submit active call detail pages:
// those are the pages users need while deadlines are still relevant.
const allUrlsRaw = [`${SITE}/`, ...sitemapEntries.map(u => u.endsWith('/') ? u : u + '/')];

const STRUCTURAL_EXACT = new Set([
  `${SITE}/`,
  `${SITE}/legal/`,
  `${SITE}/about/`,
  `${SITE}/browse/`,
  `${SITE}/categories/`,
  `${SITE}/deadlines/`,
  `${SITE}/submit/`,
  `${SITE}/photography/`,
  `${SITE}/exhibitions/`,
  `${SITE}/grants/`,
  `${SITE}/residencies/`,
  `${SITE}/zines/`,
  `${SITE}/education/`,
  `${SITE}/fees/free/`,
  // Both added only when their own generator found them indexable (2026-11-27, R1/R3: they were dropped here although
  // index, follow): education like the other categories, continuous when it has open calls.
  `${SITE}/deadlines/continuous/`,
]);
// Top country pages: include any country page that's a single-segment path
// directly under root (e.g. /united-states/, /germany/, /united-kingdom/).
// Individual state/city sub-paths and individual call/org pages are excluded.
function isTopCountryPage(url) {
  const path = url.slice(SITE.length);
  // Single segment under root, ends with slash, not in RESERVED/non-country list.
  if (!/^\/[a-z0-9-]+\/$/.test(path)) return false;
  const slug = path.slice(1, -1);
  return PRECOMPUTED_COUNTRY_PAGES.has(slug);
}

const ACTIVE_CALL_URLS = new Set(
  data.calls
    .filter(c => isCallOpen(c.deadline))
    .map(c => `${SITE}/${c.slug || slugify(c.title)}/`)
);
const ACTIVE_DEADLINE_URLS = new Set(
  Object.entries(monthGroups)
    .filter(([, group]) => group.calls.some(isOpen))
    .map(([key]) => `${SITE}/deadlines/${key}/`)
);
const ACTIVE_RESULTS_URLS = new Set(
  sortedResultsMonths.filter(k => resultsMonthLive(resultsMonthGroups[k])).map(k => `${SITE}/results/${k}/`)
);
const INDEXABLE_STATE_URLS = new Set(
  Object.entries(openStateCounts)
    .filter(([, openCount]) => shouldIndexStatePage(openCount || 0))
    .map(([state]) => `${SITE}/united-states/${slugify(usStateNames[state] || state)}/`)
);

const allUrls = allUrlsRaw.filter(url =>
  STRUCTURAL_EXACT.has(url) ||
  isTopCountryPage(url) ||
  INDEXABLE_STATE_URLS.has(url) ||
  ACTIVE_CALL_URLS.has(url) ||
  ACTIVE_DEADLINE_URLS.has(url) ||
  ACTIVE_RESULTS_URLS.has(url)
);

const sitemapXml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${allUrls.map(url => `  <url>
    <loc>${url}</loc>
  </url>`).join('\n')}
</urlset>`;

fs.writeFileSync('sitemap.xml', sitemapXml);
console.log(`  Sitemap includes ${allUrls.length} active/structural URLs (from ${allUrlsRaw.length} generated candidates)`);

// Generate RSS feed
const now = new Date();
const rssCalls = openCalls
  .slice()
  .sort((a, b) => new Date(b.dateAdded) - new Date(a.dateAdded))
  .slice(0, 50);

const rssItems = rssCalls.map(call => {
  const slug = call.slug || slugify(call.title);
  const deadlineText = call.deadline === 'Continuous' ? 'Continuous' :
    new Date(call.deadline + 'T00:00:00').toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
  const desc = `${escapeHtml(call.description)} — Deadline: ${deadlineText}. Entry fee: ${escapeHtml(call.fee || 'See website')}.${call.additionalFees ? ` Additional fees: ${escapeHtml(call.additionalFees)}.` : ''} Prize: ${escapeHtml(call.prize || 'None listed')}.`;
  return `  <item>
    <title>${call.orgInTitle ? escapeHtml(call.title) : escapeHtml(call.title) + ' · ' + escapeHtml(call.org)}</title>
    <link>${SITE}/${slug}/</link>
    <guid>${SITE}/${slug}/</guid>
    <description>${desc}</description>
    <category>${escapeHtml(call.category)}</category>
    <pubDate>${new Date(call.dateAdded.includes('T') ? call.dateAdded : call.dateAdded + 'T00:00:00Z').toUTCString()}</pubDate>
  </item>`;
}).join('\n');

const rssXml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
<channel>
  <title>Open Calls for Artists — Monographica</title>
  <link>${SITE}</link>
  <description>Open calls accepting submissions from photographers and visual artists, soonest deadline first.</description>
  <language>en</language>
  <lastBuildDate>${new Date().toUTCString()}</lastBuildDate>
  <atom:link href="${SITE}/feed.xml" rel="self" type="application/rss+xml"/>
${rssItems}
</channel>
</rss>`;

fs.writeFileSync('feed.xml', rssXml);

// Generate index pages for categories, countries, organizations
const indexPages = ['categories/index.html', 'locations/index.html', 'organizations/index.html'];
indexPages.forEach(src => {
  if (fs.existsSync(src)) {
    let html = fs.readFileSync(src, 'utf8');
    // The hub lists are injected at build time (STATIC-INDEX) and complete, so
    // drop the old client re-render that downloaded all of data.json to redo them.
    html = html.replace(DATA_JSON_PRELOAD_RE, '');
    html = html.replace(DATA_JSON_FETCH_SCRIPT_RE, '\n');
    // Sync CSS and JS versions
    html = html.replace(/href="[^"]*style\.css\?v=[^"]+"/g, `href="/style.css?v=${cssVersion}"`);
    html = html.replace(/src="\/shared\.js\?v=[^"]+"/g, `src="/shared.js?v=${cssVersion}"`);
    html = html.replace(/src="\/cards\.js\?v=[^"]+"/g, `src="/cards.js?v=${cssVersion}"`);
    html = html.replace(/src="\/search\.js\?v=[^"]+"/g, `src="/search.js?v=${cssVersion}"`);
    // shared.js must load before cards.js; inject it if the page predates the split.
    if (html.includes('cards.js') && !html.includes('shared.js')) {
      html = html.replace('<script src="/cards.js', `<script src="/shared.js?v=${cssVersion}"></script>\n  <script src="/cards.js`);
    }
    // favicon.ico + favicon.png links are already correct in templates
    if (!html.includes('og:site_name')) {
      html = html.replace(/<meta name="twitter:card"/, '<meta property="og:site_name" content="Monographica">\n  <meta name="twitter:card"');
    }
    html = html.replace(/Open Calls for Artists \d{4}/g, `Open Calls for Artists ${YEAR}`);
    html = html.replace(/(<title>[^<]+?)(\s*[-\u2014\u2013]\s*Monographica)?(\s*-\s*Monographica)?<\/title>/g, (m, content) => {
      const clean = content.replace(/\s*[-\u2014\u2013]\s*Monographica$/, '');
      return `${clean}${TITLE_SUFFIX}</title>`;
    });
    html = html.replace(/(og:title"\s+content="[^"]+?)(\s*[-\u2014\u2013]\s*Monographica)?(\s*-\s*Monographica)?"/g, (m, content) => {
      const clean = content.replace(/\s*[-\u2014\u2013]\s*Monographica$/, '');
      return `${clean}${TITLE_SUFFIX}"`;
    });
    // Ensure canonical and og:url have trailing slashes
    html = html.replace(/(rel="canonical" href="[^"]*[^/])"/g, '$1/"');
    html = html.replace(/(og:url"\s+content="[^"]*[^/])"/g, '$1/"');
    html = html.replace(/<footer class="about-section"[\s\S]*?<\/footer>/, FOOTER);
    // Strip all existing global-search blocks and duplicate nav scripts before re-injecting
    html = html.replace(/\s*<div class="global-search"[\s\S]*?<\/div>\s*<\/div>/g, '');
    html = html.replace(/(\s*<script>\(function\(\)\{var p=location[\s\S]*?<\/script>)+/g, '');
    html = html.replace(/<header>[\s\S]*?<\/header>/, buildHeader());
    // Inject cards.js + search.js if not already present
    if (!html.includes('cards.js')) {
      html = html.replace('</body>', `\n  ${CARDS_SCRIPT(cssVersion)}\n\n</body>`);
    }
    const dir = path.dirname(src);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(src, html);
    generatedFiles.add(src);
  }
});

// Update manual HTML files: CSS version, year, and title suffix
MANUAL_FILES.forEach(file => {
  let html = fs.readFileSync(file, 'utf8');
  html = html.replace(DATA_JSON_PRELOAD_RE, '');
  // Sync CSS and JS versions
  html = html.replace(/href="[^"]*style\.css\?v=[^"]+"/g, `href="/style.css?v=${cssVersion}"`);
  html = html.replace(/src="\/shared\.js\?v=[^"]+"/g, `src="/shared.js?v=${cssVersion}"`);
  html = html.replace(/src="\/cards\.js\?v=[^"]+"/g, `src="/cards.js?v=${cssVersion}"`);
  html = html.replace(/src="\/search\.js\?v=[^"]+"/g, `src="/search.js?v=${cssVersion}"`);
  // shared.js must load before cards.js; inject it if the page predates the split.
  if (html.includes('cards.js') && !html.includes('shared.js')) {
    html = html.replace('<script src="/cards.js', `<script src="/shared.js?v=${cssVersion}"></script>\n  <script src="/cards.js`);
  }
  // Update year everywhere (titles, keywords, footer)
  html = html.replace(/Open Calls for Artists \d{4}/g, `Open Calls for Artists ${YEAR}`);
  // Ensure title suffix — remove any existing then re-add (handle both hyphen and em dash)
  html = html.replace(/(<title>[^<]+?)(\s*[-\u2014\u2013]\s*Monographica)?(\s*-\s*Monographica)?<\/title>/g, (m, content) => {
    const clean = content.replace(/\s*[-\u2014\u2013]\s*Monographica$/, '');
    return `${clean}${TITLE_SUFFIX}</title>`;
  });
  html = html.replace(/(og:title"\s+content="[^"]+?)(\s*[-\u2014\u2013]\s*Monographica)?(\s*-\s*Monographica)?"/g, (m, content) => {
    const clean = content.replace(/\s*[-\u2014\u2013]\s*Monographica$/, '');
    return `${clean}${TITLE_SUFFIX}"`;
  });
  // Update header (skip index.html which has its own nav with data-view attributes)
  if (file !== 'index.html') {
    html = html.replace(/<header>[\s\S]*?<\/header>(\s*<div class="global-search"[\s\S]*?<\/div>\s*<script>\(function\(\)\{var p=location[\s\S]*?<\/script>)*/, HEADER);
  }
  // Update footer
  html = html.replace(/<footer class="about-section"[\s\S]*?<\/footer>/, FOOTER);
  // Inject cards.js + search.js for 404 (skip index.html which has its own)
  if (file !== 'index.html' && !html.includes('cards.js')) {
    html = html.replace('</body>', `\n  ${CARDS_SCRIPT(cssVersion)}\n\n</body>`);
  }
  fs.writeFileSync(file, html);
});

// === Inject static content into manual hub pages (SEO: Google must see content without JS) ===

// 1. HOME PAGE — the open calls under the PAGED LISTS rule: / then /page/2/, …
//    Closed calls are on /archive/ and the latest additions on /new/, both written
//    here from the same pieces. The home pages are copies of index.html with
//    the list between the STATIC-CALLS markers, so the next build can refill it.
const homeFiles = [];
{
  const template = fs.readFileSync('index.html', 'utf8').replace(
    /<!-- STATIC-CALLS-START -->[\s\S]*?<!-- STATIC-CALLS-END -->/,
    '<!-- STATIC-CALLS-START -->\n<!-- PAGED-LIST:home -->      <!-- STATIC-CALLS-END -->'
  );
  const open = sortOpenCalls(data.calls);
  const pastCount = data.calls.length - open.length;
  homeFiles.push(...writeListPages(template, '/', open, (chunk, k, count) =>
    renderSectionedCards(chunk, openSection) + paginationNav('/', k, count),
    { labelFor: k => k > 1 ? `Page ${k}` : '' }));
  console.log(`  Home page: ${open.length} open calls on ${homeFiles.length} page(s)`);
}

// A plain list page for /archive/ and /new/: the site chrome, a hero without a
// count line (these are not facet listings), and the list placeholder.
// crumbs: [{ name, url }] above the title, as the deadline month pages have them ("All open calls / Deadlines"), and as
// breadcrumb JSON-LD; the trail starts at "All open calls" (the home page) like every breadcrumb on the site.
function plainListHtml({ title, h1, desc, canonicalPath, robots = 'noindex, follow', crumbs = null, subtitle = '' }) {
  const trail = crumbs ? `<nav class="breadcrumbs"><a href="/">All open calls</a>${crumbs.map(c => ` / <a href="${c.url}">${escapeHtml(c.name)}</a>`).join('')}</nav>` : '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
  ${HEAD({ title, description: escapeHtml(desc), canonical: `${SITE}${canonicalPath}`, cssVersion, robots, ...(crumbs ? { breadcrumbs: [...crumbs.map(c => ({ name: c.name, url: SITE + c.url })), { name: title.replace(/^Open Call Results — /, ''), url: SITE + canonicalPath }] } : {}) })}
</head>
<body>

  ${buildHeader()}

  <main>
    ${buildHero(trail, escapeHtml(h1), subtitle)}

    <section class="calls-list" id="callsList">
<!-- PAGED-LIST:plain -->
    </section>

    ${FOOTER}
  </main>

  ${CARDS_SCRIPT(cssVersion)}

</body>
</html>`;
}

// /archive/ — every past call, newest-closed first (the header's "Closed").
const archiveFiles = [];
{
  const past = sortPastCalls(data.calls);
  const html = plainListHtml({ title: 'Closed Calls', h1: 'Archive of closed calls.', desc: 'Closed calls for photographers and visual artists, most recently closed first.', canonicalPath: '/archive/' });
  archiveFiles.push(...writeListPages(html, '/archive/', past, (chunk, k, count) =>
    renderSectionedCards(chunk, pastSection) + paginationNav('/archive/', k, count),
    { labelFor: k => k > 1 ? `Page ${k}` : '' }));
  console.log(`  Archive: ${past.length} closed calls on ${archiveFiles.length} page(s)`);
}

// /results/ — the closed calls whose cards say "Results …" (shared.js closedResultsText: results still to come; since
// 2026-11-28 every such call, not only a day the organiser named), soonest first by the last day the words allow, under
// Results Today, Results Tomorrow and then the month, as the home page groups deadlines (owner, 2026-11-26: "just filter
// out ones with result dates and group them like on home page"). Each card's date links to its results month page.
// Just Announced heads it (owner, 2026-11-28: "first thing to be just announced and then results today, tomorrow… do not
// show just announced for calls days old"; "lets try 2 days"): shared.js justAnnounced, newest first. On the day after
// that a call leaves the list; its names stay on its page. The card is a results month page's card: "Results announced"
// (owner, 2026-11-30), linking to its month, with the green stroke for those days (owner, 2026-11-29) and none after.
const resultsFiles = [];
const resultsCalls = [];
const justAnnouncedCalls = [];
{
  const now = new Date();
  justAnnouncedCalls.push(...data.calls.filter(c => justAnnounced(c, now))
    .sort((a, b) => resultsWhen(b).last.localeCompare(resultsWhen(a).last) || a.title.localeCompare(b.title)));
  const ja = new Set(justAnnouncedCalls);
  resultsCalls.push(...justAnnouncedCalls, ...data.calls.filter(c => !ja.has(c) && !isOpen(c) && closedResultsText(c, now)).sort(resultsOrder));
  const html = plainListHtml({ title: 'Upcoming Open Call Results', h1: 'Recent results and upcoming announcement dates for closed open calls.', desc: 'Closed calls for photographers and visual artists: those with results just announced, then those with results still to come, soonest first.', canonicalPath: '/results/' });
  resultsFiles.push(...writeListPages(html, '/results/', resultsCalls, (chunk, k, count) =>
    renderSectionedCards(chunk, c => ja.has(c) ? 'Just announced' : resultsSection(c), 'results') + paginationNav('/results/', k, count),
    { labelFor: k => k > 1 ? `Page ${k}` : '' }));
  console.log(`  Results: ${resultsCalls.length} calls on ${resultsFiles.length} page(s), ${justAnnouncedCalls.length} of them Just Announced`);
}

// /new/ — open calls, most recently added first (the header's "New"). Sections
// are relative to the build's local date, like the deadline sections.
const newFiles = [];
{
  const localDay = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  const daysAgo = n => { const d = new Date(); d.setDate(d.getDate() - n); return localDay(d); };
  const today = daysAgo(0), yesterday = daysAgo(1), weekAgo = daysAgo(7), twoWeeksAgo = daysAgo(14);
  const addedSection = c => {
    // dateAdded is a UTC time ("2026-11-27T23:10:00Z"): its local day, like the sections' (a call added at 00:10
    // Lisbon summer time was filed under yesterday). A bare date stays as it is.
    const v = c.dateAdded || '';
    const added = /T/.test(v) && !isNaN(new Date(v)) ? localDay(new Date(v)) : v.slice(0, 10);
    if (added >= today) return 'Added today';
    if (added >= yesterday) return 'Added yesterday';
    if (added >= weekAgo) return 'Added this week';
    if (added >= twoWeeksAgo) return 'Added recently';
    return 'Added earlier';
  };
  const recent = data.calls.filter(isOpen).sort((a, b) => (b.dateAdded || '').localeCompare(a.dateAdded || ''));
  const html = plainListHtml({ title: 'Recently Added Open Calls', h1: 'Recently added open calls for photographers and visual artists.', desc: 'Open calls accepting submissions from photographers and visual artists, most recently added first.', canonicalPath: '/new/' });
  newFiles.push(...writeListPages(html, '/new/', recent, (chunk, k, count) =>
    renderSectionedCards(chunk, addedSection) + paginationNav('/new/', k, count),
    { labelFor: k => k > 1 ? `Page ${k}` : '' }));
  console.log(`  New: ${recent.length} open calls on ${newFiles.length} page(s)`);
}

// 2. CATEGORIES INDEX — inject category links with open-call counts
{
  const catSlugs = categorySlug;   // shared.js
  const catLabels = { photography: 'Photography', exhibition: 'Exhibitions', grant: 'Grants', zine: 'Zines & Books', residency: 'Residencies', education: 'Education' };
  const items = buildIndexItems(Object.entries(catSlugs).map(([cat, slug]) => ({
    href: `/${slug}/`, label: catLabels[cat], ...listStats(data.calls.filter(c => c.category === cat))
  })));
  let html = fs.readFileSync('categories/index.html', 'utf8');
  html = setRobotsMeta(html, 'index, follow');
  html = html.replace(
    /<!-- STATIC-INDEX-START -->[\s\S]*?<!-- STATIC-INDEX-END -->/,
    `<!-- STATIC-INDEX-START -->\n${items}      <!-- STATIC-INDEX-END -->`
  );
  fs.writeFileSync('categories/index.html', html);
  console.log(`  Categories page: injected 6 category links`);
}

// 3. LOCATIONS INDEX — inject country links with open-call counts
{
  const countryDisplayNames = { 'USA': 'United States', 'UK': 'United Kingdom', 'UAE': 'United Arab Emirates' };
  const items = buildIndexItems(Object.entries(countryCounts).map(([country, total]) => ({
    href: `/${countrySlugs[country] || slugify(country)}/`,
    label: countryDisplayNames[country] || country,
    total,
    open: openCountryCounts[country] || 0
  })), { hideArchived: true, sort: 'label' });
  let html = fs.readFileSync('locations/index.html', 'utf8');
  html = setRobotsMeta(html, 'noindex, follow');
  html = html.replace(
    /<!-- STATIC-INDEX-START -->[\s\S]*?<!-- STATIC-INDEX-END -->/,
    `<!-- STATIC-INDEX-START -->\n${items}      <!-- STATIC-INDEX-END -->`
  );
  fs.writeFileSync('locations/index.html', html);
  console.log(`  Locations page: injected ${Object.keys(countryCounts).length} country links`);
}

// 4. ORGANIZATIONS INDEX — orgs with calls accepting submissions first, the rest under "Closed"
{
  const items = buildIndexItems(Object.entries(orgCounts)
    .filter(([org]) => createdOrgSlugs.includes(slugify(org)))
    .map(([org, total]) => ({
      href: `/${slugify(org)}/`,
      label: org,
      total,
      open: openOrgCounts[org] || 0
    })), { hideArchived: true, sort: 'label', letters: true });
  let html = fs.readFileSync('organizations/index.html', 'utf8');
  html = setRobotsMeta(html, 'noindex, follow');
  html = html.replace(
    /<!-- STATIC-INDEX-START -->[\s\S]*?<!-- STATIC-INDEX-END -->/,
    `<!-- STATIC-INDEX-START -->\n${items}      <!-- STATIC-INDEX-END -->`
  );
  fs.writeFileSync('organizations/index.html', html);
  console.log(`  Organizations page: injected ${createdOrgSlugs.length} org links`);
}

// === Redirect stubs for renamed calls (old slug → current slug) ===
// When a call's title changes its slug changes too, orphaning the old directory.
// We never delete pages (they may be bookmarked/indexed), so replace the stale
// empty shell with a lightweight client redirect to the call's current URL.
// Add an entry here whenever a rename leaves a dead old slug behind.
const REDIRECTS = {
  // 2026-11-28 (Bora's backfill): one call listed twice — the later listing goes to the first.
  'the-colour-library-yellow-shutter-hub-editions': 'colour-library-yellow-shutter-hub-editions-publication',
  'photography-4-humanity-fotografiska-global-prize-2026': 'fotografiska-home-global-open-call',
  'photography-4-humanity': 'fotografiska',
  '2026-fotograf-magazine-open-call': 'fotograf-magazine-2026-open-call',
  'after-dark-night-sky-and-shadow': 'after-dark-night-sky-and-shadow-photoplace-gallery',
  'fundacion-enaire-photography-prize-2026': 'xix-premio-de-fotograf-a-fundaci-n-enaire-2026',
  'remedy-photo-festival-2026-open-call': 'remedy-photo-festival-open-call-2026',
  'photoed-magazine-home-vs-away-issue-76': 'photoed-magazine-home-vs-away-issue-77',
  'creatures-photography-exhibit-dusk-photo-gallery': 'creatures-dusk-gallery',
  'elemental-earth-air-fire-water-the-chateau-gallery': 'elemental-earth-air-fire-water-tcg-gallery',
  'memory-what-remains-the-chateau-gallery': 'memory-what-remains-tcg-gallery',
  'kuenstlerdorf-schoeppingen-residency-fellowships-2027': 'kuenstlerdorf-schoeppingen-fellowship-2027',
  'playful-arc-studios-gallery': 'playful-arc-gallery-studios',
  'analog-forever-magazine-calls-for-entry': 'standing-where-others-stood-summer-2026-analog-forever-magazine',
  'camera-work-shadow-and-light-2026-black-box-gallery': 'camera-work-shadow-and-light-black-box-gallery',
  'a-celebration-of-contemporary-photography-photoplace-gallery': 'celebration-of-contemporary-photography-photoplace-gallery',
  'doug-pensinger-photography-fund-2026': 'dppf-2026-sports-photography-grants',
  'fmopa-2026-international-photography-competition': 'fmopa-international-photography-competition-2026-florida-museum-of-photographic-arts',
  'home-decode-gallery': 'home-photography-exhibit-decode-gallery',
  'home-photography-4-humanity': 'fotografiska-home-global-open-call',
  'marilyn-stafford-fotoreportage-award-2026-fotodocument': 'marilyn-stafford-fotoreportage-award-2026',
  'grenze-arsenali-fotografici-2026-open-call': 'nachleben-2026',
  'portal-at-the-edge-of-becoming-decagon-gallery': 'portal-decagon-gallery',
  'red-photography-exhibit-dusk-gallery': 'red-photography-exhibit-dusk-photo-gallery',
  'red-dusk-gallery': 'red-photography-exhibit-dusk-photo-gallery',
  'scan-full-contact-2026': 'scan-tarragona-full-contact-award-2026',
  'slowexposures-2026-photography-rural-south': 'slow-exposures-2026-main-exhibition',
  // 2026-11-27 review (R1/R2/R3): old pages of renamed calls, organisers and one location, still served with old
  // details (and 5 of them with search broken: they predate shared.js).
  '2026-lucie-photo-book-prize': 'lucie-foundation-photo-book-prize-2026',
  'experimental-photo-festival-2027-exhibitions-open-call': 'experimental-photo-festival-2027-exhibition-open-call',
  'international-residency-of-experimentation-2027': 'international-residency-of-experimentation-2027-experimental-photo-festival',
  'paris-photo-aperture-photobook-awards-2026': '2026-paris-photo-aperture-photobook-awards',
  'rc50-a-city-in-focus': 'rc50-a-city-in-focus-city-of-rancho-cucamonga',
  'monochrome-photography-awards-2026': 'monochrome-awards-2026',
  'deloitte': 'fondazione-deloitte',
  'hellerau-european-centre-for-the-arts': 'portraits-hellerau',
  'perspective-group-and-photography-gallery': 'perspective-gallery',
  'siyu': 'siyu-award',
  'arc-studios-gallery': 'arc-gallery-studios',
  'dusk-photo-gallery': 'dusk-gallery',
  'slow-exposures': 'slowexposures',
  'ny': 'united-states/new-york'
};
// One call listed twice (FACT GATE F4): `node scripts/duplicate.js remove` drops the second listing and records its
// address here, in scripts/listings.json (private), so it goes on working.
try { Object.assign(REDIRECTS, require('./scripts/fact-gate.js').listings().redirects || {}); } catch (e) {}
function redirectStubHtml(dest, message) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="robots" content="noindex, follow">
  <link rel="canonical" href="${SITE}${dest}">
  <meta http-equiv="refresh" content="0; url=${dest}">
  <title>Redirecting&hellip;${TITLE_SUFFIX}</title>
  <script>location.replace('${dest}' + location.search + location.hash);</script>
</head>
<body>
  <p>${message} <a href="${dest}">${dest}</a>.</p>
</body>
</html>`;
}

Object.entries(REDIRECTS).forEach(([from, to]) => {
  if (slugMap[from]) { console.error(`ERROR: redirect source "${from}" collides with a live page — remove it from REDIRECTS.`); process.exit(1); }
  if (!slugMap[to]) { console.error(`ERROR: redirect target "${to}" does not exist — fix the REDIRECTS entry for "${from}".`); process.exit(1); }
  const dest = `/${to}/`;
  // One stub for every redirect; "page", since organisers and places are redirected here too, not only calls.
  const html = redirectStubHtml(dest, 'This page has moved to');
  writeGenerated(`${from}/index.html`, html);
  console.log(`  Redirect: ${from} -> ${to}`);
});

// Warn about stale HTML files (never auto-delete — pages may be indexed/bookmarked)
// Fix noindex on stale pages — Google flags these as "Excluded by noindex tag"
const staleFiles = [];
// What .gitignore names (plain names: scripts/, et.html, …) is not the site: the private run files in scripts/ (13,000
// saved organiser pages) were walked, listed as "stale" and rewritten on every build (2026-11-27, R1).
const GIT_IGNORED_NAMES = new Set((fs.existsSync('.gitignore') ? fs.readFileSync('.gitignore', 'utf8') : '').split('\n')
  .map(s => s.trim().replace(/\/$/, '')).filter(s => s && !s.startsWith('#') && !/[*?\[\]\/!\\ ]/.test(s)));
function findStale(dir) {
  if (!fs.existsSync(dir)) return;
  const ignoredDirs = new Set(['.git', 'node_modules', '.wrangler']);
  fs.readdirSync(dir).forEach(item => {
    if (item.startsWith('.') || GIT_IGNORED_NAMES.has(item)) return;
    const fp = path.join(dir, item);
    if (fs.statSync(fp).isDirectory()) {
      if (ignoredDirs.has(item)) return;
      findStale(fp);
    } else if (fp.endsWith('.html') && !generatedFiles.has(fp) && !MANUAL_FILES.includes(fp)) {
      staleFiles.push(fp);
    }
  });
}
// A juror page whose person is gone (all their calls removed, a removal request, a wrong merge split) is DELETED, not
// kept as a stale page: it would go on showing a name with calls that no longer link to it. Its URL becomes the 404.
// (Every other stale page is kept, below.)
{
  let removed = 0;
  const walkJury = d => { if (!fs.existsSync(d)) return; for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const fp = path.join(d, e.name);
    if (e.isDirectory()) { walkJury(fp); if (!fs.readdirSync(fp).length) fs.rmdirSync(fp); }
    else if (!generatedFiles.has(fp)) { fs.unlinkSync(fp); removed++; }
  } };
  walkJury('jury');
  if (removed) console.log(`  Jury: ${removed} file(s) of pages with no person removed`);
  // An artist page whose name no call announces any more (a spelling corrected, a list replaced): the same rule.
  const before = removed;
  walkJury('artists');
  if (removed > before) console.log(`  Artists: ${removed - before} file(s) of pages with no announced name removed`);
}
findStale('.');

// A list that got shorter leaves its last pages (…/page/N/, …/past/) behind.
// They hold nothing current, so each becomes a redirect to the first page of
// its list — never a stale list, never a 404 for a bookmarked page.
// scripts/ is gitignored local tooling (its HTML is not the site): never touched.
const isSitePage = f => !f.startsWith('scripts' + path.sep) && !f.startsWith('scripts/');
const isPagedVariant = f => isSitePage(f) && /(^|\/)(page\/\d+|past)\/index\.html$/.test(f) && !MANUAL_FILES.includes(f);
// A deadline month whose calls all moved to other months (2026-11-27: /deadlines/december-2027/ still listed one call,
// now due 2026-12-07, with the old count line) goes to the deadlines index, as its page/N and past/ do.
const isEmptiedMonth = f => /^(deadlines|results)\/[a-z]+-\d{4}\/index\.html$/.test(f);
let pagedRedirects = 0;
for (let i = staleFiles.length - 1; i >= 0; i--) {
  const f = staleFiles[i];
  if (isEmptiedMonth(f)) {
    fs.writeFileSync(f, redirectStubHtml(f.startsWith('results/') ? '/results/' : '/deadlines/', 'This page has moved to'));
    staleFiles.splice(i, 1);
    pagedRedirects++;
    continue;
  }
  if (!isPagedVariant(f)) continue;
  let root = f.replace(/page\/\d+\/index\.html$/, '').replace(/index\.html$/, '');
  if (root.endsWith('past/') && !generatedFiles.has(root + 'index.html')) root = root.slice(0, -'past/'.length);
  const dest = '/' + root;
  fs.writeFileSync(f, redirectStubHtml(dest, 'This list now starts at'));
  staleFiles.splice(i, 1);
  pagedRedirects++;
}
if (pagedRedirects) console.log(`  ${pagedRedirects} page(s) past the end of a list now redirect to its first page`);

let fixedMeta = 0;
staleFiles.forEach(f => {
  let html = fs.readFileSync(f, 'utf8');
  let changed = false;

  // Ensure stale pages carry exactly one noindex robots tag. Match any existing
  // directive ("noindex, follow", "index, follow", etc.) and collapse duplicates
  // — string-exact checks miss variants and leave conflicting tags behind.
  const robotsTags = html.match(/\s*<meta name="robots" content="[^"]*">/g) || [];
  const alreadyCorrect = robotsTags.length === 1 && /content="noindex">/.test(robotsTags[0]);
  if (!alreadyCorrect) {
    html = html.replace(/\s*<meta name="robots" content="[^"]*">/g, '');
    // After the charset tag whatever its spelling, else right after <head>: a page must never end up with no tag.
    const tag = m => `${m}\n  <meta name="robots" content="noindex">`;
    const withTag = html.replace(/<meta charset="[^"]*">/i, tag);
    html = withTag !== html ? withTag : html.replace(/<head[^>]*>/i, tag);
    changed = true;
  }

  // Old site pages still load the whole data.json (preload, or a list
  // re-render); nothing on them needs it.
  if (isSitePage(f)) {
    const lean = html.replace(DATA_JSON_PRELOAD_RE, '').replace(DATA_JSON_FETCH_SCRIPT_RE, '\n');
    if (lean !== html) { html = lean; changed = true; }
    // A kept old page still has the footer of its day; it gets today's (the footer gate below checks every page).
    const footed = html.replace(/\s*<p class="disclaimer">[\s\S]*?<\/p>/g, '').replace(/placeholder="Search calls and opportunities&hellip;"/g, 'placeholder="Search open calls&hellip;"').replace(/<nav class="footer-links"[\s\S]*?<\/nav>/g, FOOTER_LINKS).replace(/<p class="footer-copy">[\s\S]*?<\/p>/g, FOOTER_COPY)
      .replace(/<nav>\s*<a href="\/" class="nav-link"[\s\S]*?<\/nav>/, HEADER_NAV).replace(/<div class="mobile-nav"[\s\S]*?<\/div>/, MOBILE_NAV);
    if (footed !== html) { html = footed; changed = true; }
  }

  if (changed) {
    fs.writeFileSync(f, html);
    fixedMeta++;
  }
});
if (fixedMeta > 0) {
  console.log(`  Fixed meta robots on ${fixedMeta} stale page(s)`);
}
if (staleFiles.length) {
  console.warn(`\n⚠️  ${staleFiles.length} HTML file(s) not generated this run (NOT deleted — review manually):`);
  staleFiles.forEach(f => console.warn(`   ${f}`));
  console.warn('');
}

// === MONTH GATE: each month page's sentence is counted again from the calls its own pages list ===
// (owner 2026-11-27: "build it if its gonna be accurate") — the subtitle on every page of the month and the meta
// description must equal monthSentence() of exactly the calls those pages show, so the kinds, organizers and countries
// can never say something the list does not.
{
  const errs = [];
  const bySlug = new Map(data.calls.map(c => [c.slug || slugify(c.title), c]));
  for (const key of sortedMonths) {
    const g = monthGroups[key], label = `${MONTH_LABELS[g.month]} ${g.year}`;
    const info = pagedListings.get(`/deadlines/${key}/`);
    if (!info) { errs.push(`/deadlines/${key}/ was not written`); continue; }
    const seen = new Set();
    info.files.forEach(f => [...fs.readFileSync(f, 'utf8').matchAll(/<div class="call-card">\s*<h4 class="call-title"><a href="\/([^"]+)\/"/g)].forEach(m => seen.add(m[1])));
    const listed = [...seen].map(s => bySlug.get(s));
    if (!listed.length || listed.some(c => !c)) { errs.push(`/deadlines/${key}/ lists ${listed.length} cards, ${listed.filter(c => !c).length} of them no call`); continue; }
    const want = escapeHtml(monthSentence(listed, label));
    for (const f of info.files) {
      const sub = (fs.readFileSync(f, 'utf8').match(/<h2 class="subtitle">([\s\S]*?)<\/h2>/) || [])[1] || '';
      if (!sub.startsWith(want + ' ')) errs.push(`${f}: subtitle "${sub.slice(0, 80)}" is not "${want.slice(0, 80)}", counted from the ${listed.length} calls its pages list`);
    }
    const meta = (fs.readFileSync(info.files[0], 'utf8').match(/<meta name="description" content="([^"]*)">/) || [])[1];
    if (meta !== want) errs.push(`/deadlines/${key}/: meta description "${String(meta).slice(0, 80)}" is not the sentence`);
  }
  // Results months: the same proof with "results", and every results link lands on a page that lists its call — the
  // call page's Results date and every "Results …" card (the cards on /results/), read from the written HTML.
  const resultsListedOn = new Map();   // month key -> Set of call slugs its pages list
  for (const key of sortedResultsMonths) {
    const g = resultsMonthGroups[key], label = `${MONTH_LABELS[g.month]} ${g.year}`;
    const files = resultsMonthFiles[key];
    if (!files || !files.length) { errs.push(`/results/${key}/ was not written`); continue; }
    const seen = new Set();
    files.forEach(f => [...fs.readFileSync(f, 'utf8').matchAll(/<div class="call-card">\s*<h4 class="call-title"><a href="\/([^"]+)\/"/g)].forEach(m => seen.add(m[1])));
    resultsListedOn.set(key, seen);
    if (seen.size !== g.calls.length) errs.push(`/results/${key}/ should list ${g.calls.length} calls but its ${files.length} page(s) list ${seen.size}`);
    // Drawn as /results/: every card's date is its results date, linking here, green while still to come.
    for (const f of files) {
      const h = fs.readFileSync(f, 'utf8');
      for (const m of h.matchAll(/<a href="([^"]*)" class="(call-date[^"]*)">([^<]*)<\/a>/g)) {
        const text = m[3].replace(/&nbsp;/g, ' ');
        if (m[1] !== `/results/${key}/` || !/^Results /.test(text)) errs.push(`${f}: a card says "${text}" → ${m[1]}, not its results date → /results/${key}/`);
      }
    }
    const listed = [...seen].map(s => bySlug.get(s));
    if (!listed.length || listed.some(c => !c)) { errs.push(`/results/${key}/ lists ${listed.length} cards, ${listed.filter(c => !c).length} of them no call`); continue; }
    const want = escapeHtml(monthSentence(listed, label, 'results'));
    for (const f of files) {
      const sub = (fs.readFileSync(f, 'utf8').match(/<h2 class="subtitle">([\s\S]*?)<\/h2>/) || [])[1] || '';
      if (!sub.startsWith(want + ' ')) errs.push(`${f}: subtitle "${sub.slice(0, 80)}" is not "${want.slice(0, 80)}", counted from the ${listed.length} calls its pages list`);
    }
    const meta = (fs.readFileSync(files[0], 'utf8').match(/<meta name="description" content="([^"]*)">/) || [])[1];
    if (meta !== want) errs.push(`/results/${key}/: meta description "${String(meta).slice(0, 80)}" is not the sentence`);
  }
  let resultsLinks = 0;
  for (const c of data.calls) {
    const slug = c.slug || slugify(c.title), key = resultsMonthSlug(c);
    const page = fs.readFileSync(`${slug}/index.html`, 'utf8');
    const row = (page.match(/<span class="info-label"><a href="\/results\/">Results<\/a><\/span><span class="dots"><\/span><span class="info-value">([\s\S]*?)<\/span><\/div>/) || [, ''])[1];
    const href = (row.match(/href="\/results\/([a-z]+-\d{4})\/"/) || [])[1];
    if (key && href !== key) errs.push(`/${slug}/: its results date should link to /results/${key}/ (links to ${href ? '/results/' + href + '/' : 'nothing'})`);
    else if (!key && href) errs.push(`/${slug}/: its results date names no month but links to /results/${href}/`);
    else if (key && !(resultsListedOn.get(key) || new Set()).has(slug)) errs.push(`/${slug}/: links to /results/${key}/, which does not list it`);
    else if (key) resultsLinks++;
  }
  for (const f of resultsFiles) {
    for (const m of fs.readFileSync(f, 'utf8').matchAll(/<h4 class="call-title"><a href="\/([^"]+)\/">[\s\S]*?<\/h4>\s*<p class="call-description"><a href="([^"]+)" class="call-date/g)) {
      const slug = m[1], href = m[2];
      const key = (String(href).match(/^\/results\/([a-z]+-\d{4})\/$/) || [])[1];
      if (!key || !(resultsListedOn.get(key) || new Set()).has(slug)) errs.push(`${f}: the card of /${slug}/ links to ${href}, which does not list it`);
    }
  }
  if (errs.length) {
    console.error(`\nFATAL: MONTH PAGES — ${errs.length} problem(s):`);
    errs.slice(0, 20).forEach(e => console.error('  - ' + e));
    process.exit(1);
  }
  console.log(`  Month gate: ${sortedMonths.length} deadline and ${sortedResultsMonths.length} results month pages, each sentence counted again from the calls its pages list; ${resultsLinks} call pages' results dates and ${resultsCalls.length} "Results …" cards link to a month page that lists them`);
}

// JUST ANNOUNCED GATE (owner, 2026-11-28): /results/ starts with exactly the calls justAnnounced picks — announced artists
// recorded, results date today or one of the JUST_ANNOUNCED_DAYS days before — under "Just Announced", each once, no
// other heading before them, each card saying "Results announced" with the green stroke. Every results card of a call
// whose results are out (artists recorded, "Announced …", or the date's last day passed) says "Results announced", and no
// other card does.
{
  const errs = [];
  const want = new Set(justAnnouncedCalls.map(c => c.slug));
  const now = new Date();
  data.calls.filter(c => justAnnounced(c, now) && !want.has(c.slug)).forEach(c => errs.push(`/${c.slug}/ was just announced but is not listed`));
  const got = [];
  let other = false;
  for (const f of resultsFiles) {
    let section = '';
    for (const m of fs.readFileSync(f, 'utf8').matchAll(/<h3 class="section-header">([^<]*)<\/h3>|<h4 class="call-title"><a href="\/([^"]+)\/">[\s\S]*?<\/h4>\s*<p class="call-description"><a href="[^"]*" class="(call-date[^"]*)">([^<]*)<\/a>/g)) {
      if (m[1] !== undefined) { section = m[1]; continue; }
      const slug = m[2], text = m[4].replace(/&nbsp;/g, ' ');
      if (section !== 'Just announced') { other = true; if (want.has(slug)) errs.push(`${f}: /${slug}/ stands under "${section}", not Just Announced`); continue; }
      if (other) errs.push(`${f}: /${slug}/ stands under Just Announced after another heading`);
      if (!want.has(slug)) errs.push(`${f}: /${slug}/ stands under Just Announced but was not just announced`);
      if (!/dl-results/.test(m[3]) || text !== 'Results announced') errs.push(`${f}: the Just Announced card of /${slug}/ says "${text}" (${m[3]}, the green stroke wanted)`);
      got.push(slug);
    }
  }
  if (got.length !== want.size || new Set(got).size !== got.length) errs.push(`Just Announced lists ${got.length} cards for ${want.size} calls`);
  // The green stroke on a results date, on every results card and every call page's Results row: exactly while the
  // results are still to come or the call is Just Announced (owner, 2026-11-29: "after that its removed").
  let strokes = 0, announcedCards = 0;
  const todayJA = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
  const bySlugJA = new Map(data.calls.map(c => [c.slug || slugify(c.title), c]));
  for (const f of [...resultsFiles, ...Object.values(resultsMonthFiles).flat()]) {
    for (const m of fs.readFileSync(f, 'utf8').matchAll(/<h4 class="call-title"><a href="\/([^"]+)\/">[\s\S]*?<\/h4>\s*<p class="call-description"><a href="[^"]*" class="(call-date[^"]*)">([^<]*)<\/a>/g)) {
      const c = bySlugJA.get(m[1]); if (!c) continue;
      const r = resultsText(c, now), want = !!(r && r.coming) || justAnnounced(c, now), has = /dl-results/.test(m[2]);
      if (want !== has) errs.push(`${f}: /${m[1]}/ card "${m[3].replace(/&nbsp;/g, ' ')}" ${has ? 'has' : 'lacks'} the green stroke`); else if (has) strokes++;
      const out = hasAnnounced(c) || resultsWhen(c).kind === 'announced' || resultsWhen(c).last < todayJA, says = m[3].replace(/&nbsp;/g, ' ') === 'Results announced';
      if (out !== says) errs.push(`${f}: /${m[1]}/ card says "${m[3].replace(/&nbsp;/g, ' ')}"${out ? ', its results are out' : ' with no results recorded'}`); else if (says) announcedCards++;
    }
  }
  for (const c of data.calls) {
    if (!c.resultsDate || !resultsMonthSlug(c)) continue;
    const slug = c.slug || slugify(c.title);
    const row = (fs.readFileSync(`${slug}/index.html`, 'utf8').match(/<span class="info-label"><a href="\/results\/">Results<\/a><\/span><span class="dots"><\/span><span class="info-value">([\s\S]*?)<\/span><\/div>/) || [, ''])[1];
    const want = !!closedResultsText(c, now) || justAnnounced(c, now), has = /dl-results/.test(row);
    if (want !== has) errs.push(`/${slug}/: its Results row ${has ? 'has' : 'lacks'} the green stroke`); else if (has) strokes++;
  }
  // Each heading once across a list's pages (a page repeats the heading its first card stands under, nothing else).
  for (const [list, files] of [['/results/', resultsFiles], ...Object.entries(resultsMonthFiles).map(([k, f]) => [`/results/${k}/`, f])]) {
    const seq = [];
    for (const f of files || []) for (const m of fs.readFileSync(f, 'utf8').matchAll(/<h3 class="section-header">([^<]*)<\/h3>/g)) if (seq[seq.length - 1] !== m[1]) seq.push(m[1]);
    const twice = seq.filter((h, i) => seq.indexOf(h) !== i);
    if (twice.length) errs.push(`${list}: heading(s) ${[...new Set(twice)].map(h => `"${h}"`).join(', ')} stand twice — ${seq.join(' / ')}`);
  }
  if (errs.length) {
    console.error(`\nFATAL: JUST ANNOUNCED — ${errs.length} problem(s):`);
    errs.slice(0, 20).forEach(e => console.error('  - ' + e));
    process.exit(1);
  }
  console.log(`  Just Announced gate: ${want.size} call(s) head /results/ (artists recorded, results date in the last ${JUST_ANNOUNCED_DAYS} days); ${strokes} green results strokes, each on a date still to come or just announced; ${announcedCards} cards say "Results announced", each a call with results out or its results date passed`);
}

// === ANNOUNCED GATE: a name on a call is linked, and its page lists that call (owner's rule for every name on a call) ===
// Read from the written HTML: every announced name on a call page links to /artists/<slug>/, that page exists, and its
// cards are exactly the calls that announce the name.
{
  const errs = [];
  let links = 0;
  for (const c of data.calls) {
    if (!c.announced) continue;
    const page = fs.readFileSync(`${c.slug}/index.html`, 'utf8');
    for (const g of c.announced) for (const n of g.names) {
      const href = `/artists/${artistSlug(n)}/`;
      if (!page.includes(`<a href="${href}">${escapeHtml(n)}</a>`)) errs.push(`/${c.slug}/: "${n}" is not linked to ${href}`);
      else links++;
    }
  }
  for (const a of artistMap.values()) {
    const files = artistFiles.get(a.slug) || [];
    if (!files.length) { errs.push(`/artists/${a.slug}/ was not written`); continue; }
    const listed = new Set(files.flatMap(f => [...fs.readFileSync(f, 'utf8').matchAll(/<div class="call-card">\s*<h4 class="call-title"><a href="\/([^"]+)\/"/g)].map(m => m[1])));
    const want = new Set(a.calls.keys());
    if (listed.size !== want.size || [...want].some(s => !listed.has(s))) errs.push(`/artists/${a.slug}/ lists ${listed.size} calls, should list ${want.size}`);
  }
  if (errs.length) {
    console.error(`\nFATAL: ANNOUNCED ARTISTS — ${errs.length} problem(s):`);
    errs.slice(0, 20).forEach(e => console.error('  - ' + e));
    process.exit(1);
  }
  console.log(`  Announced gate: ${links} names on ${data.calls.filter(c => c.announced).length} call pages, each linked to an artist page that lists its call; ${artistMap.size} artist pages`);
}

// === HARD GATE: every count must equal what the pages it points to list ===
// The invariant the whole listing/index system exists to keep:
//   hero "M accepting submissions, K closed."  ==  the distinct calls across all of
//                                the listing's pages, M of them on its open pages
//   index row count          ==  what the listing's first page lists (listedCount)
// Checked against the HTML actually written to disk, so no code path can quietly
// go back to counting one set of calls and listing another.
{
  const errs = [];
  const listings = new Map(); // '/slug/' -> { total, open }
  const cardSlugs = html => [...html.matchAll(/<div class="call-card">\s*<h4 class="call-title"><a href="([^"]+)"/g)].map(m => m[1]);
  const heroStat = html => {
    const hero = html.match(/class="subtitle">([\s\S]*?)<\/h2>/);
    return hero ? readStatLine(hero[1]) : null;
  };
  const pagedFiles = new Set();
  const coverage = (label, files, expect) => {
    const seen = new Set();
    files.forEach(f => cardSlugs(fs.readFileSync(f, 'utf8')).forEach(h => seen.add(h)));
    if (seen.size !== expect) errs.push(`${label} should list ${expect} calls but its ${files.length} page(s) list ${seen.size}`);
  };

  // Pass 1a — every paged listing: its pages together list each call once, and
  // its open pages hold exactly the open ones.
  for (const [url, info] of pagedListings) {
    info.files.forEach(f => pagedFiles.add(f));
    let stat = heroStat(fs.readFileSync(info.files[0], 'utf8'));
    if (!stat && info.noHeroCounts) stat = { total: info.total, open: info.open };   // juror pages with counts switched off
    if (!stat) { errs.push(`${url} has no "M accepting submissions, K closed." line`); continue; }
    if (info.noHeroCounts && heroStat(fs.readFileSync(info.files[0], 'utf8'))) errs.push(`${url} prints a count line with counts switched off`);
    if (stat.total !== info.total || stat.open !== info.open) errs.push(`${url} says ${stat.open} accepting submissions, ${stat.total - stat.open} closed, but covers ${info.open} open of ${info.total}`);
    listings.set(url, info.allCalls ? { ...stat, allCalls: true } : stat);
    coverage(url, info.files, info.total);
    if (info.allCalls) {
      // One list in its own order (results months: results order) — every call once, checked by coverage() above.
      if (info.anyOrder) continue;
      // One list, open calls first: the first `open` cards are exactly the open calls, the rest exactly the past ones.
      const order = info.files.flatMap(f => cardSlugs(fs.readFileSync(f, 'utf8')));
      const openHrefs = new Set(data.calls.filter(isOpen).map(c => `/${c.slug}/`));
      const firstPast = order.findIndex(h => !openHrefs.has(h));
      const head = firstPast < 0 ? order.length : firstPast;
      if (head !== info.open || order.slice(head).some(h => openHrefs.has(h))) errs.push(`${url} should list its ${info.open} open calls first, then the past ones`);
    } else if (info.open) coverage(`${url} (open pages)`, info.files.filter(f => !f.startsWith(url.slice(1) + 'past/')), info.open);
  }

  // Pass 1b — any other page with a count line: hero total vs its own cards.
  for (const file of generatedFiles) {
    if (!file.endsWith('index.html') || pagedFiles.has(file)) continue;
    const html = fs.readFileSync(file, 'utf8');
    const stat = heroStat(html);
    if (!stat) continue; // not a listing page (detail pages carry prose subtitles)
    const url = '/' + file.replace(/index\.html$/, '');
    listings.set(url, stat);
    // /united-states/ lists STATES, not cards — its own rows are checked below.
    if (/<section class="calls-list" id="callsList">/.test(html)) {
      const cards = (html.match(/class="call-card"/g) || []).length;
      if (cards !== stat.total) errs.push(`${url} says "${stat.total} calls" but renders ${cards} cards`);
    }
  }

  // Pass 1c — home, archive and new cover every open / past / open call.
  const openTotal = data.calls.filter(isOpen).length;
  coverage('home (/, /page/N/)', homeFiles, openTotal);
  coverage('/archive/', archiveFiles, data.calls.length - openTotal);
  coverage('/results/', resultsFiles, resultsCalls.length);
  coverage('/new/', newFiles, openTotal);

  // Pass 2 — every index row: printed count vs what the target lists first (a page that lists every call on one list,
  // open first — a juror page — lists them all: its total).
  let rowsChecked = 0;
  for (const file of generatedFiles) {
    if (!file.endsWith('index.html')) continue;
    const html = fs.readFileSync(file, 'utf8');
    const rows = html.matchAll(/<a href="([^"]+)" class="index-item">[\s\S]*?<span class="index-item-count">(\d+)<\/span>/g);
    for (const [, href, printed] of rows) {
      if (!listings.has(href)) continue; // link to a hub page, not a listing
      rowsChecked++;
      const l = listings.get(href);
      const expected = l.allCalls ? l.total : listedCount(l);
      if (Number(printed) !== expected) {
        errs.push(`/${file.replace(/index\.html$/, '')} shows ${printed} for ${href}, but that page lists ${expected} first`);
      }
    }
  }

  if (errs.length) {
    console.error('\nFATAL: listing/index count mismatch — a number promises calls its page does not list:');
    errs.slice(0, 20).forEach(e => console.error(`  - ${e}`));
    if (errs.length > 20) console.error(`  …and ${errs.length - 20} more`);
    process.exit(1);
  }
  console.log(`  Count gate: ${listings.size} listings (${pagedFiles.size} paged files), ${rowsChecked} index rows — all counts match`);
}

// === JURY GATE (as a reader sees it) — read back from the HTML on disk, every call page and every juror page ===
{
  const errs = [];
  const decode = h => h.replace(/<[^>]+>/g, '').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&middot;/g, '·').replace(/&amp;/g, '&');
  const unesc = h => h.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const cardHrefs = html => [...html.matchAll(/<div class="call-card">\s*<h4 class="call-title"><a href="([^"]+)"/g)].map(m => m[1]);
  let lines = 0, links = 0;
  for (const c of data.calls) {
    const f = `${c.slug}/index.html`;
    if (!generatedFiles.has(f)) continue;
    const html = fs.readFileSync(f, 'utf8');
    // The label "Jury" links to /jury/ (owner 2026-11-26, as the juror pages' breadcrumb does); the names follow ": ".
    const m = html.match(/<p class="call-detail-description"><a href="\/jury\/">Jury<\/a>: ([\s\S]*?)<\/p>/);
    const want = Array.isArray(c.jury) && c.jury.length;
    if (!want) { if (m) errs.push(`G7a ${c.slug}: prints a Jury line but has no jury`); continue; }
    if (!m) { errs.push(`G7a ${c.slug}: Jury line missing`); continue; }
    lines++;
    // G7a: the words a reader reads are exactly the jury as written, as before this feature
    if (decode(m[1]) !== c.jury.join(' · ')) errs.push(`G7a ${c.slug}: the Jury line reads "${decode(m[1]).slice(0, 80)}" — not the jury as written`);
    // G7b: the links are exactly the linked people, in order, each on the name the call prints, to that person's page
    const got = [...m[1].matchAll(/<a href="([^"]+)"(?: title="([^"]*)")?>([^<]*)<\/a>/g)].map(x => `${x[1]}|${unesc(x[2] || '')}|${unesc(x[3])}`);
    const exp = [];
    c.jury.forEach((t, i) => { const p = juryById.get((c.juryPeople || [])[i]); if (!p) return; const sp = juryNameSpan(t, p.names); exp.push(`/jury/${p.slug}/|${p.distinguish ? juryLabel(p) : ''}|${t.slice(sp.start, sp.end)}`); });
    links += got.length;
    if (got.join('\n') !== exp.join('\n')) errs.push(`G7b ${c.slug}: links ${JSON.stringify(got)} but the jury links ${JSON.stringify(exp)}`);
  }
  // G7c: a juror page lists exactly the calls that link to the person — the same set, not only the same number
  const titles = new Map();
  for (const p of juryData.people) {
    const info = pagedListings.get(`/jury/${p.slug}/`);
    if (!info) { errs.push(`G7c /jury/${p.slug}/ was not written`); continue; }
    const listed = new Set(info.files.flatMap(f => cardHrefs(fs.readFileSync(f, 'utf8'))));
    const linking = new Set(juryCalls.get(p.id).map(c => `/${c.slug}/`));
    const extra = [...listed].filter(h => !linking.has(h)), missing = [...linking].filter(h => !listed.has(h));
    if (extra.length || missing.length) errs.push(`G7c /jury/${p.slug}/ lists ${extra.length} call(s) that do not name ${p.id} (${extra.slice(0, 3).join(' ')}) and misses ${missing.length} (${missing.slice(0, 3).join(' ')})`);
    // G6: no two juror pages carry one title
    const t = (fs.readFileSync(info.files[0], 'utf8').match(/<title>([^<]*)<\/title>/) || [])[1];
    if (titles.has(t)) errs.push(`G6 /jury/${p.slug}/ and ${titles.get(t)} share the title "${t}"`);
    titles.set(t, `/jury/${p.slug}/`);
  }
  // G7d: nothing under /jury/ but the index, the people's pages and (switch) their old addresses
  if (fs.existsSync('jury')) for (const d of fs.readdirSync('jury')) {
    if (d === 'index.html' && generatedFiles.has('jury/index.html')) continue;
    if (!jurySlugsWritten.has(d)) errs.push(`G7d jury/${d} is no person's page`);
  }
  // G7e: the /jury/ index lists every person once, each row to that person's page (old addresses are not listed)
  {
    const idx = generatedFiles.has('jury/index.html') ? fs.readFileSync('jury/index.html', 'utf8') : '';   // this build's, not a file left on disk
    const rows = [...idx.matchAll(/<a href="(\/jury\/[^"]+\/)" class="index-item">/g)].map(m => m[1]);
    const want = new Set(juryData.people.map(p => `/jury/${p.slug}/`));
    const seen = new Set(), twice = rows.filter(h => seen.has(h) || !seen.add(h));
    const extra = [...seen].filter(h => !want.has(h)), missing = [...want].filter(h => !seen.has(h));
    if (!idx) errs.push('G7e /jury/ index was not written');
    else if (twice.length || extra.length || missing.length) errs.push(`G7e /jury/ lists ${rows.length} rows for ${want.size} people: ${missing.length} missing (${missing.slice(0, 3).join(' ')}), ${extra.length} not a person (${extra.slice(0, 3).join(' ')}), ${twice.length} twice (${twice.slice(0, 3).join(' ')})`);
  }
  // G12 the subtitle (brief AC): every organiser and title it names comes from the person's own linked entries. Read back
  // from each juror page, with the meta description carrying the same words. A generated sentence holds nothing but the
  // person's organisers, titles, their years and the joining words; a written summary names no organiser in "Juror for …"
  // but the person's own, and no other organiser of the site that the person's entries do not name; neither says "is".
  const reEsc = x => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const siteOrgs = [...new Set(data.calls.map(c => c.org).filter(o => o && o.length >= 4))].map(o => [o, new RegExp(`(?:^|[^\\p{L}\\p{N}])${reEsc(o)}(?:$|[^\\p{L}\\p{N}])`, 'u')]);
  const strip = (t, pieces) => [...new Set(pieces.filter(Boolean))].sort((a, b) => b.length - a.length).reduce((r, x) => r.split(x).join(' '), t);
  let written = 0, generated = 0;
  for (const p of juryData.people) {
    const info = pagedListings.get(`/jury/${p.slug}/`);
    if (!info) continue;
    const html = fs.readFileSync(info.files[0], 'utf8');
    const sub = decode((html.match(/<h2 class="subtitle">([\s\S]*?)<\/h2>/) || [])[1] || '');
    const meta = unesc((html.match(/<meta name="description" content="([^"]*)">/) || [])[1] || '');
    const at = `G12 /jury/${p.slug}/`;
    if (sub !== meta) errs.push(`${at}: the meta description "${meta.slice(0, 60)}" is not the subtitle "${sub.slice(0, 60)}"`);
    if (!sub.startsWith('Juror for ')) { errs.push(`${at}: the subtitle "${sub.slice(0, 60)}" does not start "Juror for "`); continue; }
    if (/\b(?:is|works as)\b/.test(sub)) errs.push(`${at}: "${sub.slice(0, 80)}" says what the person is — a title is "listed as", for that call`);
    const es = juryEntries(p), orgs = [...new Set(es.map(e => e.org))];
    if (typeof p.summary === 'string' && sub === p.summary) {
      written++;
      if (juryStale.includes(p.id)) errs.push(`${at}: shows a STALE summary (written for other calls than the person's)`);
      const cut = sub.search(/, listed as |\. Listed as |\.$/);
      const left = strip(sub.slice(10, cut < 0 ? undefined : cut), orgs).replace(/\b(?:two|three|four|five|six|seven|eight|nine|ten|\d+) other organizers\b/g, ' ').replace(/\bthe\b|\band\b|,/g, ' ').trim();
      if (left) errs.push(`${at}: the summary names "${left}" among the organisers — not one of ${p.id}'s (${orgs.join(', ')})`);
      const held = es.map(e => e.entry).join(' | ');
      // another organiser's name inside one of the person's own ("The Image Flow" in "The Image Flow / Praxis Gallery") is not another organiser
      const own = strip(sub, orgs);
      siteOrgs.forEach(([o, re]) => { if (!orgs.includes(o) && own.includes(o) && re.test(own) && !held.includes(o)) errs.push(`${at}: the summary names the organiser "${o}" — not one of ${p.id}'s, and not in their entries`); });
    } else {
      generated++;
      const years = new Set(es.map(e => e.year).filter(Boolean));
      const left = strip(sub.slice(10), [...orgs, ...es.map(e => e.role)])
        .replace(/\((\d{4})\)/g, (m, y) => years.has(y) ? ' ' : m)
        .replace(/\b(?:\d+|one|two|three|four|five|six|seven|eight|nine) other (?:organizers?|titles?)\b/g, ' ').replace(/\blisted\b|\bunder\b|\bas\b|\band\b|[,.]/g, ' ').trim();
      if (left) errs.push(`${at}: "${left.slice(0, 60)}" in the subtitle is no organiser, title or year of ${p.id}'s linked entries`);
      if (es.length === 1 && /, listed as /.test(sub) && !JURY_JOB_RE.test(es[0].role)) errs.push(`${at}: "listed as ${es[0].role}" — on one call, a role with no job word is no title`);
    }
  }
  // G9: the private store never shows on a page
  for (const f of generatedFiles) if (f.startsWith('jury/') || f.startsWith('legal/')) { const h = fs.readFileSync(f, 'utf8'); if (/\/Volumes\/|evidence\.tsv|scripts\/jury/.test(h)) errs.push(`G9 ${f} shows the private store`); }
  if (errs.length) {
    console.error(`\nFATAL: JURY (pages) — ${errs.length} problem(s):`);
    errs.slice(0, 30).forEach(e => console.error('  - ' + e));
    if (errs.length > 30) console.error(`  …and ${errs.length - 30} more`);
    process.exit(1);
  }
  console.log(`  Jury pages gate: ${lines} Jury lines read back exactly, ${links} links each to the right person, ${juryData.people.length} juror pages list exactly their calls; subtitles from their own entries: ${written} written, ${generated} generated (${juryStale.length} STALE)`);
}

// === LETTERS GATE — the A, B, C headings as a reader sees them on /organizations/ and /jury/: one heading per letter,
// "0–9" first then A–Z, every row under its own letter's heading; and every letter on /browse/ lands on an id on its page.
{
  const errs = [];
  const unesc = h => h.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const rank = l => l === '0-9' ? 0 : l.charCodeAt(0);
  let heads = 0, rows = 0, links = 0;
  for (const f of ['organizations/index.html', 'jury/index.html']) {
    const html = fs.readFileSync(f, 'utf8');
    let cur = null;
    for (const m of html.matchAll(/<h3 class="section-header" id="([^"]*)">([^<]*)<\/h3>|<span class="index-item-name">([^<]*)<\/span>/g)) {
      if (m[1] !== undefined) {
        const l = m[1] === '0-9' ? '0-9' : m[1].toUpperCase();
        if (m[2] !== letterText(l)) errs.push(`${f}: heading id="${m[1]}" reads "${m[2]}"`);
        if (cur !== null && rank(l) <= rank(cur)) errs.push(`${f}: heading ${m[2]} after ${letterText(cur)}`);
        cur = l; heads++;
      } else {
        rows++;
        const l = indexLetter(unesc(m[3]));
        if (l !== cur) errs.push(`${f}: "${unesc(m[3])}" is under ${cur === null ? 'no heading' : letterText(cur)}, not ${letterText(l)}`);
      }
    }
  }
  const browse = fs.readFileSync('browse/index.html', 'utf8');
  for (const p of browse.match(/<p class="browse-letters">[\s\S]*?<\/p>/g) || []) {
    const order = [...p.matchAll(/#([^"]+)">/g)].map(m => m[1] === '0-9' ? '0-9' : m[1].toUpperCase());
    order.forEach((l, i) => { if (i && rank(l) <= rank(order[i - 1])) errs.push(`/browse/ letter ${letterText(l)} after ${letterText(order[i - 1])} — "0–9" first, then A–Z, as the headings on the page`); });
    for (const [, page, id] of p.matchAll(/<a href="(\/[^"#]*)#([^"]+)">/g)) {
      links++;
      const f = page.slice(1) + 'index.html';
      if (!fs.existsSync(f) || !fs.readFileSync(f, 'utf8').includes(` id="${id}"`)) errs.push(`/browse/ letter ${page}#${id} lands on no id`);
    }
  }
  for (const m of browse.matchAll(/<span class="tag-front">[^<]*<\/span><span class="tag-back">(?!&nbsp;)([^<]*)/g))
    errs.push(`/browse/ "${m[1]}" is printed against the word before it — the back half of a long name starts with a no-break space`);
  if (errs.length) {
    console.error(`\nFATAL: LETTERS — ${errs.length} problem(s):`);
    errs.slice(0, 20).forEach(e => console.error('  - ' + e));
    process.exit(1);
  }
  console.log(`  Letters gate: ${heads} letter headings over ${rows} rows on /organizations/ and /jury/, ${links} Browse letters land on their ids`);
}

// === MENU GATE — every page with the site menu lists it in the one order, in the desktop row and in the phone sheet.
{
  const bad = [];
  let withMenu = 0;
  const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    if (e.name.startsWith('.') || (d === '.' && ['scripts', 'node_modules'].includes(e.name))) continue;
    const fp = d === '.' ? e.name : path.join(d, e.name);
    if (e.isDirectory()) walk(fp);
    else if (e.name.endsWith('.html')) {
      const h = fs.readFileSync(fp, 'utf8');
      if (!h.includes('data-nav="results"')) continue;
      withMenu++;
      const desk = (h.match(/<nav>\s*<a href="\/" class="nav-link"[\s\S]*?<\/nav>/) || [''])[0];
      const phone = (h.match(/<div class="mobile-nav"[\s\S]*?<\/div>/) || [''])[0];
      const order = x => [...x.matchAll(/data-nav="([a-z]+)"/g)].map(m => m[1]).join(' ');
      if (order(desk) !== NAV_ORDER || order(phone) !== NAV_ORDER) bad.push(fp + ' (' + order(desk) + ' / ' + order(phone) + ')');
    }
  } };
  walk('.');
  if (bad.length) {
    console.error(`\nFATAL: MENU — ${bad.length} page(s) do not list the menu as ${NAV_ORDER}:`);
    bad.slice(0, 20).forEach(f => console.error('  - ' + f));
    process.exit(1);
  }
  console.log(`  Menu gate: ${withMenu} pages, one menu order (${NAV_ORDER})`);
}

// === FOOTER GATE — every page with a footer, built or hand-made (index.html, 404.html, organizations/index.html),
// carries the one footer: Archive · About · Legal · RSS · Submit (owner 2026-11-26 16:02), and the one copyright line with
// the credit (2026-11-28), and no disclaimer line (2026-11-30). Redirect stubs have none.
{
  const bad = [];
  let withFooter = 0;
  const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    if (e.name.startsWith('.') || (d === '.' && ['scripts', 'node_modules'].includes(e.name))) continue;
    const fp = d === '.' ? e.name : path.join(d, e.name);
    if (e.isDirectory()) walk(fp);
    else if (e.name.endsWith('.html')) {
      const h = fs.readFileSync(fp, 'utf8');
      if (!h.includes('class="footer-links"')) continue;
      withFooter++;
      const navs = h.match(/<nav class="footer-links"[\s\S]*?<\/nav>/g) || [];
      const copies = h.match(/<p class="footer-copy">[\s\S]*?<\/p>/g) || [];
      // No disclaimer line on any page (owner, 2026-11-30: "remove"; notice sentences, 2026-11-26).
      if (navs.length !== 1 || navs[0] !== FOOTER_LINKS || copies.length !== 1 || copies[0] !== FOOTER_COPY || h.includes('class="disclaimer"')) bad.push(fp);
    }
  } };
  walk('.');
  if (bad.length) {
    console.error(`\nFATAL: FOOTER — ${bad.length} page(s) do not carry the site footer (${FOOTER_LINKS.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()}):`);
    bad.slice(0, 20).forEach(f => console.error('  - ' + f));
    process.exit(1);
  }
  console.log(`  Footer gate: ${withFooter} pages, one footer`);
}

// === PRIVACY GATE (owner, 2026-11-25: "none private info is public... that the rule") ===
// Runs on every build, every call, after every file is written:
//  1. no email address in any job note (verifyNote) — they are internal and data.json is public;
//  2. no address from the private store (scripts/outreach/contacts.json, outreach-log.json) in any file the site
//     publishes, unless the organizer publishes it for artists in that call's description or prose.
(() => {
  const EM = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
  const bad = [];
  for (const c of data.calls) if (c.verifyNote && String(c.verifyNote).match(EM)) bad.push(`${c.slug}: verifyNote holds an email address — write [address]`);
  // The job machine's own address in a note (2026-11-27: "naming our egress IP 146.70…" in 13 public notes) — write [ip].
  // An organiser's server address ("neslist.is resolves to …") is public and allowed.
  const OUR_IP = /(egress|our (?:own )?(?:IP|address)|this machine|the job machine|my IP|from this Mac)[^\n]{0,80}?\b(?:\d{1,3}\.){3}\d{1,3}\b|\b(?:\d{1,3}\.){3}\d{1,3}\b[^\n]{0,40}?(?:egress|our IP)/i;
  for (const c of data.calls) if (c.verifyNote && OUR_IP.test(String(c.verifyNote))) bad.push(`${c.slug}: verifyNote names the job machine's IP address — write [ip]`);
  // Public text never names a private file or carries a redaction placeholder (2026-11-27: a description read "by email
  // to [email in contacts.json]"): the artist loses the address and the page names the private store.
  // "scripts/" only bare (our private folder), not inside an organiser's URL ("…/scripts/apply.php", "javascripts/").
  const PRIVATE_REF = /\[(?:email|address|ip)\b[^\]]*\]|contacts\.json|outreach-log|evidence\.tsv|verify-state\.json|(?<![\w.\/-])scripts\//i;
  const JOB_VOICE = /\bre-measured\b|\bconsecutive pass(?:es)?\b|\bfetch rungs?\b|\bHTTP [1-5]\d\d\b|\b(?:resultsDate|submitUrl|verifyNote|juryPeople|orgInTitle|dateAdded)\b/i;
  const PUBLIC_FIELDS = ['title', 'org', 'summary', 'description', 'requirements', 'prize', 'location', 'fee', 'additionalFees', 'ai', 'submitVia'];
  for (const c of data.calls) {
    const texts = [...PUBLIC_FIELDS.map(f => c[f]), ...(Array.isArray(c.prose) ? c.prose : []), ...(Array.isArray(c.jury) ? c.jury : [])];
    if (texts.some(t => typeof t === 'string' && PRIVATE_REF.test(t))) bad.push(`${c.slug}: a public field names a private file or holds a placeholder ([email…], contacts.json, scripts/…) — write the organiser's published words`);
    // The job's own working notes in public text (2026-11-27: "RE-MEASURED … THE FIFTH CONSECUTIVE PASS", "returns
    // HTTP 404", "resultsDate is an explicit null"): only terms that are never anything else.
    const voice = texts.map(t => typeof t === 'string' && t.match(JOB_VOICE)).find(Boolean);
    if (voice) bad.push(`${c.slug}: public text says "${voice[0]}" — that is the job's own note; write what it means for the artist (TONE.md)`);
  }
  const priv = new Set();
  for (const f of ['scripts/outreach/contacts.json', 'scripts/outreach/outreach-log.json']) {
    if (fs.existsSync(f)) for (const m of fs.readFileSync(f, 'utf8').matchAll(EM)) priv.add(m[0].toLowerCase());
  }
  const published = new Set();
  for (const c of data.calls) for (const t of [c.description, ...(Array.isArray(c.prose) ? c.prose : [])]) {
    if (t) for (const m of String(t).matchAll(EM)) published.add(m[0].toLowerCase());
  }
  const skip = new Set(['.git', 'scripts', 'node_modules', '.scratch', '.wrangler']);
  // Every file git would commit, except binaries (2026-11-27, R4: .claude/ and any .tsv, .py or .log was never read).
  const BINARY = /\.(png|jpe?g|gif|webp|ico|svgz|woff2?|ttf|otf|pdf|zip|gz|mp4|mov|webm)$/i;
  const PUB = { test: p => !BINARY.test(p) };
  const scan = p => {
    const s = fs.readFileSync(p, 'utf8');
    if (s.includes('@')) for (const m of s.matchAll(EM)) { const a = m[0].toLowerCase(); if (priv.has(a) && !published.has(a)) { bad.push(`${p}: a private contact address`); break; } }
  };
  const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    if (skip.has(e.name)) continue;
    const p = d === '.' ? e.name : d + '/' + e.name;
    if (e.isDirectory()) walk(p);
    else if (PUB.test(e.name)) scan(p);
  } };
  // What can be published = what git would commit: tracked files plus new files .gitignore does not exclude. Git-ignored
  // local files (logs/, scripts/, …) never leave this machine, so they are not scanned (2026-11-26: logs/ of old job runs
  // stopped a build although nothing in them can reach the public repo). Without git, every file is scanned as before.
  let files = null;
  try { files = require('child_process').execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { encoding: 'utf8', maxBuffer: 1 << 28 }).split('\0').filter(Boolean); } catch (e) { files = null; }
  if (priv.size) {
    if (files) files.filter(p => PUB.test(p) && !skip.has(p.split('/')[0]) && fs.existsSync(p)).forEach(scan);
    else walk('.');
  }
  if (bad.length) {
    console.error(`FATAL: PRIVACY — ${bad.length} place(s) would publish private information (addresses not printed):`);
    bad.slice(0, 30).forEach(b => console.error('  - ' + b));
    process.exit(1);
  }
  console.log(priv.size
    ? `  Privacy gate: no address in job notes; 0 private addresses in published files (${priv.size} private, ${published.size} published by organizers)`
    : `  Privacy gate: no address in job notes; private-address check SKIPPED (no scripts/outreach store on this machine)`);
})();

console.log(`Generated ${generated} pages, skipped ${skipped}, sitemap has ${allUrls.length} URLs`);
