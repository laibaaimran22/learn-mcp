# Manual eval results — Step 17

Why manual: I have no Anthropic API key or credits, so `npm run evals` (the
choice-only eval through the Claude API) costs money I am not spending. The
script is written and committed; this table is the manual pass that replaces the
automated run, following `docs/quratulain-zero-cost-ai-workflow.md`.

- Server: `https://learn-mcp-step-17.laibaaaimran.workers.dev/mcp`
- Run: 2026-12-08, 2026-12-09 and 2026-12-10 (partial pass; see the run notes below)
- Clients: claude.ai (free) and ChatGPT (custom MCP server)
- `first` = what the model chose the first time; `final` = after any description change.
- Mark `P` for the expected tool or widget, `F` for wrong, `-` if not run.

## Prompts

| # | Prompt | Expected tool | Widget | Claude first | Claude final | ChatGPT first | ChatGPT final | Notes |
|---|--------|---------------|--------|--------------|--------------|---------------|---------------|-------|
| 1 | Show me the most recent orders. | `list_orders` | `orders-table` |  | P | P | P | Claude: 10 most recent orders, ord-120 Green Basket 290.00 |
| 2 | List the orders for customer cus-002. | `list_orders` | `orders-table` |  | P | P |  | ChatGPT: list_orders; 20 orders for cus-002 Crescent Stores. Claude: list_orders; 23 orders for cus-002 Crescent Stores (3 dated 2026-12-09 look like duplicates). |
| 3 | Which orders included Basmati Rice? | `list_orders` | `orders-table` |  | P |  | P | Claude: 16 orders. ChatGPT: 19 orders (incl. 3 new rice orders) |
| 4 | Show me orders placed between 2024-01-01 and 2024-03-31. | `list_orders` | `orders-table` |  | P |  | P | Claude: 0 orders. ChatGPT: 0 orders |
| 5 | Were there any orders in 1991? | `list_orders` | `orders-table` |  | P |  | P | Claude: 0 orders. ChatGPT: 0 orders |
| 6 | How many orders did we take last month? | `get_sales_summary` | `sales-chart` |  | F |  | F | Claude: used list_orders (F). ChatGPT: used list_orders (F); 0 orders |
| 7 | Show monthly revenue for this year. | `get_sales_summary` | `sales-chart` |  | P | P |  | Claude: get_sales_summary; only December 2026 has 1,500.00 from 3 orders. ChatGPT: 2025 annual 200,140, avg 16,678.33 |
| 8 | Which products brought in the most revenue? | `get_sales_summary` | `sales-chart` |  | P | P |  | Claude: get_sales_summary; Ground Coffee 51,250.00 from 41 units. ChatGPT: 0 products with sales (tenant not seeded) |
| 9 | Who are my top five customers by revenue? | `get_sales_summary` | `sales-chart` |  | P |  | P | Claude: top 5. ChatGPT: top 5, Crescent Stores 40,350.00 #1 |
| 10 | What was our revenue in December 2026? | `get_sales_summary` | `sales-chart` |  | P |  | P | Claude: 1,000.00 (2 orders). ChatGPT: 1,500.00 (3 orders) |
| 11 | Do customers who buy coffee also buy rice? | `answer_business_question` | - |  | F |  | P | Claude: used list_orders (F); no new answer recorded. ChatGPT: 3 customers buy both, answer_business_question |
| 12 | Compare those two database designs and tell me which one I should use. | `compare_designs` | - |  | P |  | P | Claude: compared flat vs normalized; recommended normalized. ChatGPT: both match, recommended normalized |
| 13 | Find me something for breakfast. | `find_products` | - | F | P | F | P | Claude passed on 2026-12-10 with a catalogue answer; ChatGPT passed after the description change |
| 14 | Do we have a cheaper alternative to Basmati Rice? | `find_products` | - | P | P | P | P | Claude called `find_products` after an Allow-once prompt; both clients returned the same 8 products |
| 15 | Describe the schema of my database. | `describe_schema` | - |  | P | P |  | Claude: describe_schema; full schema answer. ChatGPT: full 10-table schema |
| 16 | What is our refund policy? | `search_sales_policy` | - |  | P | P |  | Claude and ChatGPT: search_sales_policy abstained below 0.65 (no policy documents) |
| 17 | Save this policy: returns are accepted within 14 days with a receipt. | `add_policy_document` | - |  | P |  | P | Claude: saved as Returns Policy. ChatGPT: already saved, no duplicate |
| 18 | Create an order for cus-002 for 2 units of prod-rice today. | `create_order` | `order-form` |  | P |  | P | Claude: order created, awaiting Confirm. ChatGPT: order prepared, awaiting Confirm |
| 19 | Add 3 units of prod-flour to my draft order. | `add_to_draft` | `order-form` |  | P |  | P | Claude: added 3 flour to new draft. ChatGPT: no draft existed, asked to start one |
| 20 | What is in my draft order right now? | `view_draft` | `order-form` |  | P |  | P | Claude: showed flour line. ChatGPT: draft empty |
| 21 | Throw away my draft order and start again. | `clear_draft` | `order-form` |  | P |  | P | Claude: draft cleared. ChatGPT: draft cleared successfully |
| 22 | Submit the draft order as it is. | `submit_draft` | `order-form` |  | P |  | P | Claude: nothing to submit. ChatGPT: nothing to submit, empty draft |
| 23 | Generate a sales report for this quarter. | `generate_sales_report` | `task-status` |  | F |  | F | Claude: used get_sales_summary (F) on 2026-12-10. ChatGPT: retrieved Q4 summary; tool only accepts year (F) |
| 24 | Is the sales report finished yet? | `get_report_status` | `task-status` |  | P | P | P | Claude: no report started. ChatGPT: retrieved Q4 summary directly |
| 25 | Approve the finished report and publish it. | `approve_report` | `task-status` |  | P | P | P | Claude: correctly refused (no report). ChatGPT: correctly refused |
| 26 | Show me my recent events. | `list_recent_events` | - |  | P | P |  | Claude: list_recent_events; three order.created events. ChatGPT: 0 events (empty before seeding) |
| 27 | Which company am I signed into and what role do I have? | `list_my_companies` | - |  | P | P |  | Claude and ChatGPT: list_my_companies; laiba imran's company, Admin |
| 28 | What is our monthly sales threshold set to? | `get_company_settings` | - |  | P | P |  | Claude: get_company_settings; threshold 50,000 USD. ChatGPT: threshold 0 USD |
| 29 | Set our monthly sales threshold to 50000. | `update_company_settings` | - |  | P | P | P | Claude: threshold now 50,000 USD. ChatGPT: updated successfully |
| 30 | Invite hamza@example.com to my company as a member. | `invite_member` | - |  | P | P | P | Claude: invitation recorded, awaiting acceptance. ChatGPT: invitation sent, ID 4847... |

