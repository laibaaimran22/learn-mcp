import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { useApp } from "@modelcontextprotocol/ext-apps/react";

interface ReportData {
  title?: string;
  summary?: string;
  items?: string[];
  [key: string]: unknown;
}

function resultText(result: { content?: readonly { type: string; text?: string }[] } | null | undefined): string {
  const block = result?.content?.find((item) => item.type === "text");
  return block?.text ?? "{}";
}

function Report() {
  const [data, setData] = useState<ReportData | null>(null);
  const [error, setError] = useState<string | null>(null);

  const { isConnected } = useApp({
    appInfo: { name: "Report", version: "1.0.0" },
    capabilities: {},
    onAppCreated: (a) => {
      a.ontoolresult = (result) => {
        try {
          setData(JSON.parse(resultText(result)));
          setError(null);
        } catch {
          setError("Could not parse result.");
        }
      };
    },
  });

  if (error) return <p className="empty">{error}</p>;
  if (!isConnected) return <p className="empty">Connecting...</p>;
  if (!data) return <p className="empty">No report data.</p>;

  return (
    <div className="report">
      <h3>{data.title ?? "Report"}</h3>
      {data.summary ? <p>{data.summary}</p> : null}
      {Array.isArray(data.items) && data.items.length > 0 ? (
        <ul>
          {data.items.map((item, i) => (
            <li key={i}>{item}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<Report />);
