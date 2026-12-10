// Add this to your EXISTING src/routes/ai.routes.js (or equivalent).
// Keep the same Firebase authentication middleware already used by /ai/chat.
const { generateStockReport } = require("../controllers/stock-report.controller");

// Example, inside the existing authenticated router:
router.post("/stock-report", requireFirebaseAuth, generateStockReport);

// Endpoint: POST /api/ai/stock-report
// Body: { "symbol":"RELIANCE", "instrumentKey":"NSE_EQ|INE002A01018", "horizon":"3-12 months" }
// If your auth middleware has a different name, use that existing middleware.
