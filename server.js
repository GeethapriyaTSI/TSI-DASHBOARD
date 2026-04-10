// server.js — TSI Financial Dashboard v7.8
// Changes from v7.7:
//   FIX: getEfficiencyData() — costPerEmp and netRevPerEmp now preserve 2 decimal places
//        Old: Math.round(totalOpex / safeHc) → 4707   ❌ loses .03
//        New: parseFloat((totalOpex / safeHc).toFixed(2)) → 4707.03 ✅
 
require('dotenv').config();
 
const express  = require("express");
const cors     = require("cors");
const { Pool } = require("pg");
 
const app  = express();
const PORT = process.env.PORT || 5000;
 
app.use(cors({ origin: "*" }));
app.use(express.json());
 
const pool = new Pool({
  host:     process.env.DB_HOST     || "localhost",
  port:     process.env.DB_PORT     || 5433,
  database: process.env.DB_NAME     || "pnl_dashboard_db",
  user:     process.env.DB_USER     || "postgres",
  password: process.env.DB_PASSWORD || "abc123",
});
 
pool.connect((err, client, release) => {
  if (err) console.error("❌ DB Error:", err.message);
  else { console.log("✅ Connected to PostgreSQL"); release(); }
});
 
const run = (sql, p) => pool.query(sql, p).then(r => r.rows);
 
const QUARTER_MONTHS = {
  Q1: ["JAN","FEB","MAR"], Q2: ["APR","MAY","JUN"],
  Q3: ["JUL","AUG","SEP"], Q4: ["OCT","NOV","DEC"],
  H1: ["JAN","FEB","MAR","APR","MAY","JUN"],
  H2: ["JUL","AUG","SEP","OCT","NOV","DEC"],
};
const MONTH_ORDER = ["JAN","FEB","MAR","APR","MAY","JUN","JUL","AUG","SEP","OCT","NOV","DEC"];
 
function getLast3Months(month, year) {
  const idx = MONTH_ORDER.indexOf(month.toUpperCase());
  const result = [];
  for (let i = 2; i >= 0; i--) {
    let mIdx = idx - i; let y = year;
    if (mIdx < 0) { mIdx += 12; y = year - 1; }
    result.push({ month: MONTH_ORDER[mIdx], year: y });
  }
  return result;
}
 
function buildMonthsWhere(monthYearList) {
  const conditions = monthYearList.map(
    (_, i) => `(month = $${i*2+1} AND year = $${i*2+2})`
  ).join(" OR ");
  const params = monthYearList.flatMap(m => [m.month, m.year]);
  return { conditions, params };
}
 
// ── Core P&L ─────────────────────────────────────────────────────
async function getPnlData(monthYearList) {
  const { conditions, params } = buildMonthsWhere(monthYearList);
 
  const sumRows = await run(
    `SELECT revenue_items, SUM(value) AS total
     FROM pnl_data_full
     WHERE scenario IN ('ACT','FCSTACT') AND timeline = 'PERIODIC'
       AND (${conditions})
       AND revenue_items IN (
         'Gross Revenue','Cost of Sales','Total OPEX','Net Revenue','Total Headcount'
       )
     GROUP BY revenue_items`, params
  );
  const m = {};
  sumRows.forEach(r => { m[r.revenue_items] = parseFloat(r.total) || 0; });
 
  const gr   = m["Gross Revenue"] || 0;
  const cogs = m["Cost of Sales"] || 0;
  const opex = m["Total OPEX"]    || 0;
  const nr   = m["Net Revenue"]   || (gr - cogs);
 
  const ebita    = gr - cogs - opex;
  const ebitaPct = nr > 0 ? (ebita / nr) * 100 : 0;
 
  const perMonthRows = await run(
    `SELECT month, year,
            SUM(CASE WHEN revenue_items='Gross Revenue'   THEN value ELSE 0 END) AS gr,
            SUM(CASE WHEN revenue_items='Total OPEX'      THEN value ELSE 0 END) AS opex,
            SUM(CASE WHEN revenue_items='Net Revenue'     THEN value ELSE 0 END) AS nr,
            SUM(CASE WHEN revenue_items='Total Headcount' THEN value ELSE 0 END) AS hc
     FROM pnl_data_full
     WHERE scenario IN ('ACT','FCSTACT') AND timeline = 'PERIODIC'
       AND (${conditions})
       AND revenue_items IN (
         'Gross Revenue','Cost of Sales','Total OPEX','Net Revenue','Total Headcount'
       )
     GROUP BY month, year`, params
  );
 
  const activeMonths = perMonthRows.filter(r =>
    (parseFloat(r.gr)   || 0) > 0 ||
    (parseFloat(r.opex) || 0) > 0 ||
    (parseFloat(r.hc)   || 0) > 0 ||
    (parseFloat(r.nr)   || 0) > 0
  );
  const validMonths    = activeMonths.length > 0 ? activeMonths : perMonthRows;
  const monthsWithData = validMonths.length || 1;
 
  const headCountRaw = validMonths.reduce((s, r) => s + (parseFloat(r.hc)||0), 0);
  const headCount    = monthsWithData > 0 ? Math.round(headCountRaw / monthsWithData) : 0;
 
  return {
    grossRevenue: gr,
    cogs,
    netRevenue:   nr,
    opex,
    ebita,
    ebitaPct,
    headCount,
    monthsWithData,
  };
}
 
