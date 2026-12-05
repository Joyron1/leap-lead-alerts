import { useState } from "react";
import { relativeHe } from "../lib/time";

export type NewsItem = { headline: string; source: string; url: string; at: number; image?: string | null };

// One story: its featured image (when the source gives one and it loads), the headline and the source line.
function Story({ x }: { x: NewsItem }) {
  const [broken, setBroken] = useState(false);
  const pic = x.image && !broken ? x.image : null;
  return (
    <li>
      <a className="news-item" href={x.url} target="_blank" rel="noopener noreferrer">
        {pic ? <img className={`news-img${/logo|\/rz\/stage\//i.test(pic) ? " logo" : ""}`} src={pic} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} />
          : <span className="news-img empty" aria-hidden>{x.source.slice(0, 1).toUpperCase() || "•"}</span>}
        <span className="news-text">
          <span className="news-title" dir="ltr">{x.headline}</span>
          <small className="muted">{x.source}{x.at ? ` · ${relativeHe(x.at)}` : ""}</small>
        </span>
      </a>
    </li>
  );
}

export function NewsList({ items }: { items: NewsItem[] }) {
  return <ul className="news">{items.map((x) => <Story key={x.url} x={x} />)}</ul>;
}
