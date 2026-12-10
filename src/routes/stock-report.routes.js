// src/ai/stock-report.routes.js
"use strict";

const express = require("express");
const { generateStockReport } = require("./stock-report.controller");

const router = express.Router();

// IMPORTANT:
// Mount this router at /api/ai AFTER the application's Firebase authentication
// middleware has run. The controller requires req.userId to be populated.
router.post("/stock-report", generateStockReport);

module.exports = router;
