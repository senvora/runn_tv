// ============================================================
// RUNNTV GENERATOR
// ============================================================

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

// ============================================================
// CONFIGURATION
// ============================================================

const API_BASE = process.env.RUNNTV_JSON_URL?.replace(/\/+$/, "");

if (!API_BASE) {
  throw new Error(
    "RUNNTV_JSON_URL secret/environment variable is missing"
  );
}

// ============================================================
// JSON CATEGORIES
// ============================================================

const CATEGORIES = [
  {
    name: "Entertainment",
    endpoint: "entertainment.json"
  },
  {
    name: "Movies",
    endpoint: "movies.json"
  },
  {
    name: "Kids",
    endpoint: "kids.json"
  },
  {
    name: "News & Opinion",
    endpoint: "news-opinion.json"
  },
  {
    name: "Music",
    endpoint: "music.json"
  },
  {
    name: "Sports",
    endpoint: "sports.json"
  },
  {
    name: "Devotional",
    endpoint: "devotional.json"
  },
  {
    name: "Lifestyle",
    endpoint: "lifestyle.json"
  }
];

// Category order is also playlist group order.
const GROUP_ORDER = CATEGORIES.map(category => category.name);

// ============================================================
// OUTPUT PATHS
// ============================================================

const OUTPUT_EPG = "epg/runntv.xml.gz";
const OUTPUT_M3U = "playlist/runntv.m3u";

const EPG_URL =
  "https://github.com/senvora/runn_tv/raw/main/epg/runntv.xml.gz";

const LOGO_BASE_URL =
  "https://dnuk7lvye3m03.cloudfront.net";

// ============================================================
// PLAYLIST HEADERS
// ============================================================

const PLAYLIST_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36";

const ORIGIN = "https://runn.tv";
const REFERER = "https://runn.tv/";

// ============================================================
// MAIN
// ============================================================

async function main() {
  console.log("======================================");
  console.log("RUNNTV GENERATOR");
  console.log("======================================");

  console.log("\nFetching RUNNTV JSON categories...");
  console.log("API:", API_BASE);
  console.log("Total categories:", CATEGORIES.length);

  // ----------------------------------------------------------
  // FETCH ALL CATEGORIES CONCURRENTLY
  // ----------------------------------------------------------

  const results = await Promise.allSettled(
    CATEGORIES.map(category => fetchCategory(category))
  );

  const allChannels = [];
  const failedCategories = [];

  for (let i = 0; i < results.length; i++) {
    const result = results[i];
    const category = CATEGORIES[i];

    if (result.status === "fulfilled") {
      console.log(
        `${category.name}: ${result.value.length} channels`
      );

      allChannels.push(...result.value);
    } else {
      console.error(
        `${category.name} failed: ${
          result.reason?.message || result.reason
        }`
      );

      failedCategories.push(category.name);
    }
  }

  if (failedCategories.length > 0) {
    throw new Error(
      `Aborting: ${failedCategories.length} categories failed: ${failedCategories.join(", ")}`
    );
  }  

  console.log(
    "\nTotal channels before merging:",
    allChannels.length
  );

  // Do not generate incomplete files if every endpoint failed.
  if (allChannels.length === 0) {
    throw new Error(
      "No channels fetched. Aborting generation."
    );
  }

  // ----------------------------------------------------------
  // MERGE CHANNELS
  // ----------------------------------------------------------

  const mergedChannels = mergeChannels(allChannels);

  console.log(
    "Total channels after merging:",
    mergedChannels.length
  );

  // ----------------------------------------------------------
  // GENERATE EPG
  // ----------------------------------------------------------

  const epg = generateEPG(mergedChannels);

  writeGzip(OUTPUT_EPG, epg);

  console.log(`Generated EPG: ${OUTPUT_EPG}`);

  // ----------------------------------------------------------
  // GENERATE PLAYLIST
  // ----------------------------------------------------------

  const playlist = generatePlaylist(mergedChannels);

  writeFile(OUTPUT_M3U, playlist);

  console.log(`Generated playlist: ${OUTPUT_M3U}`);

  // ----------------------------------------------------------
  // SUMMARY
  // ----------------------------------------------------------

  const scheduleCount = mergedChannels.reduce(
    (total, channel) =>
      total +
      (Array.isArray(channel.schedules)
        ? channel.schedules.length
        : 0),
    0
  );

  const groupCounts = {};

  for (const channel of mergedChannels) {
    const group = getGroup(channel);

    groupCounts[group] = (groupCounts[group] || 0) + 1;
  }

  console.log("\n======================================");
  console.log("GENERATION COMPLETED");
  console.log("======================================");

  console.log("Categories:", CATEGORIES.length);

  console.log(
    "Successful categories:",
    CATEGORIES.length - failedCategories.length
  );

  console.log(
    "Failed categories:",
    failedCategories.length
  );

  console.log("Channels:", mergedChannels.length);
  console.log("Schedules:", scheduleCount);

  console.log("\nGROUP SUMMARY:");

  for (const [group, count] of Object.entries(groupCounts)) {
    console.log(`${group}: ${count}`);
  }

  if (failedCategories.length) {
    console.log(
      "\nFailed categories:",
      failedCategories.join(", ")
    );
  }
}

