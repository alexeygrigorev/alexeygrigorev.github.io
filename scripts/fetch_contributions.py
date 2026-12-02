#!/usr/bin/env python3
"""Fetch the GitHub contribution calendar and save it to _data/github_contributions.json.

Auth, in order of preference:
  1. GITHUB_TOKEN (or GH_TOKEN) env var -> direct call to the GraphQL API
  2. the local `gh` CLI (`gh api graphql`) with its own login

Only the Python standard library is used.

Usage:
  python3 scripts/fetch_contributions.py [--login alexeygrigorev] [--output PATH]
"""

import argparse
import json
import os
import shutil
import subprocess
import sys
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

QUERY = """
query($login: String!) {
  user(login: $login) {
    contributionsCollection {
      contributionCalendar {
        totalContributions
        weeks {
          contributionDays { date contributionCount contributionLevel weekday }
        }
      }
    }
  }
}
"""

LEVELS = {
    "NONE": 0,
    "FIRST_QUARTILE": 1,
    "SECOND_QUARTILE": 2,
    "THIRD_QUARTILE": 3,
    "FOURTH_QUARTILE": 4,
}

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_OUTPUT = ROOT / "_data" / "github_contributions.json"


def fetch_with_token(token, login):
    body = json.dumps({"query": QUERY, "variables": {"login": login}}).encode()
    req = urllib.request.Request(
        "https://api.github.com/graphql",
        data=body,
        headers={
            "Authorization": f"bearer {token}",
            "Content-Type": "application/json",
            "User-Agent": "contribution-calendar-fetcher",
        },
    )
    with urllib.request.urlopen(req, timeout=60) as resp:
        return json.load(resp)


def fetch_with_gh(login):
    if not shutil.which("gh"):
        sys.exit("No GITHUB_TOKEN/GH_TOKEN set and the gh CLI is not installed")
    out = subprocess.run(
        ["gh", "api", "graphql", "-f", f"query={QUERY}", "-F", f"login={login}"],
        check=True,
        capture_output=True,
        text=True,
    ).stdout
    return json.loads(out)


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--login", default="alexeygrigorev")
    parser.add_argument("--output", default=str(DEFAULT_OUTPUT))
    args = parser.parse_args()

    token = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN")
    data = fetch_with_token(token, args.login) if token else fetch_with_gh(args.login)

    if data.get("errors"):
        sys.exit(f"GraphQL errors: {json.dumps(data['errors'])}")
    calendar = data["data"]["user"]["contributionsCollection"]["contributionCalendar"]

    days = []
    for week in calendar["weeks"]:
        for day in week["contributionDays"]:
            days.append(
                {
                    "date": day["date"],
                    "count": day["contributionCount"],
                    "level": LEVELS.get(day["contributionLevel"], 0),
                }
            )
    days.sort(key=lambda d: d["date"])
    if len(days) < 300:
        sys.exit(f"Unexpectedly few days in the calendar: {len(days)}")

    result = {
        "login": args.login,
        "fetched_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "total": calendar["totalContributions"],
        "first_date": days[0]["date"],
        "last_date": days[-1]["date"],
        "days": days,
    }

    output = Path(args.output)
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open("w") as f:
        json.dump(result, f, separators=(",", ":"))
        f.write("\n")

    print(
        f"Saved {len(days)} days ({result['first_date']}..{result['last_date']}), "
        f"total {result['total']:,} contributions -> {output}"
    )


if __name__ == "__main__":
    main()
