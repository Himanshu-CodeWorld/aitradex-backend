"use strict";

const upstoxReportService = require("../upstox/upstox.report.service");
const { generateGroqResponse, GROQ_MODEL } = require("../services/groq.service");

const REPORT_SYSTEM_PROMPT = `You are AiTradeX's Indian-equity research analyst. Produce cautious, evidence-based educational research, not personalised financial advice.
Return ONLY valid JSON. Do not use markdown fences or text outside JSON.
Never invent market prices, ratios, financial results, shareholding, news, indicators, targets, stop-losses, dates or probabilities. Use null or [] when source data is missing. Distinguish facts from interpretation. The report must not promise returns.
Decision must be one of BUY, HOLD, WAIT, SELL, AVOID, INCONCLUSIVE. BUY/SELL must be justified by the supplied evidence. If coverage is insufficient, use WAIT or INCONCLUSIVE.
Horizon must be a practical period such as Intraday, 1-5 trading days, 1-4 weeks, 1-3 months, 3-12 months, or Long term; explain that this is an analytical timeframe, not a prediction that the event will occur then.
Targets and stopLoss must be numeric or null. Only provide them if supported by supplied data and a clearly explained method. Never fabricate them.`;

function parseJson(text) {
  const raw = String(text || "").trim();
  const unfenced = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const start = unfenced.indexOf("{");
  const end = unfenced.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("AI did not return a JSON report.");
  return JSON.parse(unfenced.slice(start, end + 1));
}

function cleanList(value) {
  return Array.isArray(value) ? value.map((item) => String(item || "").trim()).filter(Boolean).slice(0, 12) : [];
}

function normalizeReport(ai, market) {
  const quote = market.quote || {};
  const decision = String(ai.decision || "INCONCLUSIVE").toUpperCase();
  const allowed = ["BUY", "HOLD", "WAIT", "SELL", "AVOID", "INCONCLUSIVE"];
  return {
    schemaVersion: 1,
    symbol: market.symbol,
    company: market.name,
    exchange: "NSE",
    source: "Upstox market/fundamental data + GROQ AI analysis",
    generatedAt: new Date().toISOString(),
    marketDataUpdatedAt: market.updatedAt || null,
    decision: allowed.includes(decision) ? decision : "INCONCLUSIVE",
    horizon: String(ai.horizon || "Not enough data to set a reliable horizon"),
    confidence: ["LOW", "MODERATE", "HIGH"].includes(String(ai.confidence || "").toUpperCase()) ? String(ai.confidence).toUpperCase() : "LOW",
    confidenceReason: String(ai.confidenceReason || "Confidence is limited by the available data."),
    currentPrice: Number(quote.last_price) > 0 ? Number(quote.last_price) : null,
    changePercent: Number.isFinite(Number(quote.change_percent)) ? Number(quote.change_percent) : null,
    targetPrice: Number.isFinite(Number(ai.targetPrice)) && ai.targetPrice !== null ? Number(ai.targetPrice) : null,
    stopLoss: Number.isFinite(Number(ai.stopLoss)) && ai.stopLoss !== null ? Number(ai.stopLoss) : null,
    summary: String(ai.summary || "A complete conclusion could not be generated from the available evidence."),
    reasons: cleanList(ai.reasons),
    technicalAnalysis: String(ai.technicalAnalysis || "Technical data was not available for this report."),
    fundamentalAnalysis: String(ai.fundamentalAnalysis || "Fundamental analysis is limited to the fields supplied below."),
    valuation: String(ai.valuation || "Valuation conclusion unavailable."),
    financials: market.financials || {},
    ratios: market.ratios || {},
    shareholding: market.shareholding || {},
    returns: market.returns || [],
    volumes: market.volumes || [],
    priceVolumeAnalysis: String(ai.priceVolumeAnalysis || ""),
    newsDrivers: cleanList(ai.newsDrivers),
    entryConsiderations: cleanList(ai.entryConsiderations),
    risks: cleanList(ai.risks),
    scenarios: Array.isArray(ai.scenarios) ? ai.scenarios.slice(0, 3) : [],
    positionAssessment: String(ai.positionAssessment || "No personal holding details were supplied."),
    monitorNext: cleanList(ai.monitorNext),
    dataCoverage: Array.isArray(ai.dataCoverage) ? ai.dataCoverage.slice(0, 20) : [],
    disclaimer: "AI-generated educational research only. Not a guarantee or personalised investment advice. Verify current market data and consult a SEBI-registered investment adviser where appropriate.",
    rawMarketData: market,
  };
}

