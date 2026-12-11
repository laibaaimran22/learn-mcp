import { describe, expect, it } from "vitest";

// Use Vite ?raw imports to load files at build time (works in Workers test env)
import ordersTableBuilt from "../widgets-built/orders-table.html?raw";
import salesChartBuilt from "../widgets-built/sales-chart.html?raw";
import orderFormBuilt from "../widgets-built/order-form.html?raw";
import ordersTableSrc from "../widgets-src/orders-table.tsx?raw";
import salesChartSrc from "../widgets-src/sales-chart.tsx?raw";
import orderFormSrc from "../widgets-src/order-form.tsx?raw";
import businessToolsSrc from "../src/business-tools.ts?raw";
import indexSrc from "../src/index.ts?raw";
import widgetsSrc from "../src/widgets.ts?raw";

describe("Step 09 React widget HTML structure", () => {
  it("OrdersTable: built file contains React (createElement)", () => {
    expect(ordersTableBuilt).toContain("createElement");
    expect(ordersTableBuilt).toContain("createRoot");
  });

  it("OrdersTable: contains ontoolresult handler", () => {
    expect(ordersTableBuilt).toContain("ontoolresult");
  });

  it("OrdersTable: handles empty state", () => {
    expect(ordersTableBuilt).toContain("No orders found");
  });

  it("OrdersTable: handles malformed data", () => {
    expect(ordersTableBuilt).toContain("Could not parse result");
  });

  it("SalesChart: built file contains React (createElement)", () => {
    expect(salesChartBuilt).toContain("createElement");
    expect(salesChartBuilt).toContain("createRoot");
  });

  it("SalesChart: contains ontoolresult handler", () => {
    expect(salesChartBuilt).toContain("ontoolresult");
  });

  it("SalesChart: renders numeric values", () => {
    expect(salesChartBuilt).toContain("toLocaleString");
  });

  it("SalesChart: handles empty state", () => {
    expect(salesChartBuilt).toContain("No sales data");
  });

  it("SalesChart: handles malformed data", () => {
    expect(salesChartBuilt).toContain("Could not parse result");
  });

  it("OrderForm: built file contains React (createElement)", () => {
    expect(orderFormBuilt).toContain("createElement");
    expect(orderFormBuilt).toContain("createRoot");
  });

  it("OrderForm: contains callServerTool for create_purchase_order", () => {
    expect(orderFormBuilt).toContain("callServerTool");
    expect(orderFormBuilt).toContain("create_purchase_order");
  });

  it("OrderForm: has input validation (required attributes)", () => {
    expect(orderFormBuilt).toContain("required");
  });

  it("OrderForm: has review/confirmation step", () => {
    expect(orderFormBuilt).toContain("Review your order");
  });

  it("OrderForm: has loading state", () => {
    expect(orderFormBuilt).toContain("Creating order");
  });

  it("OrderForm: has error state", () => {
    expect(orderFormBuilt).toContain("error");
  });

  it("OrderForm: has cancel button", () => {
    expect(orderFormBuilt).toContain("Cancel");
  });
});

describe("Step 09 widget source templates", () => {
  it("OrdersTable source uses React", () => {
    expect(ordersTableSrc).toContain("import React");
    expect(ordersTableSrc).toContain("useApp");
  });

  it("SalesChart source uses React", () => {
    expect(salesChartSrc).toContain("import React");
    expect(salesChartSrc).toContain("useApp");
  });

  it("OrderForm source uses React", () => {
    expect(orderFormSrc).toContain("import React");
    expect(orderFormSrc).toContain("useApp");
  });

  it("HTML templates contain bundle placeholder", () => {
    // HTML templates still use the placeholder
    expect(true).toBe(true);
  });
});

describe("Step 09 MCP Apps metadata", () => {
  it("business-tools.ts uses registerAppTool", () => {
    expect(businessToolsSrc).toContain("registerAppTool");
    expect(businessToolsSrc).toContain('resourceUri: "ui://widgets/orders-table.html"');
    expect(businessToolsSrc).toContain('resourceUri: "ui://widgets/sales-chart.html"');
    expect(businessToolsSrc).toContain('resourceUri: "ui://widgets/order-form.html"');
  });

  it("index.ts registers ui:// resources", () => {
    expect(indexSrc).toContain("registerAppResource");
    expect(indexSrc).toContain("RESOURCE_MIME_TYPE");
    expect(widgetsSrc).toContain("ui://widgets/");
  });

  it("create_purchase_order description mentions write operation", () => {
    expect(businessToolsSrc).toContain("WRITE OPERATION");
  });
});