// ── Efficiency ────────────────────────────────────────────────────
// v7.8 FIX: costPerEmp and netRevPerEmp preserve 2 decimal places
async function getEfficiencyData(monthYearList) {
  const { conditions, params } = buildMonthsWhere(monthYearList);
  const rows = await run(
    `SELECT revenue_items, month, year, SUM(value) AS total
     FROM pnl_data_full
     WHERE scenario IN ('ACT','FCSTACT') AND timeline = 'PERIODIC'
       AND (${conditions})
       AND revenue_items IN ('Gross Revenue','Net Revenue','Total Headcount','Total OPEX')
     GROUP BY revenue_items, month, year`, params
  );
 
  const byMonth = {};
  rows.forEach(r => {
    const key = `${r.year}-${r.month}`;
    if (!byMonth[key]) byMonth[key] = {};
    byMonth[key][r.revenue_items] = parseFloat(r.total) || 0;
  });
 
  const allMonths    = Object.values(byMonth);
  const activeMonths = allMonths.filter(m =>
    (m["Gross Revenue"]||0) > 0 || (m["Total OPEX"]||0) > 0 ||
    (m["Total Headcount"]||0) > 0 || (m["Net Revenue"]||0) > 0
  );
  const validEffMonths = activeMonths.length > 0 ? activeMonths : allMonths;
  const monthsWithData = validEffMonths.length || 1;
 
  const totalOpex = validEffMonths.reduce((s,m) => s + (m["Total OPEX"]||0), 0);
  const totalNr   = validEffMonths.reduce((s,m) => s + (m["Net Revenue"]||0), 0);
  const totalGr   = validEffMonths.reduce((s,m) => s + (m["Gross Revenue"]||0), 0);
 
  const totalHcRaw   = validEffMonths.reduce((s,m) => s + (m["Total Headcount"]||0), 0);
  const hcForDisplay = Math.round(totalHcRaw / monthsWithData);
  const hcForCalc    = totalHcRaw / monthsWithData;
  const safeHc       = hcForCalc || 1;
 
  return {
    headCount:    hcForDisplay,
    costPerEmp:   parseFloat((totalOpex / safeHc).toFixed(2)),
    netRevPerEmp: parseFloat((totalNr   / safeHc).toFixed(2)),
    revPerEmp:    parseFloat((totalGr   / safeHc).toFixed(2)),
    monthsWithData,
  };
}
 