// ============================================================
// FETCH CATEGORY JSON
// ============================================================

async function fetchCategory(category) {
  const url = `${API_BASE}/${category.endpoint}`;

  console.log(`\nFetching ${category.name}: ${url}`);

  const response = await fetch(url, {
    method: "GET",
    headers: {
      Accept: "application/json"
    }
  });

  if (!response.ok) {
    throw new Error(
      `${category.name}: HTTP ${response.status}`
    );
  }

  const text = await response.text();

  if (!text || !text.trim()) {
    throw new Error(
      `${category.name}: Empty response`
    );
  }

  console.log(
    `${category.name}: Received ${Buffer.byteLength(text)} bytes`
  );

  let channels;

  try {
    channels = JSON.parse(text);
  } catch (error) {
    throw new Error(
      `${category.name}: Invalid JSON - ${error.message}`
    );
  }

  if (!Array.isArray(channels)) {
    throw new Error(
      `${category.name}: Expected a JSON array`
    );
  }

  // Normalize channels and assign their JSON category.
  return channels
    .filter(channel => {
      return (
        channel &&
        typeof channel === "object" &&
        channel.active !== false
      );
    })
    .map(channel => normalizeChannel(channel, category.name));
}

// ============================================================
// NORMALIZE CHANNEL
// ============================================================

function normalizeChannel(channel, categoryName) {
  if (!channel || typeof channel !== "object") {
    return channel;
  }

  // Category comes from the JSON endpoint.
  // It is not determined by channelCode.
  channel.categoryName = categoryName;

  let schedules = channel.schedules;

  if (
    schedules &&
    !Array.isArray(schedules) &&
    schedules.schedules !== undefined
  ) {
    schedules = schedules.schedules;
  }

  if (
    schedules === null ||
    schedules === undefined
  ) {
    schedules = [];
  }

  if (!Array.isArray(schedules)) {
    schedules = [schedules];
  }

  channel.schedules = schedules
    .filter(schedule => {
      return schedule && typeof schedule === "object";
    })
    .map(normalizeSchedule);

  return channel;
}

// ============================================================
// NORMALIZE SCHEDULE
// ============================================================

function normalizeSchedule(schedule) {
  if (!schedule || typeof schedule !== "object") {
    return schedule;
  }

  const fields = [
    "startTime",
    "startTimeEpoch",
    "endTime",
    "endTimeEpoch",
    "durationSeconds"
  ];

  for (const field of fields) {
    if (
      schedule[field] !== undefined &&
      schedule[field] !== null &&
      schedule[field] !== ""
    ) {
      const value = Number(schedule[field]);

      if (Number.isFinite(value)) {
        schedule[field] = value;
      }
    }
  }

  return schedule;
}

// ============================================================
// MERGE CHANNELS
// ============================================================

function mergeChannels(channels) {
  const merged = [];
  const channelMap = new Map();

  for (const channel of channels) {
    const key =
      channel.id ??
      channel.channelCode ??
      channel.channelId;

    if (
      key === undefined ||
      key === null ||
      key === ""
    ) {
      merged.push(channel);
      continue;
    }

    const channelKey = String(key);

    if (!channelMap.has(channelKey)) {
      channelMap.set(channelKey, channel);
      merged.push(channel);
    } else {
      const existing = channelMap.get(channelKey);

      // Merge schedules without replacing the original
      // category assigned by the first matching endpoint.
      existing.schedules = mergeSchedules(
        existing.schedules,
        channel.schedules
      );
    }
  }

  return merged;
}

// ============================================================
// MERGE SCHEDULES
// ============================================================

function mergeSchedules(first, second) {
  const schedules = [
    ...(Array.isArray(first) ? first : []),
    ...(Array.isArray(second) ? second : [])
  ];

  const unique = new Map();

  for (const schedule of schedules) {
    if (!schedule || typeof schedule !== "object") {
      continue;
    }

    const key = [
      schedule.id ?? "",
      schedule.startTimeEpoch ?? schedule.startTime ?? "",
      schedule.endTimeEpoch ?? schedule.endTime ?? "",
      schedule.programName ?? schedule.title ?? schedule.name ?? ""
    ].join("|");

    unique.set(key, schedule);
  }

  return Array.from(unique.values());
}

// ============================================================
// CHANNEL HELPERS
// ============================================================