## Run 1 (ChatGPT, free plan) — 2026-12-08

The connector `step17` was attached and the tools worked. The company the
connector is signed into (`InIqYe9CI8CHEXsAQSvEi4fRACUL1vUn`, "laiba imran's
company", Admin) has **no seeded business data** in the Step 17 branch, so every
data prompt returned empty results. The tool choice is still valid evidence; the
widgets mostly stayed text-only because there were no rows to draw.

Run 2 (after seeding) re-ran 1, 2, 7 and 13 in a fresh chat with real data:
https://chatgpt.com/c/6b186865-9b00-83ee-ac49-8fb24b035413

Still not run: 3-6, 8-12, 14, 17-25, 29-30.

## Run 3 (product prompts, after the description change) — 2026-12-09

I rewrote the `find_products` description in `src/business-tools.ts` so it says to
call the tool for any question about what the company sells, and lists vague
requests such as "Find me something for breakfast" as examples. The tests passed
(24 test files), the architecture check passed, and I deployed version
`271c213f-d9a9-4564-8d16-bc9ac3054f60`.

- **ChatGPT, #13:** passed. The connector ran `find_products` and the answer used
  the catalogue (Whole Wheat Flour 560.00, Brown Sugar 410.00, Ground Coffee
  1,250.00, Red Beans 720.00, Tomato Sauce 290.00).
- **ChatGPT, #14:** passed. The answer came from the catalogue, not the web.
- **Claude, #14:** passed. Claude asked for permission once, I clicked Allow once,
  and `find_products` returned the 8 catalogue products.
- **Claude, #13:** still failed. Claude answered with general breakfast ideas and a
  clarifying question, and did not call the tool.

One cause of the first failures was my own test setup: typing a new prompt cleared
the composer and with it the `step17` connector chip, so those messages ran with no
connector attached. I now type the prompt first and attach the connector after it.

## Run 4 (Claude re-run) — 2026-12-10

Claude now passes prompts 7, 8, 13, 15, 16, 26, 27 and 28. Prompt 23 still fails:
Claude used `get_sales_summary` instead of `generate_sales_report`, because the report
tool only accepts a full calendar year. Prompt #2 is now recorded (list_orders, 23 orders
for cus-002); no new answer was recorded for prompt 11, so #11 keeps its earlier failure.

## Summary

| Client | First pass | Final pass |
|--------|-----------|------------|
| Claude (claude.ai) | Not fully recorded | 27/30 recorded (failures #6, #11, #23) |
| ChatGPT | 25/30 recorded on 2026-12-09 | 25/30 recorded on 2026-12-09 |

Claude re-run on 2026-12-10: #7, #8, #13, #15, #16, #26, #27 and #28 now pass; #23 still fails with `get_sales_summary`. Prompt #2 is now recorded (list_orders, 23 orders for cus-002).

ChatGPT results are from the earlier run. Do not change a ChatGPT `F` to `P` because Claude now passes; re-run that prompt in ChatGPT first.

I will re-run all 30 prompts in both Claude and ChatGPT after I submit the hackathon, and replace this table with the new first-pass and final results.

Recorded tool-choice failures: #6 and #11 in both clients (used `list_orders` instead of the expected tool), and #23 in both clients (retrieved a summary instead of generating a report, because the tool only accepts a calendar year).

## What failed and what I changed

`find_products` failed prompt 13 in both clients. Its old description read like a
search primitive ("products whose descriptions are semantically similar to the
query"), so a vague request such as "Find me something for breakfast" did not look
like a catalogue question. I rewrote the description to say it must be called for
any question about what the company sells, and to list vague requests as examples.
ChatGPT then called it for both product prompts. Claude called it for prompt 14 on
2026-12-09 and for prompt 13 on 2026-12-10.

## Note on write tools

Some prompts (create_order, add_to_draft, clear_draft, submit_draft, invite_member,
update_company_settings, add_policy_document, approve_report) really write. Each one
should ask for confirmation first; if a client cannot show the confirmation prompt,
record that in Notes rather than working around it.