// ── Ratios ────────────────────────────────────────────────────────
async function getRatiosData(monthYearList) {
  const { conditions, params } = buildMonthsWhere(monthYearList);
 
  const RATIO_ITEMS = [
    "Maintenance (>4)",
    "Sales & Marketing (>1.5)",
    "R&D (>1)",
    "Professional Services (>2)",
    "Administration (<15%)",
  ];
  const ADMIN_KEY = "Administration (<15%)";
  const placeholders = RATIO_ITEMS.map((_, i) => `$${params.length + i + 1}`).join(",");
 
  const rows = await run(
    `SELECT revenue_items, month, year, SUM(value) AS total
     FROM pnl_data_full
     WHERE scenario IN ('ACT','FCSTACT') AND timeline = 'PERIODIC'
       AND (${conditions})
       AND type = 'KPIs'
       AND revenue_items IN (${placeholders})
     GROUP BY revenue_items, month, year`,
    [...params, ...RATIO_ITEMS]
  );
 
  const itemMonths = {};
  rows.forEach(r => {
    const key = r.revenue_items;
    if (!itemMonths[key]) itemMonths[key] = [];
    itemMonths[key].push(parseFloat(r.total) || 0);
  });
 
  const ratios = {};
  RATIO_ITEMS.forEach(key => {
    const monthVals = itemMonths[key] || [];
    let val;
    if (monthVals.length === 0) {
      val = 0;
    } else if (monthVals.length === 1) {
      val = monthVals[0];
    } else {
      const activeVals = monthVals.filter(v => v > 0);
      const divisor    = activeVals.length > 0 ? activeVals.length : monthVals.length;
      val = monthVals.reduce((s, v) => s + v, 0) / divisor;
    }
    if (key === ADMIN_KEY) {
      ratios[key] = { display: parseFloat((val * 100).toFixed(2)), isPercent: true };
    } else {
      ratios[key] = { display: parseFloat(val.toFixed(2)), isPercent: false };
    }
  });
 
  return ratios;
}
 
// ── Revenue breakdown ─────────────────────────────────────────────
async function getRevBreakdown(monthYearList) {
  const { conditions, params } = buildMonthsWhere(monthYearList);
  const rows = await run(
    `SELECT revenue_items, SUM(value) AS total
     FROM pnl_data_full
     WHERE scenario IN ('ACT','FCSTACT') AND timeline = 'PERIODIC'
       AND (${conditions})
       AND revenue_items IN (
         'License Revenue','Professional Services Revenue',
         'Maintenance and other recurring revenue',
         'Hardware & Other Revenue','Flowthrough Revenue','Intercompany Sales'
       )
       AND type = 'Gross Revenue'
     GROUP BY revenue_items ORDER BY SUM(value) DESC`, params
  );
  const nameMap = { "Professional Services Revenue": "Professional Revenue" };
  const result  = {};
  rows.forEach(r => {
    result[nameMap[r.revenue_items] || r.revenue_items] = parseFloat(r.total) || 0;
  });
  return result;
}
 
// ── COGS breakdown ────────────────────────────────────────────────
async function getCogsBreakdown(monthYearList) {
  const { conditions, params } = buildMonthsWhere(monthYearList);
  const rows = await run(
    `SELECT revenue_items, SUM(value) AS total
     FROM pnl_data_full
     WHERE scenario IN ('ACT','FCSTACT') AND timeline = 'PERIODIC'
       AND (${conditions})
       AND revenue_items IN (
         'License COGS','PS COGS','Maintenance COGS',
         'Hardware & Other COGS','Flowthrough Costs','Intercompany COGS'
       )
       AND type = 'COGS'
     GROUP BY revenue_items ORDER BY SUM(value) DESC`, params
  );
  const result = {};
  rows.forEach(r => { result[r.revenue_items] = parseFloat(r.total) || 0; });
  return result;
}
 
// ── OPEX breakdown ────────────────────────────────────────────────
async function getOpexBreakdown(monthYearList) {
  const { conditions, params } = buildMonthsWhere(monthYearList);
  const rows = await run(
    `SELECT revenue_items, SUM(value) AS total
     FROM pnl_data_full
     WHERE scenario IN ('ACT','FCSTACT') AND timeline = 'PERIODIC'
       AND (${conditions})
       AND revenue_items IN (
         'Professional Services','General & Administration',
         'Maintenance','Research & Development',
         'Sales & Marketing','Intercompany Expenses'
       )
       AND type = 'Total OPEX'
     GROUP BY revenue_items ORDER BY SUM(value) DESC`, params
  );
  const result = {};
  rows.forEach(r => { result[r.revenue_items] = parseFloat(r.total) || 0; });
  return result;
}
 
