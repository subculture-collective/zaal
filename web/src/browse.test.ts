import assert from "node:assert/strict";
import { test } from "node:test";
import {
  browsePage,
  type Filters,
  filterChannels,
  filterOptions,
  hasFilters,
  languageName,
  languageOptions,
  noFilters,
  parseFilters,
  parseSort,
  sortChannels,
} from "./browse.ts";

const channels = [
  { broadcast: "a.hang", viewers: 1, started_at: "2026-12-08T10:00:00Z" },
  { broadcast: "b.hang", viewers: 5, started_at: "2026-12-08T08:00:00Z" },
  { broadcast: "c.hang", viewers: 5, started_at: "2026-12-08T12:00:00Z" },
  { broadcast: "d.hang", viewers: 0 },
];

test("the sort is read back, and an unknown one is viewers", () => {
  assert.equal(parseSort("?sort=recent"), "recent");
  assert.equal(parseSort("?sort=viewers-low"), "viewers-low");
  assert.equal(parseSort("?sort=nope"), "viewers");
  assert.equal(parseSort(""), "viewers");
});

test("the viewers sort is left out of the address", () => {
  assert.equal(browsePage("viewers"), "/directory.html");
  assert.equal(browsePage("recent"), "/directory.html?sort=recent");
  assert.equal(browsePage("viewers-low"), "/directory.html?sort=viewers-low");
});

test("sorts by viewers with ties by name, or newest first", () => {
  const names = (sort: "viewers" | "viewers-low" | "recent") =>
    sortChannels(channels, sort).map((c) => c.broadcast);
  assert.deepEqual(names("viewers"), ["b.hang", "c.hang", "a.hang", "d.hang"]);
  // Low to high keeps ties by name, so b and c stay in that order.
  assert.deepEqual(names("viewers-low"), ["d.hang", "a.hang", "b.hang", "c.hang"]);
  // A channel with no start time goes last.
  assert.deepEqual(names("recent"), ["c.hang", "a.hang", "b.hang", "d.hang"]);
  // The list given is left as it was.
  assert.equal(channels[0]?.broadcast, "a.hang");
});

test("the filters are read back, and an unknown mature value is any", () => {
  assert.deepEqual(parseFilters("?lang=EN&tag=PB&mature=only"), {
    lang: "en",
    tag: "pb",
    mature: "only",
  });
  assert.deepEqual(parseFilters("?mature=nope"), noFilters);
  assert.deepEqual(parseFilters(""), noFilters);
});

test("the address keeps the sort and filters, leaving out the defaults", () => {
  assert.equal(browsePage("viewers", noFilters), "/directory.html");
  assert.equal(
    browsePage("recent", { lang: "en", tag: "pb", mature: "hide" }),
    "/directory.html?sort=recent&lang=en&tag=pb&mature=hide",
  );
});

test("channels are narrowed by language, tag and mature, without case", () => {
  const list = [
    { broadcast: "a", language: "en", tags: ["PB"], mature: false },
    { broadcast: "b", language: "de", tags: ["pb", "Race"], mature: true },
    { broadcast: "c" },
  ];
  const names = (f: Partial<Filters>) =>
    filterChannels(list, { ...noFilters, ...f }).map((c) => c.broadcast);
  assert.deepEqual(names({}), ["a", "b", "c"]);
  assert.deepEqual(names({ lang: "de" }), ["b"]);
  assert.deepEqual(names({ tag: "pb" }), ["a", "b"]);
  assert.deepEqual(names({ tag: "pb", lang: "en" }), ["a"]);
  assert.deepEqual(names({ mature: "only" }), ["b"]);
  assert.deepEqual(names({ mature: "hide" }), ["a", "c"]);
});

test("the options are the channels' languages and tags, plus a chosen one", () => {
  const list = [{ language: "EN", tags: ["Race", "PB"] }, { tags: ["pb"] }];
  assert.deepEqual(filterOptions(list, { ...noFilters, lang: "fr" }), {
    languages: ["en", "fr"],
    tags: ["pb", "race"],
  });
});

test("whether a filter is set", () => {
  assert.equal(hasFilters(noFilters), false);
  assert.equal(hasFilters({ ...noFilters, lang: "en" }), true);
  assert.equal(hasFilters({ ...noFilters, tag: "pb" }), true);
  assert.equal(hasFilters({ ...noFilters, mature: "hide" }), true);
});

const english = {
  of: (code: string) => ({ en: "English", de: "German", fr: "French" })[code],
};

test("a language is named, and its code stands in when it has no name", () => {
  assert.equal(languageName("de", english), "German");
  assert.equal(languageName("xx", english), "xx");
  assert.equal(languageName("de"), "de");
  assert.equal(
    languageName("de", {
      of: () => {
        throw new RangeError("invalid language");
      },
    }),
    "de",
  );
});

test("languages are listed by name, keeping the code", () => {
  assert.deepEqual(languageOptions(["fr", "en", "de", "xx"], english), [
    { code: "en", name: "English" },
    { code: "fr", name: "French" },
    { code: "de", name: "German" },
    { code: "xx", name: "xx" },
  ]);
  assert.deepEqual(languageOptions(["fr", "en"]), [
    { code: "en", name: "en" },
    { code: "fr", name: "fr" },
  ]);
});
