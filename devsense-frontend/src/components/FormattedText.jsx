/**
 * Lightweight, zero-dependency markdown-style formatter so headings (#-######),
 * bold (**text**), italic (*text*), inline code (`code`), pipe tables, and
 * bullet/numbered lists render cleanly without raw markdown symbols or stars.
 */
function cleanOrphanMarkers(segment) {
  return segment.replace(/\*\*/g, "").replace(/`/g, "");
}

function renderInline(text) {
  const parts = [];
  const regex = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*\s][^*]*?\*)/g;
  let lastIndex = 0;
  let match;
  let key = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(cleanOrphanMarkers(text.slice(lastIndex, match.index)));
    }
    const token = match[0];
    if (token.startsWith("**") && token.endsWith("**")) {
      parts.push(
        <strong key={key++} className="font-semibold text-slate-900">
          {token.slice(2, -2).trim()}
        </strong>
      );
    } else if (token.startsWith("`") && token.endsWith("`")) {
      parts.push(
        <code
          key={key++}
          className="px-1.5 py-0.5 mx-0.5 rounded bg-indigo-100/80 text-indigo-900 font-mono text-[12px]"
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith("*") && token.endsWith("*")) {
      parts.push(
        <em key={key++} className="italic text-slate-800">
          {token.slice(1, -1).trim()}
        </em>
      );
    }
    lastIndex = regex.lastIndex;
  }

  if (lastIndex < text.length) {
    parts.push(cleanOrphanMarkers(text.slice(lastIndex)));
  }
  return parts;
}

function hasMeaningfulText(value) {
  return value.replace(/[-*•#_`|:\s]/g, "").length > 0;
}

export default function FormattedText({ text, className = "" }) {
  if (!text) return null;

  const lines = String(text).split(/\r?\n/);

  return (
    <div className={`space-y-2 text-slate-800 leading-relaxed ${className}`}>
      {lines.map((rawLine, idx) => {
        const line = rawLine.trim();
        if (!line) {
          return <div key={idx} className="h-1" />;
        }

        // Skip degenerate table separators (| --- |) and orphan marker lines (** / ---)
        if (
          /^\|?\s*[:\-*_]{2,}\s*(\|\s*[:\-*_]{2,}\s*)*\|?$/.test(line) ||
          !hasMeaningfulText(line)
        ) {
          return null;
        }

        // Headings: # through ###### (with or without space after #)
        const headingMatch = line.match(/^(#{1,6})\s*(.+)$/);
        if (headingMatch) {
          const level = headingMatch[1].length;
          const content = headingMatch[2].trim();
          if (!hasMeaningfulText(content)) return null;
          if (level <= 2) {
            return (
              <h3 key={idx} className="text-base font-bold text-slate-900 pt-2 border-b border-indigo-100 pb-1">
                {renderInline(content)}
              </h3>
            );
          }
          return (
            <h4 key={idx} className="text-sm font-bold text-indigo-900 pt-1.5">
              {renderInline(content)}
            </h4>
          );
        }

        // Markdown pipe table rows: | Cell 1 | Cell 2 |
        if (line.startsWith("|")) {
          const cells = line
            .split("|")
            .map((cell) => cell.trim())
            .filter((cell) => cell && !/^[:\-*_]{2,}$/.test(cell) && hasMeaningfulText(cell));
          if (cells.length === 0) return null;
          if (cells.length === 1) {
            return (
              <div key={idx} className="text-sm font-semibold text-indigo-900 pt-1">
                {renderInline(cells[0])}
              </div>
            );
          }
          return (
            <div
              key={idx}
              className="grid gap-2 px-3 py-1.5 rounded-xl bg-sky-50/70 border border-indigo-100 text-xs text-slate-800"
              style={{ gridTemplateColumns: `repeat(${cells.length}, minmax(0, 1fr))` }}
            >
              {cells.map((cell, cIdx) => (
                <div key={cIdx} className={cIdx === 0 ? "font-semibold text-slate-900" : ""}>
                  {renderInline(cell)}
                </div>
              ))}
            </div>
          );
        }

        // Sources line
        if (line.startsWith("Sources:")) {
          return (
            <div
              key={idx}
              className="mt-2 px-3 py-1.5 rounded-xl bg-sky-50 border border-indigo-200 text-xs text-slate-700 font-medium"
            >
              {renderInline(line)}
            </div>
          );
        }

        // Bullet lists (-item, - item, * item, • item)
        const bulletMatch = line.match(/^[-*•]\s*(.+)$/);
        if (bulletMatch) {
          const bulletBody = bulletMatch[1].trim();
          if (!hasMeaningfulText(bulletBody)) return null;
          return (
            <div key={idx} className="flex items-start gap-2 pl-2 text-sm">
              <span className="mt-1.5 w-1.5 h-1.5 rounded-full bg-indigo-500 flex-shrink-0" />
              <div className="flex-1">{renderInline(bulletBody)}</div>
            </div>
          );
        }

        // Numbered lists (1. item)
        const numMatch = line.match(/^(\d+\.)\s*(.+)$/);
        if (numMatch) {
          const numBody = numMatch[2].trim();
          if (!hasMeaningfulText(numBody)) return null;
          return (
            <div key={idx} className="flex items-start gap-2 pl-2 text-sm">
              <span className="font-semibold text-indigo-700 min-w-[20px]">{numMatch[1]}</span>
              <div className="flex-1">{renderInline(numBody)}</div>
            </div>
          );
        }

        return (
          <p key={idx} className="text-sm">
            {renderInline(line)}
          </p>
        );
      })}
    </div>
  );
}