// ── Expense items ─────────────────────────────────────────────────
async function getExpenseItems(monthYearList) {
  const { conditions, params } = buildMonthsWhere(monthYearList);
  const rows = await run(
    `SELECT revenue_items, SUM(value) AS total
     FROM pnl_data_full
     WHERE scenario IN ('ACT','FCSTACT') AND timeline = 'PERIODIC'
       AND (${conditions})
       AND type = 'Total OPEX'
       AND revenue_items IN (
         '6200_10 - Salaries',
         '6240_10 - Contract Services',
         '6210_BEN1 - Benefits and Payroll Taxes excl Severance',
         '6540_TRAV - Travel',
         '6220_PERFBONUS - Performance Bonuses',
         'DIR_COSTBONUS - Direct Costs bonus'
       )
     GROUP BY revenue_items`, params
  );
  const m = {};
  rows.forEach(r => { m[r.revenue_items] = parseFloat(r.total) || 0; });
  return {
    salaries:         m["6200_10 - Salaries"] || 0,
    contractServices: m["6240_10 - Contract Services"] || 0,
    benefits:         m["6210_BEN1 - Benefits and Payroll Taxes excl Severance"] || 0,
    travel:           m["6540_TRAV - Travel"] || 0,
    bonusAccrual:     (m["6220_PERFBONUS - Performance Bonuses"] || 0) +
                      (m["DIR_COSTBONUS - Direct Costs bonus"]   || 0),
  };
}
 
// ── Headcount breakdown by department ────────────────────────────
async function getHcBreakdown(monthYearList) {
  const { conditions, params } = buildMonthsWhere(monthYearList);
 
  const DEPT_ORDER = [
    "Professional Services",
    "Maintenance",
    "Sales & Marketing",
    "Research & Development",
    "General & Administrative",
  ];
 
  const rows = await run(
    `SELECT revenue_type, month, year, SUM(value) AS total
     FROM pnl_data_full
     WHERE scenario IN ('ACT','FCSTACT') AND timeline = 'PERIODIC'
       AND (${conditions})
       AND type = 'Total Headcount'
       AND revenue_items != 'Total Headcount'
     GROUP BY revenue_type, month, year`, params
  );
 
  const deptMonths = {};
  rows.forEach(r => {
    const key = (r.revenue_type || "").replace(/\.+$/, "").trim();
    if (!key) return;
    if (!deptMonths[key]) deptMonths[key] = [];
    const v = parseFloat(r.total || 0);
    if (v > 0) deptMonths[key].push(v);
  });
 
  const result = {};
  DEPT_ORDER.forEach(dept => {
    const monthVals = deptMonths[dept] || [];
    if (monthVals.length === 0) {
      result[dept] = 0;
    } else if (monthVals.length === 1) {
      result[dept] = Math.round(monthVals[0]);
    } else {
      result[dept] = Math.round(monthVals.reduce((s, v) => s + v, 0) / monthVals.length);
    }
  });
 
  return result;
}
 
// ══════════════════════════════════════════════════════════════════
// API ROUTES
// ══════════════════════════════════════════════════════════════════
 
app.get("/api/health", (req, res) => res.json({ status: "ok", version: "7.8" }));
 
