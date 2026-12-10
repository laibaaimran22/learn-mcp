// Import built widget HTML as text. Wrangler/esbuild inlines these at build time.
import ordersTableHtml from "../widgets-built/orders-table.html" with { type: "text" };
import salesChartHtml from "../widgets-built/sales-chart.html" with { type: "text" };
import orderFormHtml from "../widgets-built/order-form.html" with { type: "text" };
import taskStatusHtml from "../widgets-built/task-status.html" with { type: "text" };
import kpiCardHtml from "../widgets-built/kpi-card.html" with { type: "text" };
import reportHtml from "../widgets-built/report.html" with { type: "text" };

export const WIDGET_HTML: Record<string, string> = {
  "orders-table": ordersTableHtml as string,
  "sales-chart": salesChartHtml as string,
  "order-form": orderFormHtml as string,
  "task-status": taskStatusHtml as string,
  "kpi-card": kpiCardHtml as string,
  "report": reportHtml as string,
};

export const WIDGET_URIS: Record<string, string> = {
  "orders-table": "ui://widgets/orders-table.html",
  "sales-chart": "ui://widgets/sales-chart.html",
  "order-form": "ui://widgets/order-form.html",
  "task-status": "ui://widgets/task-status.html",
  "kpi-card": "ui://widgets/kpi-card.html",
  "report": "ui://widgets/report.html",
};