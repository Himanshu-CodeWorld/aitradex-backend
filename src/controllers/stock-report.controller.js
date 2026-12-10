"use strict";

const upstoxReportService = require("../upstox/upstox.report.service");
const { generateGroqResponse, GROQ_MODEL } = require("../services/groq.service");

const ALLOWED_DECISIONS = new Set([
  "BUY", "HOLD", "WAIT", "SELL", "AVOID", "INCONCLUSIVE",
]);
const ALLOWED_CONFIDENCE = new Set(["LOW", "MODERATE", "HIGH"]);

const REPORT_SYSTEM_PROMPT = `
You are AiTradeX's Indian-equity research analyst.
Produce cautious, evidence-based educational research, not personalised financial advice.
Return ONLY valid JSON. Do not use markdown fences or text outside JSON.
Never invent market prices, financial results, ratios, shareholding, news, technical indicators,
targets, stop-losses, dates, probabilities, or historical values.
Use null for missing scalar values and [] for missing lists.
Clearly distinguish verified facts from interpretation.
Decision must be BUY, HOLD, WAIT, SELL, AVOID, or INCONCLUSIVE.
If evidence is incomplete or stale, prefer WAIT or INCONCLUSIVE.
BUY/SELL must be justified by supplied evidence.
Targets and stopLoss must be numeric or null, and may only be supplied when supported by
a clearly stated method and the supplied data.
Never promise returns.
`;

function parseJson(value) {
  const raw = String(value ?? "").trim();
  const unfenced = raw
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "");
  const start = unfenced.indexOf("{");
  const end = unfenced.lastIndexOf("}");

  if (start < 0 || end <= start) {
    throw new Error("AI did not return a valid JSON report.");
  }

  return JSON.parse(unfenced.slice(start, end + 1));
}

function cleanText(value, fallback = "") {
  return typeof value === "string" && value.trim()
    ? value.trim()
    : fallback;
}

function cleanList(value, max = 12) {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      if (typeof item === "string") return item.trim();
      if (item && typeof item === "object") {
        return cleanText(item.text || item.name || item.description);
      }
      return "";
    })
    .filter(Boolean)
    .slice(0, max);
}

function finiteNumberOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function positiveNumberOrNull(value) {
  const number = finiteNumberOrNull(value);
  return number !== null && number > 0 ? number : null;
}

function normalizeReport(ai, market) {
  const source = ai && typeof ai === "object" ? ai : {};
  const quote = market?.quote && typeof market.quote === "object"
    ? market.quote
    : {};

  const rawDecision = cleanText(source.decision, "INCONCLUSIVE").toUpperCase();
  const rawConfidence = cleanText(source.confidence, "LOW").toUpperCase();

  return {
    schemaVersion: 2,
    symbol: cleanText(market?.symbol, ""),
    company: cleanText(market?.name, ""),
    exchange: cleanText(market?.exchange, "NSE"),
    source: cleanText(market?.source, "Upstox data with GROQ analysis"),
    generatedAt: new Date().toISOString(),
    marketDataUpdatedAt: market?.updatedAt || null,

    decision: ALLOWED_DECISIONS.has(rawDecision) ? rawDecision : "INCONCLUSIVE",
    horizon: cleanText(source.horizon, "Insufficient evidence to set a reliable timeframe."),
    confidence: ALLOWED_CONFIDENCE.has(rawConfidence) ? rawConfidence : "LOW",
    confidenceReason: cleanText(
      source.confidenceReason,
      "Confidence is limited by the available data."
    ),

    currentPrice: positiveNumberOrNull(quote.last_price),
    changePercent: finiteNumberOrNull(quote.change_percent),
    targetPrice: positiveNumberOrNull(source.targetPrice),
    stopLoss: positiveNumberOrNull(source.stopLoss),

    summary: cleanText(
      source.summary,
      "A complete conclusion could not be generated from the available evidence."
    ),
    reasons: cleanList(source.reasons),
    technicalAnalysis: cleanText(
      source.technicalAnalysis,
      "Technical analysis is unavailable because sufficient indicator/candle data was not supplied."
    ),
    fundamentalAnalysis: cleanText(
      source.fundamentalAnalysis,
      "Fundamental analysis is limited to the verified fields supplied below."
    ),
    valuation: cleanText(source.valuation, "Valuation conclusion unavailable."),

    // These values must come from the report data service, not from AI-generated guesses.
    financials: market?.financials && typeof market.financials === "object"
      ? market.financials : {},
    ratios: market?.ratios && typeof market.ratios === "object"
      ? market.ratios : {},
    shareholding: market?.shareholding && typeof market.shareholding === "object"
      ? market.shareholding : {},
    returns: Array.isArray(market?.returns) ? market.returns : [],
    volumes: Array.isArray(market?.volumes) ? market.volumes : [],

    priceVolumeAnalysis: cleanText(source.priceVolumeAnalysis),
    newsDrivers: cleanList(source.newsDrivers),
    entryConsiderations: cleanList(source.entryConsiderations),
    risks: cleanList(source.risks),
    scenarios: Array.isArray(source.scenarios) ? source.scenarios.slice(0, 3) : [],
    positionAssessment: cleanText(
      source.positionAssessment,
      "No personal holding details were supplied."
    ),
    monitorNext: cleanList(source.monitorNext),
    dataCoverage: cleanList(source.dataCoverage, 20),

    disclaimer:
      "AI-generated educational research only. Not a guarantee or personalised investment advice. Verify current data and consult a SEBI-registered investment adviser where appropriate.",
  };
}

