import { useState } from "react";
import { relativeHe } from "../lib/time";

export type NewsItem = { headline: string; source: string; url: string; at: number; image?: string | null };

// A source's logo (what Finnhub gives when it has no photo) is not a picture of the story: such items get a
// plain tile with the source name instead.
const LOGO = /logo|\/rz\/stage\//i;

// One story as a card: the article's photo on top (16:9), then the headline (at most three lines) and the
// source with how long ago. The whole card is the link.
function Story({ x, lead }: { x: NewsItem; lead: boolean }) {
  const [broken, setBroken] = useState(false);
  const pic = x.image && !broken && !LOGO.test(x.image) ? x.image : null;
  return (
    <li className={lead ? "lead" : undefined}>
      <a className="news-card" href={x.url} target="_blank" rel="noopener noreferrer">
        <span className="news-media">
          {pic ? <img src={pic} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} />
            : <span className="news-ph" dir="ltr">{x.source || "News"}</span>}
        </span>
        <span className="news-body">
          <span className="news-title" dir="ltr">{x.headline}</span>
          <small className="news-meta muted"><bdi>{x.source}</bdi>{x.at ? ` · ${relativeHe(x.at)}` : ""}</small>
        </span>
      </a>
    </li>
  );
}

// The first story with a photo is shown large; the rest in a grid.
export function NewsList({ items }: { items: NewsItem[] }) {
  const first = items.findIndex((x) => x.image && !LOGO.test(x.image));
  const ordered = first > 0 ? [items[first], ...items.filter((_, i) => i !== first)] : items;
  return <ul className="news-grid">{ordered.map((x, i) => <Story key={x.url} x={x} lead={i === 0 && first >= 0} />)}</ul>;
}
