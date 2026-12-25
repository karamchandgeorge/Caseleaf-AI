import React from 'react';
import type { CitationItem } from '../types/caseleaf.ts';

interface Props {
  content: string;
  citations: CitationItem[];
  onSelectCitation: (citation: CitationItem) => void;
}

/**
 * Safe React renderer for legal answers — zero dangerouslySetInnerHTML.
 * Supports headings, paragraphs, bullet lists, comparison tables, bold inline spans,
 * and clickable numbered citation markers [1], [2].
 */
export function MarkdownWithCitations({ content, citations, onSelectCitation }: Props) {
  const citationMap = new Map<number, CitationItem>();
  for (const c of citations) {
    citationMap.set(c.citationIndex, c);
  }

  const renderInline = (line: string, keyPrefix: string): React.ReactNode[] => {
    // Split on bold **...** and citation markers [1], [2]
    const parts = line.split(/(\*\*[^*]+\*\*|\[\d+\])/g);
    return parts.map((part, idx) => {
      const key = `${keyPrefix}-${idx}`;
      if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
        return (
          <strong key={key} className="font-semibold text-[#13221B]">
            {part.slice(2, -2)}
          </strong>
        );
      }
      const citeMatch = part.match(/^\[(\d+)\]$/);
      if (citeMatch) {
        const num = Number(citeMatch[1]);
        const target = citationMap.get(num);
        if (target) {
          return (
            <button
              key={key}
              type="button"
              onClick={() => onSelectCitation(target)}
              title={`Open citation ${num}: ${target.sourceTitle}, page ${target.pageNumber}`}
              className="inline-flex items-center justify-center min-w-[1.35rem] h-[1.25rem] px-1 mx-0.5 align-baseline text-[11px] font-mono font-medium bg-[#F4EEDC] hover:bg-[#E8DBB9] text-[#6B531D] border border-[#DFCE9F] rounded transition-colors cursor-pointer"
            >
              {num}
            </button>
          );
        }
      }
      return <React.Fragment key={key}>{part}</React.Fragment>;
    });
  };

  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (!trimmed) {
      i++;
      continue;
    }

    // Markdown table
    if (trimmed.startsWith('|') && i + 1 < lines.length && lines[i + 1].trim().startsWith('|')) {
      const tableLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        tableLines.push(lines[i].trim());
        i++;
      }
      const parseRow = (row: string) =>
        row
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((cell) => cell.trim());

      const headers = parseRow(tableLines[0]);
      const dataRows = tableLines
        .slice(1)
        .filter((r) => !/^\|[\s\-:|]+\|$/.test(r))
        .map(parseRow);

      blocks.push(
        <div key={`tbl-${i}`} className="my-3 overflow-x-auto border border-[#DFE6E1] rounded-md bg-white">
          <table className="w-full text-left text-[13px] border-collapse">
            <thead className="bg-[#F3F7F5] border-b border-[#DFE6E1]">
              <tr>
                {headers.map((h, hIdx) => (
                  <th key={hIdx} className="px-3 py-2 font-semibold text-[#143A2A] whitespace-nowrap">
                    {renderInline(h, `th-${i}-${hIdx}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EEF2EF]">
              {dataRows.map((row, rIdx) => (
                <tr key={rIdx} className="hover:bg-[#FAFBF9]">
                  {row.map((cell, cIdx) => (
                    <td key={cIdx} className="px-3 py-2 text-[#1D2B24] align-top leading-snug">
                      {renderInline(cell, `td-${i}-${rIdx}-${cIdx}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    // Heading
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.*)$/);
    if (headingMatch) {
      blocks.push(
        <h4 key={`h-${i}`} className="mt-4 mb-1.5 text-[14px] font-semibold text-[#143A2A]">
          {renderInline(headingMatch[2], `h-${i}`)}
        </h4>,
      );
      i++;
      continue;
    }

    // Bullet list
    if (/^[-*•]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*•]\s+/, ''));
        i++;
      }
      blocks.push(
        <ul key={`ul-${i}`} className="my-2 pl-5 list-disc space-y-1.5 text-[14px] leading-relaxed text-[#1E2E26]">
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item, `li-${i}-${idx}`)}</li>
          ))}
        </ul>,
      );
      continue;
    }

    // Numbered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ''));
        i++;
      }
      blocks.push(
        <ol key={`ol-${i}`} className="my-2 pl-5 list-decimal space-y-1.5 text-[14px] leading-relaxed text-[#1E2E26]">
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item, `oli-${i}-${idx}`)}</li>
          ))}
        </ol>,
      );
      continue;
    }

    // Paragraph
    blocks.push(
      <p key={`p-${i}`} className="my-2 text-[14px] leading-[1.65] text-[#1E2E26]">
        {renderInline(trimmed, `p-${i}`)}
      </p>,
    );
    i++;
  }

  return <div className="space-y-0.5 max-w-[74ch]">{blocks}</div>;
}