async function generateStockReport(req, res) {
  try {
    // Mount this route behind Firebase authentication middleware that sets req.userId.
    if (!req.userId) {
      return res.status(401).json({
        success: false,
        message: "Authentication required. Please sign in again.",
      });
    }

    const symbol = String(req.body?.symbol || "").trim().toUpperCase();
    const instrumentKey = String(
      req.body?.instrumentKey || req.body?.instrument_key || ""
    ).trim();
    const isin = String(req.body?.isin || "").trim().toUpperCase();
    const company = String(req.body?.company || "").trim();
    const horizon = String(req.body?.horizon || "3-12 months").trim().slice(0, 80);
    const position =
      req.body?.position && typeof req.body.position === "object"
        ? req.body.position
        : null;

    if (!symbol && !instrumentKey && !isin) {
      return res.status(400).json({
        success: false,
        message: "Stock symbol, instrument key, or ISIN is required.",
      });
    }

    const marketResult = await upstoxReportService.getReport({
      symbol,
      instrumentKey,
      isin,
    });

    if (!marketResult?.success || !marketResult?.data ||
        typeof marketResult.data !== "object") {
      const error = new Error("Upstox did not return usable stock research data.");
      error.statusCode = 502;
      throw error;
    }

    const market = marketResult.data;
    const prompt = `
Prepare a detailed educational equity research report for
${company || market.name || market.symbol || symbol}.
Requested analytical horizon: ${horizon}.
Position context (may be empty): ${JSON.stringify(position || { ownsStock: false })}.

VERIFIED DATA FROM THE BACKEND DATA SERVICE:
${JSON.stringify(market, null, 2)}

Return one JSON object with these keys:
{
  "decision": "BUY|HOLD|WAIT|SELL|AVOID|INCONCLUSIVE",
  "horizon": "string",
  "confidence": "LOW|MODERATE|HIGH",
  "confidenceReason": "string",
  "summary": "string",
  "reasons": ["string"],
  "technicalAnalysis": "string",
  "fundamentalAnalysis": "string",
  "valuation": "string",
  "priceVolumeAnalysis": "string",
  "newsDrivers": ["string"],
  "entryConsiderations": ["string"],
  "targetPrice": null,
  "stopLoss": null,
  "risks": ["string"],
  "scenarios": [
    {"name":"Bull|Base|Bear","assumption":"string","targetPrice":null,"timeframe":"string"}
  ],
  "positionAssessment": "string",
  "monitorNext": ["string"],
  "dataCoverage": ["string"]
}

Rules:
- Use only supplied verified data for numerical facts.
- If news is absent, return an empty newsDrivers array.
- Do not claim technical indicators exist unless their actual values/series are in the data.
- Discuss revenue, net profit, EPS, margins, cash flow, balance sheet, valuation ratios,
  shareholding, and historical trends only if those fields are present.
- If annual/quarterly history is missing, explicitly say that it was not supplied.
- If data coverage is weak, choose WAIT or INCONCLUSIVE and leave targetPrice/stopLoss null.
- Explain the evidence behind the decision and the limits of the analysis.
- Do not produce unsupported price levels or probabilities.
`;

    const completion = await generateGroqResponse({
      messages: [
        { role: "system", content: REPORT_SYSTEM_PROMPT },
        { role: "user", content: prompt },
      ],
      temperature: 0.1,
      maxTokens: 4000,
    });

    const parsed = parseJson(completion);
    const report = normalizeReport(parsed, market);

    return res.status(200).json({
      success: true,
      model: GROQ_MODEL,
      report,
    });
  } catch (error) {
    console.error("[AiTradeX Stock Report]", {
      message: error.message,
      code: error.code || null,
      statusCode: error.statusCode || null,
    });

    const status = Number.isInteger(error.statusCode) &&
      error.statusCode >= 400 && error.statusCode < 600
      ? error.statusCode
      : 502;

    return res.status(status).json({
      success: false,
      message: error.message || "Unable to generate the stock report.",
    });
  }
}

module.exports = {
  generateStockReport,
  normalizeReport,
  parseJson,
};
