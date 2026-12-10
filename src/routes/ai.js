const express = require("express");
const router = express.Router();
const aiController = require("../controllers/aiController");

router.post("/ask", aiController.ask);
router.post("/stream", aiController.stream);
router.post("/summarize", aiController.summarize);
router.post("/speech", aiController.speech);

module.exports = router;
