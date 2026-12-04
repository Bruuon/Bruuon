import type { Cell } from "./types";

// ─── GraphQL API (primary method, requires token) ──────────────────────

type GraphQLError = {
  message: string;
  type?: string;
  extensions?: { code?: string };
};

type GraphQLRes = {
  data?: {
    user: {
      contributionsCollection: {
        contributionCalendar: {
          weeks: {
            contributionDays: {
              contributionCount: number;
              contributionLevel: string;
              weekday: number;
              date: string;
            }[];
          }[];
        };
      };
    } | null;
  };
  errors?: GraphQLError[];
};

const isPermissionError = (error: GraphQLError): boolean => {
  const codes = [error.type, error.extensions?.code];
  const accessCode = /^(FORBIDDEN|UNAUTHENTICATED|UNAUTHORIZED|INSUFFICIENT_SCOPES)$/i;
  const message = error.message.toLowerCase();
  const accessMessages = [
    "bad credentials",
    "resource not accessible",
    "requires authentication",
    "insufficient scopes",
    "not been granted the required scopes",
  ];
  return codes.some((code) => code && accessCode.test(code))
    || accessMessages.some((phrase) => message.includes(phrase));
};

export const fetchContributions = async (
  username: string,
  githubToken?: string,
): Promise<Cell[]> => {
  if (!githubToken) {
    console.log("Reading the public contribution calendar.");
    return fetchContributionsHtml(username);
  }

  const query = /* GraphQL */ `
    query ($login: String!) {
      user(login: $login) {
        contributionsCollection {
          contributionCalendar {
            weeks {
              contributionDays {
                contributionCount
                contributionLevel
                weekday
                date
              }
            }
          }
        }
      }
    }
  `;

  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: {
      Authorization: `bearer ${githubToken}`,
      "Content-Type": "application/json",
      "User-Agent": "superprofile",
    },
    body: JSON.stringify({ query, variables: { login: username } }),
  });

  if (!res.ok) {
    const detail = await res.text();
    const rateLimited = res.headers.get("x-ratelimit-remaining") === "0"
      || /rate limit|abuse detection/i.test(detail);
    if (res.status === 401 || (res.status === 403 && !rateLimited)) {
      console.warn(`GitHub denied API access (HTTP ${res.status}). Reading the public calendar.`);
      return fetchContributionsHtml(username);
    }
    throw new Error(`GitHub API returned HTTP ${res.status}: ${detail}`);
  }

  const json = (await res.json()) as GraphQLRes;

  if (json.errors?.length) {
    const details = json.errors.map((error) => error.message).join("\n");
    if (json.errors.every(isPermissionError)) {
      console.warn(`Reading the public calendar because GitHub denied API access: ${details}`);
      return fetchContributionsHtml(username);
    }
    throw new Error(details);
  }
  if (!json.data?.user) {
    throw new Error(`No contribution data returned for "${username}"`);
  }

  const weeks =
    json.data.user.contributionsCollection.contributionCalendar.weeks;

  return weeks.flatMap(({ contributionDays }, x) =>
    contributionDays.map((d) => ({
      x,
      y: d.weekday,
      date: d.date,
      count: d.contributionCount,
      level: parseLevel(d.contributionLevel),
    })),
  );
};

// ─── HTML scraping (fallback, no token needed) ─────────────────────────

/**
 * Fetch contribution data by scraping GitHub's public contributions page.
 * No authentication required, but may be rate-limited.
 * Only the color level (0–4) is needed to draw each day.
 */
export const fetchContributionsHtml = async (
  username: string,
): Promise<Cell[]> => {
  const res = await fetch(
    `https://github.com/users/${encodeURIComponent(username)}/contributions`,
    { headers: { "User-Agent": "superprofile" } },
  );

  if (!res.ok) {
    throw new Error(`GitHub's public contribution calendar returned HTTP ${res.status}`);
  }

  const html = await res.text();
  const cells: { date: string; level: number }[] = [];
  for (const [tag] of html.matchAll(/<(?:td|rect)\b[^>]*>/gi)) {
    const date = /\bdata-date=["'](\d{4}-\d{2}-\d{2})["']/.exec(tag);
    const level = /\bdata-level=["']([0-4])["']/.exec(tag);
    if (date && level) {
      cells.push({ date: date[1], level: Number(level[1]) });
    }
  }

  if (cells.length === 0) {
    throw new Error("No contribution cells found");
  }

  // GitHub lists all Sundays first. Sort by date before locating each month's first cell.
  cells.sort((a, b) => a.date.localeCompare(b.date));
  const firstDate = new Date(cells[0].date);
  const dayMs = 86_400_000;
  const firstSunday = firstDate.getTime() - firstDate.getUTCDay() * dayMs;

  return cells.map(({ date, level }) => {
    const d = new Date(date);
    const days = (d.getTime() - firstSunday) / dayMs;
    return {
      x: Math.floor(days / 7),
      y: d.getUTCDay(),
      date,
      count: 0,
      level: level as Cell["level"],
    };
  });
};

// ─── Helpers ────────────────────────────────────────────────────────────

const parseLevel = (level: string): Cell["level"] => {
  switch (level) {
    case "FOURTH_QUARTILE":
      return 4;
    case "THIRD_QUARTILE":
      return 3;
    case "SECOND_QUARTILE":
      return 2;
    case "FIRST_QUARTILE":
      return 1;
    default:
      return 0;
  }
};
