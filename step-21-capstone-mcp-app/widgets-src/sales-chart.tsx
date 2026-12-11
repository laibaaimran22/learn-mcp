import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { useApp } from "@modelcontextprotocol/ext-apps/react";

interface Group {
  // get_sales_summary returns `bucket` (YYYY-MM, product id or supplier id),
  // `label` (product or supplier name) and `revenue` as a numeric string.
  bucket?: string;
  label?: string;
  revenue?: number | string;
  order_count?: number;
  units_sold?: number;
  [key: string]: unknown;
}

interface SummaryData {
  groups?: Group[];
  summary?: string;
}

/** MCP content blocks are a union (text, image, …); read the first text block. */
function resultText(
  result: { content?: readonly { type: string; text?: string }[] } | null | undefined,
): string {
  const block = result?.content?.find((item) => item.type === "text");
  return block?.text ?? "{}";
}

function SalesChart() {
  const [groups, setGroups] = useState<Group[]>([]);
  const [summary, setSummary] = useState<string>("");
  const [error, setError] = useState<string | null>(null);

  const { isConnected } = useApp({
    appInfo: { name: "StockChart", version: "1.0.0" },
    capabilities: {},
    onAppCreated: (a) => {
      a.ontoolresult = (result) => {
        try {
          const data: SummaryData = JSON.parse(resultText(result));
          setGroups(data.groups || []);
          setSummary(data.summary || "");
          setError(null);
        } catch {
          setError("Could not parse result.");
        }
      };
    },
  });

  if (error) {
    return <p className="empty">{error}</p>;
  }

  if (!isConnected) {
    return <p className="empty">Connecting...</p>;
  }

  if (groups.length === 0) {
    return <p className="empty">No stock data.</p>;
  }

  const maxVal = Math.max(...groups.map((g) => Number(g.revenue ?? 0)));
  const BAR_MAX_PX = 140;
  // Show months oldest to newest, so the chart reads left to right.
  const isMonthGroups = groups.length > 0 && groups.every((g) => /^\d{4}-\d{2}$/.test(String(g.bucket ?? "")));
  const displayGroups = isMonthGroups ? [...groups].reverse() : groups;

  return (
    <div>
      <div className="chart">
        {displayGroups.map((g, i) => {
          const val = Number(g.revenue ?? 0);
          const pct = maxVal > 0 ? val / maxVal : 0;
          const heightPx = Math.max(2, Math.round(pct * BAR_MAX_PX));
          const label = g.label || g.bucket || "";
          return (
            <div className="bar-wrap" key={i}>
              <div className="value">{val.toLocaleString()}</div>
              <div className="bar-area">
                <div className="bar" style={{ height: `${heightPx}px` }} />
              </div>
              <div className="label">{String(label)}</div>
            </div>
          );
        })}
      </div>
      {summary && <p className="summary">{summary}</p>}
    </div>
  );
}

const root = createRoot(document.getElementById("root")!);
root.render(<SalesChart />);