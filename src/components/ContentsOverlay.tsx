import React, {useEffect, useRef, useState} from 'react';
import clsx from 'clsx';
import Link from '@docusaurus/Link';
import {useLocation} from '@docusaurus/router';
import {TOGGLE_TOC_EVENT} from '@site/src/client/events';

type Row = {id: string; label: string; level: number};

/** Snapshot the current page's section headings, marking the one being read. */
function readSections(): {title: string; rows: Row[]; activeId: string | null} {
  const headings = Array.from(
    document.querySelectorAll<HTMLElement>('.theme-doc-markdown h2, .theme-doc-markdown h3'),
  ).filter(heading => heading.id);
  const rows = headings.map(heading => ({
    id: heading.id,
    // Strip the anchor-link "#" suffix Docusaurus appends to headings.
    label: heading.textContent?.replace(/[\u200b#]/g, '').trim() ?? heading.id,
    level: heading.tagName === 'H3' ? 3 : 2,
  }));
  let activeId: string | null = null;
  for (const heading of headings) {
    if (heading.getBoundingClientRect().top <= 120) activeId = heading.id;
    else break;
  }
  const title = document.querySelector('.theme-doc-markdown header h1')?.textContent
    ?? document.title.split('|')[0];
  return {title: title.replace(/[\u200b#]/g, '').trim(), rows, activeId};
}

/** Section list for the current page, toggled from the settings menu or the `t` shortcut. */
export default function ContentsOverlay(): React.ReactElement | null {
  const {pathname} = useLocation();
  const [sections, setSections] = useState<ReturnType<typeof readSections> | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const activeRef = useRef<HTMLAnchorElement>(null);
  const open = sections !== null;

  useEffect(() => {
    const toggle = () => setSections(current => (current ? null : readSections()));
    document.addEventListener(TOGGLE_TOC_EVENT, toggle);
    return () => document.removeEventListener(TOGGLE_TOC_EVENT, toggle);
  }, []);

  useEffect(() => setSections(null), [pathname]);

  useEffect(() => {
    if (!open) return undefined;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    // Center the current section without scrollIntoView touching the page behind the overlay.
    const frame = requestAnimationFrame(() => {
      const list = listRef.current;
      const active = activeRef.current ?? list?.querySelector<HTMLElement>('.tocRow');
      if (list && active) list.scrollTop = active.offsetTop - list.clientHeight / 2 + active.offsetHeight / 2;
    });
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      setSections(null);
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      cancelAnimationFrame(frame);
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  if (!sections || sections.rows.length === 0) return null;

  const {title, rows, activeId} = sections;
  const activeIndex = rows.findIndex(row => row.id === activeId);

  return (
    <div
      className="tocOverlay"
      onClick={event => {
        if (event.target === event.currentTarget) setSections(null);
      }}>
      <div className="tocPanel" role="dialog" aria-modal="true" aria-label={`Contents of ${title}`}>
        <div className="tocHeader">
          <p className="tocTitle">
            # {title}
            <span className="tocPos">
              {activeIndex >= 0 ? `${activeIndex + 1}/${rows.length}` : `${rows.length} sections`}
            </span>
          </p>
          <button type="button" className="tocClose" aria-label="Close contents" onClick={() => setSections(null)}>
            ✕
          </button>
        </div>
        <div className="tocList" ref={listRef}>
          {rows.map(row => {
            const active = row.id === activeId;
            return (
              <Link
                key={row.id}
                to={`#${row.id}`}
                ref={active ? activeRef : undefined}
                className={clsx('tocRow', row.level === 2 && 'tocRowTop', active && 'tocRowActive')}
                style={{paddingLeft: `${0.9 + (row.level - 2) * 1.1}rem`}}
                aria-current={active ? 'location' : undefined}
                onClick={() => setSections(null)}>
                <span className="tocLabel">{row.label}</span>
                {active && <span className="tocHere">◂ here</span>}
              </Link>
            );
          })}
        </div>
        <p className="tocHint">esc to close · t toggles · b jumps back</p>
      </div>
    </div>
  );
}