// pnl
app.get("/api/pnl", async (req, res) => {
  const { month, year } = req.query;
  try { res.json(await getPnlData([{ month: month.toUpperCase(), year: +year }])); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.get("/api/pnl/quarter", async (req, res) => {
  const { quarter, year } = req.query;
  try {
    const months = (QUARTER_MONTHS[quarter.toUpperCase()] || []).map(m => ({ month: m, year: +year }));
    res.json(await getPnlData(months));
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get("/api/pnl/last3", async (req, res) => {
  const { month, year } = req.query;
  try { res.json(await getPnlData(getLast3Months(month.toUpperCase(), +year))); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
 
// efficiency
app.get("/api/efficiency", async (req, res) => {
  const { month, year } = req.query;
  try { res.json(await getEfficiencyData([{ month: month.toUpperCase(), year: +year }])); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.get("/api/efficiency/quarter", async (req, res) => {
  const { quarter, year } = req.query;
  try {
    const months = (QUARTER_MONTHS[quarter.toUpperCase()] || []).map(m => ({ month: m, year: +year }));
    res.json(await getEfficiencyData(months));
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get("/api/efficiency/last3", async (req, res) => {
  const { month, year } = req.query;
  try { res.json(await getEfficiencyData(getLast3Months(month.toUpperCase(), +year))); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
 
// ratios
app.get("/api/ratios", async (req, res) => {
  const { month, year } = req.query;
  try { res.json(await getRatiosData([{ month: month.toUpperCase(), year: +year }])); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.get("/api/ratios/quarter", async (req, res) => {
  const { quarter, year } = req.query;
  try {
    const months = (QUARTER_MONTHS[quarter.toUpperCase()] || []).map(m => ({ month: m, year: +year }));
    res.json(await getRatiosData(months));
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get("/api/ratios/last3", async (req, res) => {
  const { month, year } = req.query;
  try { res.json(await getRatiosData(getLast3Months(month.toUpperCase(), +year))); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
 
// revenue-breakdown
app.get("/api/revenue-breakdown", async (req, res) => {
  const { month, year } = req.query;
  try { res.json(await getRevBreakdown([{ month: month.toUpperCase(), year: +year }])); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.get("/api/revenue-breakdown/quarter", async (req, res) => {
  const { quarter, year } = req.query;
  try {
    const months = (QUARTER_MONTHS[quarter.toUpperCase()] || []).map(m => ({ month: m, year: +year }));
    res.json(await getRevBreakdown(months));
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get("/api/revenue-breakdown/last3", async (req, res) => {
  const { month, year } = req.query;
  try { res.json(await getRevBreakdown(getLast3Months(month.toUpperCase(), +year))); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
 
// cogs-breakdown
app.get("/api/cogs-breakdown", async (req, res) => {
  const { month, year } = req.query;
  try { res.json(await getCogsBreakdown([{ month: month.toUpperCase(), year: +year }])); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.get("/api/cogs-breakdown/quarter", async (req, res) => {
  const { quarter, year } = req.query;
  try {
    const months = (QUARTER_MONTHS[quarter.toUpperCase()] || []).map(m => ({ month: m, year: +year }));
    res.json(await getCogsBreakdown(months));
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get("/api/cogs-breakdown/last3", async (req, res) => {
  const { month, year } = req.query;
  try { res.json(await getCogsBreakdown(getLast3Months(month.toUpperCase(), +year))); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
 
// opex-breakdown
app.get("/api/opex-breakdown", async (req, res) => {
  const { month, year } = req.query;
  try { res.json(await getOpexBreakdown([{ month: month.toUpperCase(), year: +year }])); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.get("/api/opex-breakdown/quarter", async (req, res) => {
  const { quarter, year } = req.query;
  try {
    const months = (QUARTER_MONTHS[quarter.toUpperCase()] || []).map(m => ({ month: m, year: +year }));
    res.json(await getOpexBreakdown(months));
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get("/api/opex-breakdown/last3", async (req, res) => {
  const { month, year } = req.query;
  try { res.json(await getOpexBreakdown(getLast3Months(month.toUpperCase(), +year))); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
 
// expense-items
app.get("/api/expense-items", async (req, res) => {
  const { month, year } = req.query;
  try { res.json(await getExpenseItems([{ month: month.toUpperCase(), year: +year }])); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.get("/api/expense-items/quarter", async (req, res) => {
  const { quarter, year } = req.query;
  try {
    const months = (QUARTER_MONTHS[quarter.toUpperCase()] || []).map(m => ({ month: m, year: +year }));
    res.json(await getExpenseItems(months));
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get("/api/expense-items/last3", async (req, res) => {
  const { month, year } = req.query;
  try { res.json(await getExpenseItems(getLast3Months(month.toUpperCase(), +year))); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
 
// drilldown
app.get("/api/drilldown", async (req, res) => {
  const { month, year, type, revenue_type } = req.query;
  try {
    const typeMap = { "Gross Revenue":"Gross Revenue", "COGS":"COGS", "Total OPEX":"Total OPEX" };
    const rows = await run(
      `SELECT revenue_items AS label, COALESCE(SUM(value), 0) AS total
       FROM pnl_data_full
       WHERE scenario IN ('ACT','FCSTACT') AND timeline = 'PERIODIC'
         AND month = $1 AND year = $2 AND type = $3 AND revenue_type = $4
         AND revenue_items NOT IN (
           'Gross Revenue','License Revenue','Professional Services Revenue',
           'Maintenance and other recurring revenue','Hardware & Other Revenue',
           'Flowthrough Revenue','Intercompany Sales','Net Revenue',
           'Cost of Sales','License COGS','PS COGS','Maintenance COGS',
           'Hardware & Other COGS','Flowthrough Costs','Intercompany COGS',
           'Total OPEX','Professional Services','Maintenance',
           'Research & Development','Sales & Marketing',
           'General & Administration','Depreciation','Intercompany Expenses',
           'Total Headcount'
         )
       GROUP BY revenue_items
       ORDER BY ABS(SUM(value)) DESC, revenue_items ASC`,
      [month.toUpperCase(), +year, typeMap[type] || type, revenue_type]
    );
    const result = {};
    rows.forEach(r => { if (r.label) result[r.label] = parseFloat(r.total) || 0; });
    res.json(result);
  } catch (e) {
    console.error("Drilldown error:", e.message);
    res.status(500).json({ error: e.message });
  }
});
 
// chart-data
app.get("/api/chart-data", async (req, res) => {
  try {
    const rows = await run(
      `SELECT year, month, revenue_items, SUM(value) AS total
       FROM pnl_data_full
       WHERE scenario IN ('ACT','FCSTACT') AND timeline = 'PERIODIC'
         AND revenue_items IN ('Gross Revenue','Cost of Sales','Total OPEX')
       GROUP BY year, month, revenue_items ORDER BY year, month`, []
    );
    const map = {};
    rows.forEach(r => {
      const key = `${r.year}-${r.month}`;
      if (!map[key]) map[key] = {
        period: `${r.month} ${r.year}`, year: +r.year, month: r.month,
        grossRevenue: 0, cogs: 0, opex: 0,
      };
      if (r.revenue_items === "Gross Revenue") map[key].grossRevenue = parseFloat(r.total) || 0;
      if (r.revenue_items === "Cost of Sales") map[key].cogs         = parseFloat(r.total) || 0;
      if (r.revenue_items === "Total OPEX")    map[key].opex         = parseFloat(r.total) || 0;
    });
    res.json(Object.values(map).sort((a, b) =>
      a.year !== b.year ? a.year - b.year : MONTH_ORDER.indexOf(a.month) - MONTH_ORDER.indexOf(b.month)
    ));
  } catch (e) { res.status(500).json({ error: e.message }); }
});
 
// headcount-breakdown
app.get("/api/headcount-breakdown", async (req, res) => {
  const { month, year } = req.query;
  try { res.json(await getHcBreakdown([{ month: month.toUpperCase(), year: +year }])); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.get("/api/headcount-breakdown/quarter", async (req, res) => {
  const { quarter, year } = req.query;
  try {
    const months = (QUARTER_MONTHS[quarter.toUpperCase()] || []).map(m => ({ month: m, year: +year }));
    res.json(await getHcBreakdown(months));
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get("/api/headcount-breakdown/last3", async (req, res) => {
  const { month, year } = req.query;
  try { res.json(await getHcBreakdown(getLast3Months(month.toUpperCase(), +year))); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
 
app.listen(PORT, () => {
  console.log(`\n🚀 TSI Dashboard API v7.8 → http://localhost:${PORT}`);
  console.log(`   Health:  http://localhost:${PORT}/api/health`);
  console.log(`   Ratios:  http://localhost:${PORT}/api/ratios?month=APR&year=2025`);
  console.log(`   Efficiency: http://localhost:${PORT}/api/efficiency?month=APR&year=2025\n`);
});
 