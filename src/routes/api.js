const express = require('express');
const multer = require('multer');
const { db } = require('../database');
const { ocrService } = require('../services/ocrService');
const { bomService } = require('../services/bomService');
const { ledgerService } = require('../services/ledgerService');
const { auditService } = require('../services/auditService');
const { exportService } = require('../services/exportService');

const router = express.Router();

// Configure Multer in-memory storage (safe & fast on both local and Vercel serverless)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const allowed = !file.mimetype || file.mimetype.startsWith('image/') || file.mimetype === 'application/pdf';
    if (!allowed) {
      return cb(new Error('Only image files (JPG, PNG, WEBP) or PDF bills are supported.'));
    }
    cb(null, true);
  }
});

// Health Check
router.get('/health', (req, res) => {
  res.json({
    status: "healthy",
    project: "Apanah AI Back Office",
    version: "1.0.0-prototype",
    timestamp: new Date().toISOString()
  });
});

// 1. Inventory & Raw Materials Endpoints
router.get('/inventory', (req, res) => {
  res.json({
    success: true,
    data: db.getInventory()
  });
});

router.post('/inventory', (req, res) => {
  try {
    const body = req.body || {};
    const name = String(body.name || '').trim();
    if (!name) {
      return res.status(400).json({ success: false, error: 'Item name is required.' });
    }

    const currentStock = parseFloat(body.currentStock);
    const costPerUnit = parseFloat(body.costPerUnit);
    const minThreshold = parseFloat(body.minThreshold);
    const sellingPrice = body.sellingPrice !== undefined && body.sellingPrice !== '' ? parseFloat(body.sellingPrice) : undefined;

    const itemPayload = {
      id: body.id || undefined,
      name,
      category: String(body.category || 'General Stock').trim(),
      type: body.type === 'retail_sku' ? 'retail_sku' : 'raw_material',
      currentStock: Number.isFinite(currentStock) && currentStock >= 0 ? currentStock : 0,
      unit: String(body.unit || 'kg').trim().toLowerCase(),
      costPerUnit: Number.isFinite(costPerUnit) && costPerUnit >= 0 ? costPerUnit : 0,
      minThreshold: Number.isFinite(minThreshold) && minThreshold >= 0 ? minThreshold : 0,
      supplier: String(body.supplier || 'Manual Entry').trim()
    };

    if (Number.isFinite(sellingPrice) && sellingPrice >= 0) {
      itemPayload.sellingPrice = sellingPrice;
    }

    const updated = db.addOrUpdateInventoryItem(itemPayload);
    const savedItem = updated.find(i => i.name.toLowerCase() === name.toLowerCase());

    if (body.addToPosMenu && savedItem && Number.isFinite(sellingPrice) && sellingPrice > 0) {
      db.addOrUpdateMenuItem({
        id: `menu_${savedItem.id}`,
        name: savedItem.name,
        category: savedItem.type === 'retail_sku' ? 'Packaged Retail' : (savedItem.category || 'Snacks & Meals'),
        price: sellingPrice,
        description: body.description || 'Added manually from stock ledger',
        recipe: [{ materialId: savedItem.id, quantity: 1.0, unit: savedItem.unit }]
      });
    }

    res.json({ success: true, data: updated, item: savedItem });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// 2. Menu & Recipe BOM Endpoints
router.get('/menu', (req, res) => {
  res.json({
    success: true,
    data: db.getMenu()
  });
});

router.post('/menu', (req, res) => {
  try {
    const updated = db.addOrUpdateMenuItem(req.body);
    res.json({ success: true, data: updated });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// 3. POS Order Execution & Simulation
router.post('/pos/order', (req, res) => {
  try {
    const order = bomService.processOrder(req.body);
    res.status(201).json({
      success: true,
      message: "Order placed and inventory depleted via recipe BOM successfully.",
      data: order
    });
  } catch (err) {
    console.error("[API] Order processing failure:", err);
    res.status(400).json({ success: false, error: err.message });
  }
});

router.post('/pos/simulate', (req, res) => {
  try {
    const simulation = bomService.simulateOrder(req.body.items || []);
    res.json({ success: true, data: simulation });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// 4. Zero-Typing Bill OCR & Ingestion
router.get('/bills/ocr-status', (req, res) => {
  res.json({
    success: true,
    data: ocrService.getStatus()
  });
});

router.post('/bills/discover-models', async (req, res) => {
  try {
    const apiKey = (req.headers['x-gemini-key'] || req.body?.apiKey || process.env.GEMINI_API_KEY || '').trim();
    if (!apiKey) {
      return res.json({ success: true, data: ocrService.getCandidateModels() });
    }
    const discovered = await ocrService.discoverAvailableModels(apiKey);
    res.json({
      success: true,
      data: discovered.length > 0 ? discovered : ocrService.getCandidateModels()
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/bills/upload', (req, res) => {
  upload.single('billImage')(req, res, async (uploadErr) => {
    if (uploadErr) {
      return res.status(400).json({ success: false, error: uploadErr.message });
    }
    try {
      if (!req.file) {
        return res.status(400).json({ success: false, error: "No bill image uploaded." });
      }
      const apiKey = req.headers['x-gemini-key'] || req.body?.apiKey || null;
      const model = req.headers['x-gemini-model'] || req.body?.model || 'auto';
      const ocrText = req.body?.ocrText || '';
      const parsedInvoice = await ocrService.parseInvoiceImage(req.file, { apiKey, ocrText, model });
      res.json({
        success: true,
        message: "Supplier bill parsed.",
        data: parsedInvoice
      });
    } catch (err) {
      console.error("[API] Bill parsing failed:", err);
      res.status(500).json({ success: false, error: err.message });
    }
  });
});

// Parse raw OCR text or manually pasted handwritten bill lines
router.post('/bills/parse-text', (req, res) => {
  try {
    const { rawText, vendorName, invoiceDate } = req.body || {};
    if (!rawText || !String(rawText).trim()) {
      return res.status(400).json({ success: false, error: "Please enter bill text or line items to parse." });
    }
    const parsedInvoice = ocrService.parseBillText(rawText, {
      vendorName,
      invoiceDate,
      extractionMode: 'text_parser'
    });
    res.json({
      success: true,
      data: parsedInvoice
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Helper for rapid 1-click sample bill simulation during demo
router.post('/bills/parse-sample', async (req, res) => {
  try {
    const { sampleType = "kirana_oil" } = req.body;
    let mockFileName = "gultekdi_market_yard_kirana.jpg";
    if (sampleType === "dairy") mockFileName = "katraj_dairy_swargate.jpg";
    if (sampleType === "bakery") mockFileName = "modern_pune_bakery_pav.jpg";

    const parsedInvoice = await ocrService.parseInvoiceImage({ originalname: mockFileName });
    res.json({
      success: true,
      sampleType,
      data: parsedInvoice
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/bills/confirm', (req, res) => {
  try {
    const committed = ocrService.commitInvoice(req.body);
    res.json({
      success: true,
      message: "Bill confirmed. Inventory balances incremented & purchase recorded.",
      data: committed
    });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

router.get('/bills/history', (req, res) => {
  res.json({
    success: true,
    data: db.getInvoices()
  });
});

// 5. Executive Real-Time Dashboard & Analytics
router.get('/analytics/dashboard', (req, res) => {
  try {
    const metrics = ledgerService.getDashboardMetrics();
    res.json({
      success: true,
      data: metrics
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 6. Stock Count Audit & Shrinkage Calibration
router.post('/audit/reconcile', (req, res) => {
  try {
    const { auditEntries, auditor } = req.body;
    const summary = auditService.reconcilePhysicalCount(auditEntries, auditor);
    res.json({
      success: true,
      message: "Physical audit reconciled. Inventory updated and shrinkage calibrated.",
      data: summary
    });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

router.get('/audit/history', (req, res) => {
  res.json({
    success: true,
    data: db.getAuditLogs()
  });
});

// 7. Accounting Interoperability & Exporters
router.get('/export/tally', (req, res) => {
  try {
    const xml = exportService.generateTallyXML();
    res.setHeader('Content-Type', 'application/xml');
    res.setHeader('Content-Disposition', 'attachment; filename="Apanah_Tally_DayBook.xml"');
    res.send(xml);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/export/vyapar-sales', (req, res) => {
  try {
    const csv = exportService.generateVyaparSalesCSV();
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename="Apanah_Vyapar_Sales.csv"');
    res.send(csv);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/export/vyapar-purchases', (req, res) => {
  try {
    const csv = exportService.generateVyaparPurchaseCSV();
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename="Apanah_Vyapar_Purchases.csv"');
    res.send(csv);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 8. Demo Reset
router.post('/seed/reset', (req, res) => {
  const fresh = db.resetToDefault();
  res.json({
    success: true,
    message: "Apanah database reset to default Pune regional pilot state.",
    data: fresh
  });
});

module.exports = router;