async function generateStockReport(req, res) {
  try {
    // The parent /api/ai router MUST apply Firebase authentication middleware.
    if (!req.userId) return res.status(401).json({ success: false, message: "Authentication required." });
    const symbol = String(req.body?.symbol || "").trim().toUpperCase();
    const instrumentKey = String(req.body?.instrumentKey || req.body?.instrument_key || "").trim();
    const isin = String(req.body?.isin || "").trim();
    const company = String(req.body?.company || "").trim();
    const horizon = String(req.body?.horizon || "3-12 months").slice(0, 80);
    const ownership = req.body?.position && typeof req.body.position === "object" ? req.body.position : null;
    if (!symbol && !instrumentKey && !isin) return res.status(400).json({ success: false, message: "Stock symbol or instrument key is required." });

    const marketResult = await upstoxReportService.getReport({ symbol, instrumentKey, isin });
    if (!marketResult?.success || !marketResult?.data) throw new Error("Upstox did not return usable stock data.");
    const market = marketResult.data;
    const prompt = `Create a complete report for ${company || market.name || market.symbol} (${market.symbol}).
Requested analytical horizon: ${horizon}.
User position context: ${JSON.stringify(ownership || { ownsStock: false })}.
VERIFIED MARKET DATA FROM UPSTOX (JSON):\n${JSON.stringify(market, null, 2)}

Return JSON with exactly these keys and types:
{
 "decision":"BUY|HOLD|WAIT|SELL|AVOID|INCONCLUSIVE",
 "horizon":"string",
 "confidence":"LOW|MODERATE|HIGH",
 "confidenceReason":"string",
 "summary":"string",
 "reasons":["string"],
 "technicalAnalysis":"string",
 "fundamentalAnalysis":"string",
 "valuation":"string",
 "priceVolumeAnalysis":"string",
 "newsDrivers":["string"],
 "entryConsiderations":["string"],
 "targetPrice":null,
 "stopLoss":null,
 "risks":["string"],
 "scenarios":[{"name":"Bull/Base/Bear","assumption":"string","targetPrice":null,"timeframe":"string"}],
 "positionAssessment":"string",
 "monitorNext":["string"],
 "dataCoverage":["string"]
}

Use only the verified JSON above for numeric facts. If there are no news articles in the data, newsDrivers must be []. Do not invent technical indicators: candles/indicator series are not included in this endpoint. Ratios and historical financial rows may be discussed only when present. If price/financial coverage is weak, choose WAIT or INCONCLUSIVE and leave targetPrice/stopLoss null. Explain why the user should BUY, HOLD, WAIT, SELL or AVOID, and how long the analytical setup is relevant. Do not use an unsupported numerical price level.`;

    const completion = await generateGroqResponse({
      messages: [{ role: "system", content: REPORT_SYSTEM_PROMPT }, { role: "user", content: prompt }],
      temperature: 0.15,
      maxTokens: 2400,
    });
    const parsed = parseJson(completion);
    const report = normalizeReport(parsed, market);
    return res.status(200).json({ success: true, model: GROQ_MODEL, report });
  } catch (error) {
    console.error("[AiTradeX Stock Report]", error.message);
    const status = Number.isInteger(error.statusCode) && error.statusCode >= 400 && error.statusCode < 600 ? error.statusCode : 502;
    return res.status(status).json({ success: false, message: error.message || "Unable to generate the stock report." });
  }
}

module.exports = { generateStockReport };
