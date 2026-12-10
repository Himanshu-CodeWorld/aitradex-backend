// src/routes/ai.routes.js
"use strict";

const express = require("express");

const {
  chatWithAi,
  listChats,
  getChat,
  deleteChat,
  exportReportPdf,
} = require("../controllers/ai.controller");

const firebaseAuthMiddleware = require("../middleware/firebaseAuth.middleware");

const router = express.Router();

// Protect all AI routes
router.use(firebaseAuthMiddleware);

// Chat history
router.get("/chats", listChats);
router.get("/chats/:chatId", getChat);
router.delete("/chats/:chatId", deleteChat);

// AI chat
router.post("/chat", chatWithAi);

// Export AI report as PDF
router.post("/report/pdf", exportReportPdf);

module.exports = router;