function clean(value) {
  if (value === undefined || value === null) {
    return "";
  }

  if (typeof value === "object") {
    if (value["#text"] !== undefined) {
      return String(value["#text"]).trim();
    }

    return "";
  }

  return String(value).trim();
}

// ============================================================
// CHANNEL NAME
// ============================================================

function getChannelName(channel) {
  return (
    clean(channel.title) ||
    clean(channel.channelName) ||
    clean(channel.schedules?.[0]?.channelName) ||
    clean(channel.channelCode) ||
    String(channel.id || "Unknown")
  );
}

// ============================================================
// CHANNEL CODE
// ============================================================

function getChannelCode(channel) {
  return clean(channel.channelCode);
}

// ============================================================
// GROUP
// ============================================================

function getGroup(channel) {
  // Use the category assigned from the JSON endpoint.
  return clean(channel.categoryName) || "Undefined";
}

// ============================================================
// LOGO
// ============================================================

function getLogo(channel) {
  const logo = channel.images?.logo;

  if (!logo) {
    return "";
  }

  const logoPath =
    clean(logo.web) ||
    clean(logo.mobile) ||
    clean(logo.tv) ||
    clean(logo.partner) ||
    "";

  if (!logoPath) {
    return "";
  }

  // Keep existing absolute URLs unchanged.
  if (/^https?:\/\//i.test(logoPath)) {
    return logoPath;
  }

  // Use channel-specific base source location.
  const base =
    clean(channel.baseSourceLocation) ||
    LOGO_BASE_URL;

  return `${base.replace(/\/+$/, "")}/${logoPath.replace(/^\/+/, "")}`;
}

// ============================================================
// TIME HELPERS
// ============================================================

function getTimestamp(value) {
  if (
    value === undefined ||
    value === null ||
    value === ""
  ) {
    return null;
  }

  const number = Number(value);

  if (Number.isFinite(number)) {
    // Convert seconds to milliseconds when necessary.
    return number < 1000000000000
      ? number * 1000
      : number;
  }

  const parsed = Date.parse(value);

  return Number.isFinite(parsed)
    ? parsed
    : null;
}

// ============================================================
// SCHEDULE TIMES
// ============================================================

function getScheduleTimes(schedule) {
  const start = getTimestamp(
    schedule.startTimeEpoch ??
    schedule.startTime
  );

  if (start === null) {
    return null;
  }

  let end = getTimestamp(
    schedule.endTimeEpoch ??
    schedule.endTime
  );

  // RUNNTV JSON provides durationSeconds.
  if (
    end === null &&
    schedule.durationSeconds !== undefined &&
    schedule.durationSeconds !== null
  ) {
    const duration = Number(schedule.durationSeconds);

    if (Number.isFinite(duration) && duration > 0) {
      end = start + duration * 1000;
    }
  }

  if (end === null || end <= start) {
    return null;
  }

  return {
    start,
    end
  };
}

// ============================================================
// XMLTV TIME
// ============================================================

function xmltvTime(timestamp) {
  const date = new Date(timestamp);

  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  }).formatToParts(date);

  const values = {};

  for (const part of parts) {
    values[part.type] = part.value;
  }

  return (
    `${values.year}${values.month}${values.day}` +
    `${values.hour}${values.minute}${values.second} +0530`
  );
}

// ============================================================
// XML ESCAPE
// ============================================================

function xmlEscape(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

// ============================================================
// GENERATE EPG XML
// ============================================================

function generateEPG(channels) {
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<tv generator-info-name="RUNNTV">'
  ];

  // ----------------------------------------------------------
  // CHANNELS
  // ----------------------------------------------------------

  for (const channel of channels) {
    const id = clean(channel.id);

    if (!id) {
      continue;
    }

    const name = getChannelName(channel);
    const logo = getLogo(channel);

    lines.push(
      `<channel id="${xmlEscape(id)}">`
    );

    lines.push(
      `<display-name>${xmlEscape(name)}</display-name>`
    );

    if (logo) {
      lines.push(
        `<icon src="${xmlEscape(logo)}"/>`
      );
    }

    lines.push("</channel>");
  }

  // ----------------------------------------------------------
  // PROGRAMMES
  // ----------------------------------------------------------

  for (const channel of channels) {
    const id = clean(channel.id);

    if (!id) {
      continue;
    }

    for (const schedule of channel.schedules || []) {
      const times = getScheduleTimes(schedule);

      if (!times) {
        continue;
      }

      const title =
        clean(schedule.programName) ||
        clean(schedule.title) ||
        clean(schedule.name);

      if (!title) {
        continue;
      }

      const description = clean(schedule.description);

      const language =
        clean(schedule.language).toLowerCase() || "en";

      lines.push(
        `<programme start="${xmltvTime(times.start)}" ` +
        `stop="${xmltvTime(times.end)}" ` +
        `channel="${xmlEscape(id)}">`
      );

      lines.push(
        `<title lang="${xmlEscape(language)}">${xmlEscape(title)}</title>`
      );

      if (description) {
        lines.push(
          `<desc lang="${xmlEscape(language)}">${xmlEscape(description)}</desc>`
        );
      }

      // ------------------------------------------------------
      // GENRES
      // ------------------------------------------------------

      const genres = schedule.genres;

      if (Array.isArray(genres)) {
        for (const genre of genres) {
          const genreName = clean(
            genre?.name ?? genre
          );

          if (genreName) {
            lines.push(
              `<category>${xmlEscape(genreName)}</category>`
            );
          }
        }
      } else if (genres?.name) {
        lines.push(
          `<category>${xmlEscape(genres.name)}</category>`
        );
      }

      lines.push("</programme>");
    }
  }

  lines.push("</tv>");

  return lines.join("\n");
}

// ============================================================
// GENERATE M3U PLAYLIST
// ============================================================

function generatePlaylist(channels) {
  const seen = new Set();

  // ----------------------------------------------------------
  // SORT BY JSON CATEGORY
  // ----------------------------------------------------------

  const sorted = [...channels].sort((a, b) => {
    const groupA = getGroup(a);
    const groupB = getGroup(b);

    const indexA = GROUP_ORDER.indexOf(groupA);
    const indexB = GROUP_ORDER.indexOf(groupB);

    const orderA = indexA === -1 ? 999 : indexA;
    const orderB = indexB === -1 ? 999 : indexB;

    if (orderA !== orderB) {
      return orderA - orderB;
    }

    return getChannelName(a).localeCompare(
      getChannelName(b)
    );
  });

  // ----------------------------------------------------------
  // FILTER VALID CHANNELS AND REMOVE DUPLICATES
  // ----------------------------------------------------------

  const validChannels = sorted.filter(channel => {
    const id = clean(channel.id);
    const playUrl = clean(channel.playUrl);

    if (!id || !playUrl) {
      return false;
    }

    if (!/^https?:\/\//i.test(playUrl)) {
      return false;
    }

    if (seen.has(id)) {
      return false;
    }

    seen.add(id);

    return true;
  });

  // ----------------------------------------------------------
  // PLAYLIST HEADER
  // ----------------------------------------------------------

  const lines = [
    `#EXTM3U x-tvg-url="${EPG_URL}"`,
    "",
    "#Playlist Name -  RUNN TV",
    "#Generated By  -  Senvora",
    `#Total Channel -  ${validChannels.length}`,
    ""
  ];

  // ----------------------------------------------------------
  // CHANNEL ENTRIES
  // ----------------------------------------------------------

  for (const channel of validChannels) {
    const id = clean(channel.id);
    const playUrl = clean(channel.playUrl);

    const name = getChannelName(channel);
    const code = getChannelCode(channel);
    const logo = getLogo(channel);

    // Group comes directly from the JSON endpoint.
    const group = getGroup(channel);

    const attributes = [
      `tvg-id="${xmlEscape(id)}"`,
      `tvg-name="${xmlEscape(code || name)}"`,
      `tvg-logo="${xmlEscape(logo)}"`,
      `group-title="${xmlEscape(group)}"`,
      `tvg-chno="${xmlEscape(id)}"`
    ].join(" ");

    lines.push(
      `#EXTINF:-1 ${attributes},${name}`
    );

    lines.push(
      `#EXTVLCOPT:http-user-agent=${PLAYLIST_UA}`
    );

    lines.push(
      `#EXTVLCOPT:http-origin=${ORIGIN}`
    );

    lines.push(
      `#EXTVLCOPT:http-referrer=${REFERER}`
    );

    lines.push(playUrl);
    lines.push("");
  }

  return lines.join("\n");
}

// ============================================================
// FILE HELPERS
// ============================================================

function ensureDirectory(file) {
  fs.mkdirSync(path.dirname(file), {
    recursive: true
  });
}

// ============================================================
// WRITE FILE
// ============================================================

function writeFile(file, data) {
  ensureDirectory(file);

  fs.writeFileSync(
    file,
    data,
    "utf8"
  );
}

// ============================================================
// WRITE GZIP
// ============================================================

function writeGzip(file, data) {
  ensureDirectory(file);

  const compressed = zlib.gzipSync(
    Buffer.from(data, "utf8"),
    {
      level: 9
    }
  );

  fs.writeFileSync(file, compressed);
}

// ============================================================
// START
// ============================================================

main().catch(error => {
  console.error("\nRUNNTV GENERATION FAILED:");
  console.error(error);

  process.exitCode = 1;
});
